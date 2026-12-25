package maps.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Consumer;
import java.util.regex.Pattern;

/**
 * A server of your own (server/ in the repo), if you've connected one in Settings; until then nothing here runs. It talks only to the
 * address you connected, only over https, and doesn't follow redirects. The token it was given stays here: the page never sees it, and
 * it isn't in the log or the snapshot for a computer. Rides, ratings and the rest wait on the phone until they've got through, and
 * the files it sends (your history, say) are kept in files/server, served to the page under /server/ (see Web).
 */
final class Server {
    private static final Pattern HOST = Pattern.compile("[a-z0-9]([a-z0-9.-]{0,250}[a-z0-9])?(:[0-9]{1,5})?");
    private static final Pattern PATH = Pattern.compile("/v1/[A-Za-z0-9/_.?=&%,+*()!~'-]{1,600}");
    private static final Pattern FILE = Pattern.compile("(history|week|saved)\\.json|learned-[a-z0-9-]{1,40}\\.bin");
    private static final int MOST = 64 << 20;
    private static final ExecutorService UP = Executors.newSingleThreadExecutor(), ASK = Executors.newFixedThreadPool(4);
    private Server() {}

    private static SharedPreferences prefs(Context c) { return c.getSharedPreferences("server", Context.MODE_PRIVATE); }
    static boolean on(Context c) { return !prefs(c).getString("token", "").isEmpty(); }
    private static String host(Context c) { return prefs(c).getString("host", ""); }
    static File file(Context c, String name) { return FILE.matcher(name).matches() ? new File(Store.dir(c, "server"), name) : null; }

    /** Where this city's map data comes from: the server, if it has it, as a folder's address; else null (the project's releases). */
    static String data(Context c, String city) {
        if (!on(c)) return null;
        JSONArray a = about(c).optJSONArray("cities");
        for (int i = 0; a != null && i < a.length(); i++) if (city.equals(a.optString(i))) return "https://" + host(c) + "/v1/data/";
        return null;
    }
    private static JSONObject about(Context c) { try { return new JSONObject(prefs(c).getString("about", "{}")); } catch (Exception e) { return new JSONObject(); } }

    /** For the page: whether there's one, what it's called, what it has, and how much is waiting to go up. */
    static String status(Context c) {
        if (!on(c)) return "{\"on\":false}";
        JSONObject a = about(c); String[] out = Store.dir(c, "outbox").list();
        return Store.obj("on", true, "host", host(c), "name", a.optString("name", host(c)), "has", a.optJSONArray("has"), "logs", prefs(c).getBoolean("logs", false),
            "waiting", (out == null ? 0 : out.length) + rides(c).size()).toString();
    }

    static HttpURLConnection open(Context c, String url, int ms) throws IOException {
        HttpURLConnection h = (HttpURLConnection) new URL(url).openConnection();
        h.setConnectTimeout(Math.min(ms, 10000)); h.setReadTimeout(ms); h.setUseCaches(false); h.setInstanceFollowRedirects(false);
        String t = prefs(c).getString("token", "");
        if (!t.isEmpty() && url.startsWith("https://" + host(c) + "/")) h.setRequestProperty("Authorization", "Bearer " + t);
        return h;
    }
    private static byte[] all(HttpURLConnection h) throws IOException {
        try (InputStream in = h.getResponseCode() < 400 ? h.getInputStream() : h.getErrorStream()) {
            if (in == null) return new byte[0];
            byte[] b = in.readNBytes(MOST + 1); if (b.length > MOST) throw new IOException("too much"); return b;
        }
    }
    private static JSONObject answer(int id, int status, byte[] b) { return Store.obj("id", id, "status", status, "text", b == null ? "" : new String(b, StandardCharsets.UTF_8)); }

