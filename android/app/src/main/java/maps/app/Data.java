package maps.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * The map data, a set for each city: map tiles, the routing and search packs, bike share docks. The cities there are come
 * from cities.json, fetched from the project's releases on GitHub (one is built into the app, for until then), and each says
 * which release its files are in (the ones listed in its data.json, all with the city's name in front). They're kept in files/data/<city>/, and served to the page under /data/ (see Web). A newer release is fetched into
 * files/data-next/<city>/ beside the one in use, only the files that changed, and swapped in when the app next starts (or
 * straight away, the first time, or when you ask). Each city's data stays on the phone when you change to another. If you've
 * connected a server of your own and it has the city (Server), it comes from there instead, laid out the same way.
 */
final class Data {
    static volatile boolean busy, stop, paused, wifi;     // paused: waiting for a connection; wifi: for Wi-Fi, as you haven't asked for it
    static volatile long got, size;
    static volatile String error;
    private static volatile String errorIn = "";     // the city it went wrong for
    private static volatile String fetching = "", waiting = "";     // the city being downloaded (one at a time), and the one to download next
    private static final Object ONE = new Object();

    private Data() {}

    static File dir(Context c) { return dir(c, city(c)); }
    private static File dir(Context c, String city) { return new File(c.getFilesDir(), "data/" + city); }
    private static File next(Context c, String city) { return new File(c.getFilesDir(), "data-next/" + city); }
    private static SharedPreferences prefs(Context c) { return c.getSharedPreferences("data", Context.MODE_PRIVATE); }
    private static File list(Context c) { return new File(c.getFilesDir(), "cities.json"); }
    private static boolean have(Context c, String city) { return new File(dir(c, city), "data.json").exists(); }

    static final int FORMAT = 1;     // how the data's laid out (tools/city_list.py): cities laid out in a newer way need a newer app
    private static final Pattern SLUG = Pattern.compile("[a-z0-9][a-z0-9-]{0,39}"), RELEASE = Pattern.compile("map-[a-z0-9-]+-[0-9]{8}-[0-9]{4}");
    private static volatile JSONArray all;     // read for every file the page asks for, so kept
    /** The cities there are: name, slug, box, middle, size and release of each. The list fetched last, or the one built into the
     *  app; and any others there's a map of here, so one that's dropped from the list can still be used. */
    static JSONArray cities(Context c) {
        JSONArray a = all; if (a != null) return a;
        synchronized (Data.class) {
            if (all != null) return all;
            JSONArray l = null;
            try { l = usable(new String(Files.readAllBytes(list(c).toPath()), StandardCharsets.UTF_8)); } catch (Exception ignored) { }
            if (l == null) try (InputStream in = c.getAssets().open("cities.json")) { l = usable(new String(in.readAllBytes(), StandardCharsets.UTF_8)); } catch (Exception ignored) { }
            if (l == null) l = new JSONArray();
            java.util.Set<String> in = new java.util.HashSet<>(); for (int i = 0; i < l.length(); i++) in.add(l.optJSONObject(i).optString("slug"));
            File[] here = new File(c.getFilesDir(), "data").listFiles(File::isDirectory);
            if (here != null) for (File d : here) {
                JSONObject r = in.contains(d.getName()) || !have(c, d.getName()) ? null : read(new File(d, "region.json"));
                if (r != null && d.getName().equals(r.optString("slug"))) l.put(r);
            }
            return all = l;
        }
    }
    /** The cities in a list that this app can use; null if there are none. */
    private static JSONArray usable(String text) throws Exception {
        JSONArray in = new JSONArray(text), out = new JSONArray();
        for (int i = 0; i < in.length(); i++) {
            JSONObject o = in.optJSONObject(i);
            if (o != null && SLUG.matcher(o.optString("slug")).matches() && !o.optString("name").isEmpty() && o.optInt("format", 1) <= FORMAT) out.put(o);
        }
        return out.length() == 0 ? null : out;
    }
    /** Fetch the list of cities, if the one here is older than ms. Not reached: the one here does. */
    private static void refresh(Context c, long ms) {
        if (BuildConfig.RELEASES.isEmpty() || Math.abs(System.currentTimeMillis() - prefs(c).getLong("listed", 0)) < ms) return;
        try {
            HttpURLConnection h = open(c, BuildConfig.RELEASES + "cities/cities.json", 20000);
            try {
                if (h.getResponseCode() != 200) throw new IOException("cities.json: " + h.getResponseCode());
                byte[] b; try (InputStream in = h.getInputStream()) { b = in.readNBytes(4 << 20); }
                if (usable(new String(b, StandardCharsets.UTF_8)) == null) throw new IOException("cities.json: no cities in it");
                File part = new File(list(c).getPath() + ".part"); Files.write(part.toPath(), b);
                if (!part.renameTo(list(c))) throw new IOException("couldn't keep cities.json");
                synchronized (Data.class) { all = null; }
                prefs(c).edit().putLong("listed", System.currentTimeMillis()).apply();
            } finally { h.disconnect(); }
        } catch (Exception e) { Store.log(c, "data", "city list not fetched", Store.err(e)); }
    }
    static void refreshSoon(Context c) { new Thread(() -> refresh(c, 600000), "city-list").start(); }
    /** For the page's list: every city, with what's on the phone and any download going on. */
    static String forPage(Context c) {
        JSONArray a = cities(c), out = new JSONArray(); String now = city(c);
        for (int i = 0; i < a.length(); i++) {
            JSONObject o = a.optJSONObject(i); String s = o.optString("slug"); boolean wait = waiting.equals(s), mine = wait || busy && fetching.equals(s);
            JSONObject here = read(new File(dir(c, s), "data.json")); String at = here == null ? "" : here.optString("stamp"), built = o.optString("built");
            try {
                JSONObject x = new JSONObject(o.toString()); long n = 0; File[] fs = here == null ? null : dir(c, s).listFiles(); if (fs != null) for (File f : fs) n += f.length();
                x.put("have", here != null).put("here", n).put("stamp", at).put("busy", mine).put("paused", wait && paused).put("got", mine ? got : 0).put("size", mine ? size : 0).put("inUse", s.equals(now));
                x.put("newer", here != null && o.has("release") && built.compareTo(at) > 0 && Server.data(c, s) == null && !new File(next(c, s), "data.json").exists());
                if (error != null && errorIn.equals(s)) x.put("error", error);
                out.put(x);
            } catch (Exception ignored) { }
        }
        return out.toString();
    }
    /** Take a city's map off the phone. Not the one in use, and rides and places stay. */
    static synchronized boolean remove(Context c, String city) {
        if (!SLUG.matcher(city).matches() || about(c, city) == null || city.equals(city(c))) return false;
        if (city.equals(prefs(c).getString("want", ""))) halt(c);
        if (busy && fetching.equals(city)) return false;     // still stopping: a second tap does it
        new File(dir(c, city), "data.json").delete();     // first, so one cut short doesn't look whole
        wipe(dir(c, city)); wipe(next(c, city)); all = null;
        Store.log(c, "data", "removed", Store.obj("city", city)); return true;
    }
    /** What the app knows about a city before its data is here (null: not one of them). */
    static JSONObject about(Context c, String city) {
        JSONArray a = cities(c);
        for (int i = 0; i < a.length(); i++) { JSONObject o = a.optJSONObject(i); if (o != null && o.optString("slug").equals(city)) return o; }
        return null;
    }
    /** The city in use: the last one picked, by you or by where you were, or the first. */
    static String city(Context c) {
        String s = prefs(c).getString("city", "");
        if (!s.isEmpty() && about(c, s) != null) return s;
        JSONObject first = cities(c).optJSONObject(0); return first == null ? "none" : first.optString("slug");
    }
    /** Builds before there were several cities kept the one they had straight in files/data: move it to a folder of its own,
     *  so it isn't downloaded again, and stay on that city. data.json goes last, so a move cut short carries on next time. */
    static void settle(Context c) {
        File from = new File(c.getFilesDir(), "data"), list = new File(from, "data.json");
        if (!list.exists()) return;
        JSONObject r = read(new File(from, "region.json")); String city = r == null ? "" : r.optString("slug");
        if (about(c, city) == null) return;     // not a city this build has: left as it is
        try {
            File to = dir(c, city); boolean here = have(c, city); to.mkdirs();
            if (!here) try (FileOutputStream o = new FileOutputStream(new File(to, "region.json"))) { o.write(Files.readAllBytes(new File(from, "region.json").toPath())); }
            for (File f : from.listFiles()) {
                if (!f.isFile() || f.equals(list) || f.getName().equals("region.json")) continue;
                if (here) f.delete(); else if (!f.renameTo(new File(to, f.getName()))) throw new IOException("couldn't move " + f.getName());
            }
            if (prefs(c).getString("city", "").isEmpty()) prefs(c).edit().putString("city", city).commit();
            if (here) list.delete(); else if (!list.renameTo(new File(to, "data.json"))) throw new IOException("couldn't move data.json");
            new File(from, "region.json").delete();
            File[] part = new File(c.getFilesDir(), "data-next").listFiles(); if (part != null) for (File f : part) if (f.isFile()) f.delete();     // a download that hadn't finished
            Store.log(c, "data", "moved to its own folder", Store.obj("city", city));
        } catch (Exception e) { Store.log(c, "data", "move failed", Store.err(e)); }
    }
    /** Whether the page picks the city by where you are. */
    static boolean auto(Context c) { return prefs(c).getBoolean("auto", true); }
    static void pick(Context c, String city, boolean auto) {
        if (about(c, city) == null) return;
        boolean same = city.equals(city(c));
        prefs(c).edit().putString("city", city).putBoolean("auto", auto).apply();
        Store.log(c, "data", "city", Store.obj("city", city, "auto", auto));
        if (!same) apply(c, city);     // the same city: the page is reading its files, so newer ones wait
        checkSoon(c);
    }
    /** Look for newer data for the city in use, if that hasn't been done today (or there's none here yet). */
    static void checkSoon(Context c) {
        String city = city(c);
        if (!have(c, city) || System.currentTimeMillis() - prefs(c).getLong("checked:" + city, 0) > 86400000L) check(c);
    }

    private static JSONObject read(File f) {
        try { return new JSONObject(new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8)); } catch (Exception e) { return null; }
    }
    private static Map<String, String> shas(JSONObject m) {
        Map<String, String> out = new HashMap<>();
        if (m == null) return out;
        JSONArray fs = m.optJSONArray("files");
        for (int i = 0; fs != null && i < fs.length(); i++) { JSONObject f = fs.optJSONObject(i); out.put(f.optString("name"), f.optString("sha256")); }
        return out;
    }
    /** Bytes to fetch to go from what's here to the manifest m: only files that changed. */
    private static long toFetch(Context c, String city, JSONObject m) {
        Map<String, String> here = shas(read(new File(dir(c, city), "data.json"))); long n = 0;
        JSONArray fs = m.optJSONArray("files");
        for (int i = 0; fs != null && i < fs.length(); i++) { JSONObject f = fs.optJSONObject(i); if (!f.optString("sha256").equals(here.get(f.optString("name")))) n += f.optLong("bytes"); }
        return n;
    }

    /** For the page: what's on the phone, whether a newer one is out (and how big), and any download going on. */
    static String status(Context c) {
        String city = city(c); JSONObject here = read(new File(dir(c, city), "data.json")); SharedPreferences p = prefs(c);
        boolean wait = waiting.equals(city), mine = wait || busy && fetching.equals(city);
        JSONObject there = null; try { there = new JSONObject(p.getString("remote:" + city, "{}")); } catch (Exception ignored) { }
        long bytes = 0;
        File[] fs = dir(c, city).listFiles(); if (fs != null) for (File f : fs) bytes += f.length();
        boolean newer = here != null && there != null && there.has("stamp") && !there.optString("stamp").equals(here.optString("stamp"));
        boolean ready = new File(next(c, city), "data.json").exists();
        return Store.obj("have", here != null, "stamp", here == null ? "" : here.optString("stamp"), "bytes", bytes, "busy", mine, "got", got,
            "paused", wait && paused, "wifi", wait && paused && wifi, "size", mine ? size : (there != null && there.has("files") ? (here == null ? toFetch(c, city, there) : 0) : 0),
            "newer", newer && !ready, "newerBytes", newer && there != null ? toFetch(c, city, there) : 0, "ready", ready,
            "checked", p.getLong("checked:" + city, 0), "error", errorIn.equals(city) ? error : null, "source", BuildConfig.DATA_URL.isEmpty() ? "" : BuildConfig.DATA_URL).toString();
    }

    /** Where a city's files are: a folder's address. A server of your own if it has them, else the project's releases. */
    private static String from(Context c, String city) { String own = Server.data(c, city); return own != null ? own : project(c, city); }
    /** The city's own release, as the list has it; without one (a build of your own, say), the place it was built to look. */
    private static String project(Context c, String city) {
        JSONObject o = about(c, city); String r = o == null ? "" : o.optString("release");
        return !BuildConfig.RELEASES.isEmpty() && RELEASE.matcher(r).matches() ? BuildConfig.RELEASES + r + "/" : BuildConfig.DATA_URL;
    }
    private static boolean ours(String url) { return !BuildConfig.DATA_URL.isEmpty() && url.startsWith(BuildConfig.DATA_URL) || !BuildConfig.RELEASES.isEmpty() && url.startsWith(BuildConfig.RELEASES); }
    private static final Map<String, String> USING = new java.util.concurrent.ConcurrentHashMap<>();     // where each city's latest list came from: its files come from the same place
    /** The source has changed (a server connected, or not any more): what the last one said is no use. */
    static void forget(Context c) {
        SharedPreferences.Editor e = prefs(c).edit(); for (String k : prefs(c).getAll().keySet()) if (k.startsWith("remote:") || k.startsWith("checked:")) e.remove(k);
        e.commit(); USING.clear();
    }

    private static HttpURLConnection open(Context c, String url, int read) throws IOException {
        if (!ours(url)) return Server.open(c, url, read);
        HttpURLConnection h = (HttpURLConnection) new URL(url).openConnection();
        h.setConnectTimeout(10000); h.setReadTimeout(read); h.setUseCaches(false); h.setInstanceFollowRedirects(true);
        return h;
    }

    private static JSONObject manifest(Context c, String city) throws Exception {
        refresh(c, 600000);     // a map moves to a new release each time it's made
        String at = from(c, city);
        try { return manifest(c, city, at); }
        catch (Exception e) {     // your server can't be reached and there's no map here yet: the project's will do for now
            String theirs = project(c, city); if (at.equals(theirs) || theirs.isEmpty() || have(c, city)) throw e;
            Store.log(c, "data", "server not there, using the project's", Store.err(e)); return manifest(c, city, theirs);
        }
    }
    private static JSONObject manifest(Context c, String city, String at) throws Exception {
        if (at.isEmpty()) throw new IOException("this build has no download address (see docs/development.md)");
        HttpURLConnection h = open(c, at + city + "-data.json", 20000);
        try {
            if (h.getResponseCode() != 200) throw new IOException(city + "-data.json: " + h.getResponseCode() + (h.getResponseCode() == 404 ? ", has the workflow made a release yet?" : ""));
            byte[] b; try (InputStream in = h.getInputStream()) { b = in.readAllBytes(); }
            JSONObject m = new JSONObject(new String(b, StandardCharsets.UTF_8));
            USING.put(city, at);
            prefs(c).edit().putString("remote:" + city, m.toString()).putLong("checked:" + city, System.currentTimeMillis()).apply();
            return m;
        } finally { h.disconnect(); }
    }

    /** Look for a newer release of the city's data, without fetching it. */
    static void check(Context c) {
        if (busy) return;
        String city = city(c);
        new Thread(() -> {
            try {
                JSONObject m = manifest(c, city); error = null; JSONObject here = read(new File(dir(c, city), "data.json"));
                // newer data than the phone has: fetch it now if that's on Wi-Fi (it goes into use next time the app opens)
                boolean newer = here != null && !m.optString("stamp").equals(here.optString("stamp")) && !new File(next(c, city), "data.json").exists();
                // (not on Wi-Fi: it's left with Android, which starts it when the phone next is, whether or not the app's open)
                boolean yours = city.equals(prefs(c).getString("want", "")) && prefs(c).getBoolean("asked", false);     // one you asked for is under way or waiting: left alone
                if (newer && !busy && !yours && city.equals(city(c))) {
                    boolean now = !metered(c); Store.log(c, "data", now ? "newer data, fetching on wi-fi" : "newer data, waiting for wi-fi", Store.obj("stamp", m.optString("stamp")));
                    get(c, city, false); if (!now) { size = toFetch(c, city, m); paused = true; wifi = true; }
                }
            } catch (Exception e) { if (city.equals(city(c))) { errorIn = city; error = String.valueOf(e.getMessage()); } Store.log(c, "data", "check failed", Store.err(e)); }
        }, "data-check").start();
    }

    private static boolean metered(Context c) {
        ConnectivityManager cm = c.getSystemService(ConnectivityManager.class); return cm == null || cm.isActiveNetworkMetered();
    }

    /** Fetch the latest data for a city, the one in use or another to have ready: what changed, carrying on from where an earlier try stopped. It goes on in
     *  the background (see Fetch). If another city is downloading, that one stops first (it carries on from there when it's
     *  asked for again). asked: by you, rather than by itself on Wi-Fi. */
    static void get(Context c, String city, boolean asked) {
        if (about(c, city) == null) return;
        if (waiting.equals(city) && !paused || busy && !stop && fetching.equals(city)) return;
        prefs(c).edit().putString("want", city).putBoolean("asked", asked).commit();
        if (!paused || !waiting.equals(city)) { got = 0; size = 0; }
        waiting = city; paused = false; wifi = false; stop = true; error = null;
        JSONObject m = null; try { m = new JSONObject(prefs(c).getString("remote:" + city, "{}")); } catch (Exception ignored) { }
        Fetch.map(c, city, m == null ? 0 : toFetch(c, city, m), asked);
    }
    /** Called off by you. */
    static void halt(Context c) { waiting = ""; paused = false; stop = true; prefs(c).edit().remove("want").commit(); Fetch.cancel(c, Fetch.MAP); }
    /** Android stopped the job; again: it'll start it again when it can. */
    static void pause(String city, boolean again) { if (again) { waiting = city; paused = true; } stop = true; }
    /** One that was under way when the phone restarted or the app was closed for good: carry on, now you're back. */
    static void resume(Context c) {
        String want = prefs(c).getString("want", "");
        if (want.isEmpty() || busy || Fetch.pending(c, Fetch.MAP)) return;
        if (about(c, want) != null) get(c, want, prefs(c).getBoolean("asked", true)); else prefs(c).edit().remove("want").apply();
    }
    static String title(Context c, String city) { JSONObject o = about(c, city); return "Downloading the " + (o == null ? "" : o.optString("name") + " ") + "map"; }
    /** The download itself, on the job's thread. True: the connection failed, so try again in a while. */
    static boolean work(Context c, String city, boolean asked) {
        boolean again;
        synchronized (ONE) { again = fetchAll(c, city, asked); }
        String held = Updater.held;     // an update that waited for this
        if (!again && held != null) { Updater.held = null; Updater.run(c, held); }
        return again;
    }
    private static boolean fetchAll(Context c, String city, boolean asked) {
        SharedPreferences pr = prefs(c);
        if (!city.equals(pr.getString("want", ""))) return false;     // stopped, or another city asked for, while waiting
        paused = false; wifi = false;
        stop = false; error = null; got = 0; size = 0; fetching = city; busy = true; waiting = "";
        try {
            JSONObject m = manifest(c, city); File nx = next(c, city); nx.mkdirs();
            new File(nx, "data.json").delete();
            Map<String, String> here = shas(read(new File(dir(c, city), "data.json")));
            JSONArray fs = m.getJSONArray("files"); size = toFetch(c, city, m);
            Store.log(c, "data", "fetching", Store.obj("city", city, "stamp", m.optString("stamp"), "bytes", size));
            for (int i = 0; i < fs.length(); i++) {
                JSONObject f = fs.getJSONObject(i); String name = f.getString("name");
                if (!name.matches("[A-Za-z0-9._-]+")) throw new IOException("odd file name in data.json: " + name);
                if (f.optString("sha256").equals(here.get(name))) continue;     // the same as the one in use: kept
                fetch(c, city, name, f.getLong("bytes"), f.getString("sha256"), new File(nx, name));
            }
            try (FileOutputStream o = new FileOutputStream(new File(nx, "data.json"))) { o.write(m.toString().getBytes(StandardCharsets.UTF_8)); }
            Store.log(c, "data", "fetched", Store.obj("city", city, "stamp", m.optString("stamp")));
            if (city.equals(pr.getString("want", ""))) pr.edit().remove("want").commit();
            boolean first = !have(c, city); if (first || !city.equals(city(c))) apply(c, city);     // the first time, or not the one the page is reading: straight into use
            all = null;
            if (asked) Fetch.note(c, "The " + about(c, city).optString("name") + " map is " + (first ? "ready" : "up to date"), "Tap to open maps");
        } catch (Exception e) {
            boolean cut = "stopped".equals(e.getMessage()), net = !cut && dropped(e);
            Store.log(c, "data", "fetch stopped", Store.obj("city", city, "got", got, "again", net, "error", cut ? null : String.valueOf(e)));
            if (net) { waiting = city; paused = true; return true; }
            if (!cut) {
                if (city.equals(pr.getString("want", ""))) pr.edit().remove("want").commit();
                errorIn = city; error = String.valueOf(e.getMessage());
                if (asked) Fetch.note(c, "The map didn't download", e.getMessage() + ". Tap to try again");
            }
        } finally { busy = false; }
        return false;
    }

    /** The connection, rather than something trying again won't fix. */
    private static boolean dropped(Exception e) {
        return e instanceof java.net.SocketException || e instanceof java.net.UnknownHostException || e instanceof java.net.SocketTimeoutException
            || e instanceof javax.net.ssl.SSLException || e instanceof java.net.ProtocolException || e instanceof java.io.EOFException;
    }

    private static void fetch(Context c, String city, String name, long bytes, String sha, File to) throws Exception {
        if (to.exists() && to.length() == bytes && sha.equals(hash(to))) { got += bytes; return; }     // fetched on an earlier try
        File part = new File(to.getPath() + ".part"); SharedPreferences p = prefs(c);
        if (part.exists() && !sha.equals(p.getString("part:" + city + "/" + name, ""))) part.delete();     // part of an older version: no use
        long from = part.exists() ? part.length() : 0;
        HttpURLConnection h = open(c, USING.getOrDefault(city, from(c, city)) + city + "-" + name, 60000);
        if (from > 0) h.setRequestProperty("Range", "bytes=" + from + "-");
        int code = h.getResponseCode();
        if (code == 200) from = 0; else if (code != 206) throw new IOException(name + ": " + code);
        p.edit().putString("part:" + city + "/" + name, sha).apply(); got += from;
        try (InputStream in = h.getInputStream(); FileOutputStream out = new FileOutputStream(part, from > 0)) {
            String title = title(c, city); byte[] b = new byte[1 << 16]; int n;
            while ((n = in.read(b)) > 0) { if (stop) throw new IOException("stopped"); out.write(b, 0, n); got += n; Fetch.show(c, Fetch.MAP, title, got, size); }
        } finally { h.disconnect(); }
        if (part.length() != bytes) throw new IOException(name + ": got " + part.length() + " of " + bytes + " bytes");
        if (!sha.equals(hash(part))) { part.delete(); throw new IOException(name + " didn't match its checksum, try again"); }
        to.delete(); if (!part.renameTo(to)) throw new IOException("couldn't keep " + name);
    }

    /** Put a fetched release into use: unchanged files move over from the one in use, then the folders swap. */
    static synchronized boolean apply(Context c, String city) {
        File nx = next(c, city), cur = dir(c, city); JSONObject m = read(new File(nx, "data.json"));
        if (m == null) return false;
        try {
            JSONArray fs = m.getJSONArray("files");
            for (int i = 0; i < fs.length(); i++) {
                String name = fs.getJSONObject(i).getString("name"); File f = new File(nx, name);
                if (!f.exists() && !new File(cur, name).renameTo(f)) throw new IOException("missing " + name);
            }
            File old = new File(c.getFilesDir(), "data-old"); wipe(old); cur.getParentFile().mkdirs();
            if (cur.exists() && !cur.renameTo(old)) throw new IOException("couldn't move the old data");
            if (!nx.renameTo(cur)) { old.renameTo(cur); throw new IOException("couldn't swap the data in"); }
            wipe(old);
            Store.log(c, "data", "in use", Store.obj("city", city, "stamp", m.optString("stamp"))); return true;
        } catch (Exception e) { error = String.valueOf(e.getMessage()); Store.log(c, "data", "swap failed", Store.err(e)); return false; }
    }

    private static void wipe(File d) {
        File[] fs = d.listFiles(); if (fs != null) for (File f : fs) f.delete();
        d.delete();
    }

    static String hash(File f) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(f)) { byte[] b = new byte[1 << 16]; int n; while ((n = in.read(b)) > 0) md.update(b, 0, n); }
        StringBuilder s = new StringBuilder(); for (byte x : md.digest()) s.append(String.format(Locale.ROOT, "%02x", x)); return s.toString();
    }
}
