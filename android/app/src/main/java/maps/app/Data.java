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

/**
 * The map data, a set for each city: map tiles, the routing and search packs, bike share docks. Downloaded from the
 * latest release of the project on GitHub (the files listed in the city's data.json, all with the city's name in front),
 * kept in files/data/<city>/, and served to the page under /data/ (see Web). A newer release is fetched into
 * files/data-next/<city>/ beside the one in use, only the files that changed, and swapped in when the app next starts (or
 * straight away, the first time, or when you ask). Each city's data stays on the phone when you change to another.
 */
final class Data {
    static volatile boolean busy, stop;
    static volatile long got, size;
    static volatile String error;
    private static volatile String fetching = "", waiting = "";     // the city being downloaded (one at a time), and the one to download next
    private static final Object ONE = new Object();

    private Data() {}

    static File dir(Context c) { return dir(c, city(c)); }
    private static File dir(Context c, String city) { return new File(c.getFilesDir(), "data/" + city); }
    private static File next(Context c, String city) { return new File(c.getFilesDir(), "data-next/" + city); }
    private static SharedPreferences prefs(Context c) { return c.getSharedPreferences("data", Context.MODE_PRIVATE); }
    private static boolean have(Context c, String city) { return new File(dir(c, city), "data.json").exists(); }

    /** The cities this build has data for, from its assets: name, slug, box, middle and size of each. */
    static JSONArray cities(Context c) {
        try (InputStream in = c.getAssets().open("cities.json")) { return new JSONArray(new String(in.readAllBytes(), StandardCharsets.UTF_8)); } catch (Exception e) { return new JSONArray(); }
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
        prefs(c).edit().putString("city", city).putBoolean("auto", auto).apply(); error = null;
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
            "size", wait ? 0 : mine ? size : (there != null && there.has("files") ? (here == null ? toFetch(c, city, there) : 0) : 0),
            "newer", newer && !ready, "newerBytes", newer && there != null ? toFetch(c, city, there) : 0, "ready", ready,
            "checked", p.getLong("checked:" + city, 0), "error", error, "source", BuildConfig.DATA_URL.isEmpty() ? "" : BuildConfig.DATA_URL).toString();
    }

    private static HttpURLConnection open(String url, int read) throws IOException {
        HttpURLConnection h = (HttpURLConnection) new URL(url).openConnection();
        h.setConnectTimeout(10000); h.setReadTimeout(read); h.setUseCaches(false); h.setInstanceFollowRedirects(true);
        return h;
    }

    private static JSONObject manifest(Context c, String city) throws Exception {
        if (BuildConfig.DATA_URL.isEmpty()) throw new IOException("this build has no download address (see docs/development.md)");
        HttpURLConnection h = open(BuildConfig.DATA_URL + city + "-data.json", 20000);
        try {
            if (h.getResponseCode() != 200) throw new IOException(city + "-data.json: " + h.getResponseCode() + (h.getResponseCode() == 404 ? ", has the workflow made a release yet?" : ""));
            byte[] b; try (InputStream in = h.getInputStream()) { b = in.readAllBytes(); }
            JSONObject m = new JSONObject(new String(b, StandardCharsets.UTF_8));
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
                if (newer && !busy && city.equals(city(c)) && !metered(c)) { Store.log(c, "data", "newer data, fetching on wi-fi", Store.obj("stamp", m.optString("stamp"))); get(c); }
            } catch (Exception e) { if (city.equals(city(c))) error = String.valueOf(e.getMessage()); Store.log(c, "data", "check failed", Store.err(e)); }
        }, "data-check").start();
    }

    private static boolean metered(Context c) {
        ConnectivityManager cm = c.getSystemService(ConnectivityManager.class); return cm == null || cm.isActiveNetworkMetered();
    }

    /** Fetch the latest data for the city in use: what changed, carrying on from where an earlier try stopped. If another
     *  city is downloading, that one stops first (it carries on from there when it's asked for again). */
    static void get(Context c) {
        String city = city(c);
        if (waiting.equals(city) || busy && !stop && fetching.equals(city)) return;
        waiting = city; stop = true;
        new Thread(() -> { synchronized (ONE) { fetchAll(c, city); } }, "data-get").start();
    }
    static void halt() { waiting = ""; stop = true; }
    private static void fetchAll(Context c, String city) {
        if (!waiting.equals(city)) return;     // stopped, or another city asked for, while waiting
        if (!city.equals(city(c))) { waiting = ""; return; }     // changed again while waiting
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
            if (!have(c, city)) apply(c, city);     // the first time: straight into use
        } catch (Exception e) {
            error = "stopped".equals(e.getMessage()) || !city.equals(city(c)) ? null : String.valueOf(e.getMessage());
            Store.log(c, "data", "fetch stopped", Store.obj("city", city, "got", got, "error", error));
        } finally { busy = false; }
    }

    private static void fetch(Context c, String city, String name, long bytes, String sha, File to) throws Exception {
        if (to.exists() && to.length() == bytes && sha.equals(hash(to))) { got += bytes; return; }     // fetched on an earlier try
        File part = new File(to.getPath() + ".part"); SharedPreferences p = prefs(c);
        if (part.exists() && !sha.equals(p.getString("part:" + city + "/" + name, ""))) part.delete();     // part of an older version: no use
        long from = part.exists() ? part.length() : 0;
        HttpURLConnection h = open(BuildConfig.DATA_URL + city + "-" + name, 60000);
        if (from > 0) h.setRequestProperty("Range", "bytes=" + from + "-");
        int code = h.getResponseCode();
        if (code == 200) from = 0; else if (code != 206) throw new IOException(name + ": " + code);
        p.edit().putString("part:" + city + "/" + name, sha).apply(); got += from;
        try (InputStream in = h.getInputStream(); FileOutputStream out = new FileOutputStream(part, from > 0)) {
            byte[] b = new byte[1 << 16]; int n;
            while ((n = in.read(b)) > 0) { if (stop) throw new IOException("stopped"); out.write(b, 0, n); got += n; }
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