    /** One question from the page. The answer has the status (0: none came) and the text. */
    static void call(Context c, int id, String method, String path, String body, String rev, int ms, Consumer<JSONObject> done) {
        ASK.execute(() -> {
            HttpURLConnection h = null; int status = 0; byte[] got = null;
            try {
                if (!on(c) || !PATH.matcher(path).matches() || path.contains("..") || !Arrays.asList("GET", "POST", "PUT", "DELETE").contains(method)) throw new IOException("not allowed");
                h = open(c, "https://" + host(c) + path, Math.max(1000, Math.min(ms, 60000))); h.setRequestMethod(method);
                if (!rev.isEmpty()) h.setRequestProperty("If-Match", rev);
                if (!body.isEmpty()) send(h, body.getBytes(StandardCharsets.UTF_8));
                got = all(h); status = h.getResponseCode();
                if (status == 200 && path.equals("/v1/about")) prefs(c).edit().putString("about", new String(got, StandardCharsets.UTF_8)).apply();
            } catch (Exception e) { status = 0; got = null; Store.log(c, "server", "no answer", Store.obj("path", path.replaceAll("\\?.*", ""), "error", e.getClass().getSimpleName())); }
            finally { if (h != null) h.disconnect(); }
            done.accept(answer(id, status, got));
        });
    }
    private static void send(HttpURLConnection h, byte[] b) throws IOException {
        h.setDoOutput(true); h.setRequestProperty("Content-Type", "application/json"); h.setFixedLengthStreamingMode(b.length);
        try (OutputStream o = h.getOutputStream()) { o.write(b); }
    }

    /** Connect, with the address and the one-off code you scanned or typed. */
    static void join(Context c, int id, String host, String code, Consumer<JSONObject> done) {
        ASK.execute(() -> {
            HttpURLConnection h = null; int status = 0;
            try {
                if (!HOST.matcher(host).matches()) throw new IOException("not an address");
                h = (HttpURLConnection) new URL("https://" + host + "/v1/pair").openConnection();
                h.setConnectTimeout(8000); h.setReadTimeout(12000); h.setUseCaches(false); h.setInstanceFollowRedirects(false); h.setRequestMethod("POST");
                send(h, Store.obj("code", code, "name", Build.MODEL).toString().getBytes(StandardCharsets.UTF_8));
                byte[] b = all(h); status = h.getResponseCode();
                if (status == 200) {
                    JSONObject o = new JSONObject(new String(b, StandardCharsets.UTF_8)); String t = o.getString("token"); o.remove("token");
                    if (!t.matches("[A-Za-z0-9_-]{20,200}")) throw new IOException("odd token");
                    clear(c); prefs(c).edit().putString("host", host).putString("token", t).putString("about", o.toString()).commit();
                }
            } catch (Exception e) { status = status == 200 ? 502 : 0; Store.log(c, "server", "join failed", Store.err(e)); }
            finally { if (h != null) h.disconnect(); }
            Store.log(c, "server", "join", Store.obj("status", status));
            if (status == 200) flush(c);
            done.accept(answer(id, status, null));
        });
    }
    /** Disconnect: the server forgets this phone if it can be reached, and the phone forgets it either way. */
    static void leave(Context c, int id, Consumer<JSONObject> done) {
        ASK.execute(() -> {
            int status = 0; HttpURLConnection h = null;
            try { h = open(c, "https://" + host(c) + "/v1/devices/me", 5000); h.setRequestMethod("DELETE"); status = h.getResponseCode(); } catch (Exception ignored) { }
            finally { if (h != null) h.disconnect(); }
            clear(c); Store.log(c, "server", "left", Store.obj("status", status)); done.accept(answer(id, status, null));
        });
    }
    private static void clear(Context c) {
        prefs(c).edit().clear().commit();
        for (String d : new String[]{"server", "outbox"}) { File[] fs = Store.dir(c, d).listFiles(); if (fs != null) for (File f : fs) f.delete(); }
        Data.forget(c);
    }

    /** One of the files it has for you, if it's changed: 200 a new one's here, 304 the one here is the latest, 404 it has none. */
    static void get(Context c, int id, String name, Consumer<JSONObject> done) {
        ASK.execute(() -> {
            int status = 0; HttpURLConnection h = null; File f = file(c, name), tmp = f == null ? null : new File(f.getPath() + ".part");
            try {
                if (f == null || !on(c)) throw new IOException("not allowed");
                h = open(c, "https://" + host(c) + "/v1/files/" + name, 60000);
                if (f.exists()) h.setRequestProperty("If-None-Match", prefs(c).getString("tag:" + name, ""));
                status = h.getResponseCode();
                if (status == 200) {
                    try (InputStream in = h.getInputStream(); FileOutputStream o = new FileOutputStream(tmp)) { byte[] b = new byte[1 << 16]; int n; long all = 0; while ((n = in.read(b)) > 0) { if ((all += n) > MOST) throw new IOException("too much"); o.write(b, 0, n); } }
                    if (!on(c)) throw new IOException("left");     // disconnected meanwhile
                    if (!tmp.renameTo(f)) throw new IOException("couldn't keep it");
                    prefs(c).edit().putString("tag:" + name, h.getHeaderField("ETag") == null ? "" : h.getHeaderField("ETag")).apply();
                } else if (status == 404) f.delete();
            } catch (Exception e) { status = 0; if (tmp != null) tmp.delete(); }
            finally { if (h != null) h.disconnect(); }
            done.accept(answer(id, status, null));
        });
    }

    /* ---------- going up: rides from files/rides, and notes (ratings, plans, logs if you've said so) from an outbox ---------- */
    private static Set<String> rides(Context c) {
        Set<String> out = new HashSet<>(), sent = prefs(c).getStringSet("sent", new HashSet<>()); String[] fs = Store.dir(c, "rides").list();
        if (fs != null) for (String f : fs) { String id = f.replace(".jsonl", ""); if (!sent.contains(id) && !(RideService.running && id.equals(RideService.rideId))) out.add(id); }
        return out;
    }
    static void note(Context c, String kind, String name, String json) {
        if (!on(c)) return;
        File f = new File(Store.dir(c, "outbox"), kind.replaceAll("[^a-z]", "") + "~" + name.replaceAll("[^A-Za-z0-9._-]", "_") + ".json");
        try (FileOutputStream o = new FileOutputStream(f)) { o.write(json.getBytes(StandardCharsets.UTF_8)); } catch (IOException e) { Store.log(c, "server", "note not kept", Store.err(e)); }
    }
    static void logs(Context c, boolean on) { prefs(c).edit().putBoolean("logs", on).apply(); }
    private static boolean settled(int s) { return s == 204 || s == 400 || s == 404 || s == 413; }     // there, or not one it'll ever take: don't keep trying
    /** Everything that's waiting, oldest first. It stops at the first that doesn't get through, and starts there next time. */
    static void flush(Context app) {
        Context c = app.getApplicationContext(); if (!on(c)) return;
        UP.execute(() -> {
            if (!on(c)) return; int n = 0;
            if (prefs(c).getBoolean("logs", false)) {     // earlier sessions' logs, once each
                File[] fs = Store.dir(c, "log").listFiles(); long since = prefs(c).getLong("logged", System.currentTimeMillis() - 86400000L), at = System.currentTimeMillis();
                if (fs != null) for (File f : fs) if (!f.getName().contains(Store.SESSION) && f.lastModified() > since) note(c, "log", f.getName().replace(".jsonl", ""), Store.lines(f).toString());
                prefs(c).edit().putLong("logged", at).apply();
            }
            try {
                String[] ids = rides(c).toArray(new String[0]); Arrays.sort(ids);
                for (String id : ids) {
                    if (!settled(put(c, "/v1/rides/" + id, Store.lines(new File(Store.dir(c, "rides"), id + ".jsonl")).toString().getBytes(StandardCharsets.UTF_8)))) return;
                    Set<String> sent = new HashSet<>(prefs(c).getStringSet("sent", new HashSet<>())); sent.add(id); prefs(c).edit().putStringSet("sent", sent).commit(); n++;
                }
                File[] fs = Store.dir(c, "outbox").listFiles(); if (fs == null) return;
                Arrays.sort(fs, (x, y) -> Long.compare(x.lastModified(), y.lastModified()));
                for (File f : fs) {
                    String[] k = f.getName().replaceAll("\\.json$", "").split("~", 2);
                    if (!settled(k.length < 2 ? 404 : put(c, "/v1/notes/" + k[0] + "/" + k[1], Files.readAllBytes(f.toPath())))) return;
                    f.delete(); n++;
                }
            } catch (Exception e) { Store.log(c, "server", "upload stopped", Store.err(e)); }
            finally { if (n > 0) Store.log(c, "server", "sent", Store.obj("n", n)); }
        });
    }
    private static int put(Context c, String path, byte[] b) {
        HttpURLConnection h = null;
        try { if (!on(c)) return 0; h = open(c, "https://" + host(c) + path, 30000); h.setRequestMethod("PUT"); send(h, b); return h.getResponseCode(); }
        catch (Exception e) { return 0; } finally { if (h != null) h.disconnect(); }
    }
}
