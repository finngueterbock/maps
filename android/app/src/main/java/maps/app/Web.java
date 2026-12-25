package maps.app;

import android.content.Context;
import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The page is served from inside the app, at a made-up https address that never reaches the network (Android sets
 * appassets.androidplatform.net aside for this): the page itself from the app's assets (web/ in the repo), the map
 * data from the files downloaded by Data, and /region.js, which tells the page the cities there are and the one in use.
 */
final class Web {
    static final String ORIGIN = "https://appassets.androidplatform.net";
    private static final Pattern RANGE = Pattern.compile("bytes=(\\d+)-(\\d*)");
    private static final Map<String, String> TYPES = new HashMap<>();
    static {
        TYPES.put("html", "text/html"); TYPES.put("js", "application/javascript"); TYPES.put("css", "text/css"); TYPES.put("json", "application/json");
        TYPES.put("png", "image/png"); TYPES.put("svg", "image/svg+xml"); TYPES.put("woff2", "font/woff2"); TYPES.put("pbf", "application/x-protobuf");
        TYPES.put("txt", "text/plain"); TYPES.put("pmtiles", "application/octet-stream"); TYPES.put("bin", "application/octet-stream");
    }

    private Web() {}

    private static String type(String path) {
        String ext = path.substring(path.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
        String t = TYPES.get(ext); return t == null ? "application/octet-stream" : t;
    }

    /** Called for every request the page makes. */
    static WebResourceResponse serve(Context c, WebResourceRequest r) {
        Uri u = r.getUrl();
        if (!u.toString().startsWith(ORIGIN + "/")) return nope(403);     // nothing leaves the phone from the page
        String path = u.getPath() == null || u.getPath().equals("/") ? "/index.html" : u.getPath();
        if (path.contains("..")) return nope(403);
        try {
            if (path.equals("/region.js")) return text("application/javascript", "window.REGION=" + region(c) + ";window.CITIES=" + Data.cities(c) + ";window.CITYAUTO=" + Data.auto(c) + ";");
            if (path.startsWith("/data/")) {
                File f = new File(Data.dir(c), path.substring(6));
                if (!f.getParentFile().equals(Data.dir(c)) || !f.exists()) return nope(404);
                return file(f, header(r, "Range"));
            }
            if (path.startsWith("/server/")) {     // what a server of your own has sent, kept here (Server)
                File f = Server.on(c) ? Server.file(c, path.substring(8)) : null;
                return f == null || !f.exists() ? nope(404) : file(f, null);
            }
            InputStream in = c.getAssets().open("web" + path);
            return ok(type(path), in);
        } catch (IOException e) { return nope(404); }
    }

    /** The city in use: from its downloaded data, or as built into the app until there is some. */
    static String region(Context c) {
        File f = new File(Data.dir(c), "region.json");
        try {
            if (f.exists()) return new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8);
            org.json.JSONObject o = Data.about(c, Data.city(c)); return o == null ? "{}" : o.toString();
        } catch (IOException e) { return "{}"; }
    }

    private static String header(WebResourceRequest r, String name) {
        for (Map.Entry<String, String> e : r.getRequestHeaders().entrySet()) if (e.getKey().equalsIgnoreCase(name)) return e.getValue();
        return null;
    }

    private static Map<String, String> headers() {
        Map<String, String> h = new HashMap<>();
        h.put("Cache-Control", "no-store"); h.put("Access-Control-Allow-Origin", ORIGIN); h.put("X-Content-Type-Options", "nosniff");
        return h;
    }
    private static WebResourceResponse ok(String type, InputStream in) {
        String enc = type.startsWith("text/") || type.endsWith("javascript") || type.endsWith("json") ? "utf-8" : null;
        return new WebResourceResponse(type, enc, 200, "OK", headers(), in);
    }
    private static WebResourceResponse text(String type, String s) { return ok(type, new ByteArrayInputStream(s.getBytes(StandardCharsets.UTF_8))); }
    private static WebResourceResponse nope(int code) {
        return new WebResourceResponse("text/plain", "utf-8", code, code == 404 ? "Not Found" : "Forbidden", headers(), new ByteArrayInputStream(new byte[0]));
    }

    /** A data file, or part of one (the map is read a piece at a time). */
    private static WebResourceResponse file(File f, String want) throws IOException {
        long n = f.length(), a = 0, b = n - 1;
        Matcher m = want == null ? null : RANGE.matcher(want.trim());
        boolean part = m != null && m.matches();
        if (part) { a = Long.parseLong(m.group(1)); if (!m.group(2).isEmpty()) b = Math.min(n - 1, Long.parseLong(m.group(2))); }
        if (a > b) return nope(404);
        // the WebView skips to the start of the range itself but doesn't stop at its end, so it gets the file up to the last byte asked for
        InputStream in = new Limited(new FileInputStream(f), b + 1);
        Map<String, String> h = headers(); h.put("Accept-Ranges", "bytes"); h.put("Content-Length", String.valueOf(b - a + 1));
        if (part) h.put("Content-Range", "bytes " + a + "-" + b + "/" + n);
        return new WebResourceResponse(type(f.getName()), null, part ? 206 : 200, part ? "Partial Content" : "OK", h, in);
    }

    /** At most n bytes of a stream. */
    private static final class Limited extends java.io.FilterInputStream {
        private long left;
        Limited(InputStream in, long n) { super(in); left = n; }
        @Override public int read() throws IOException { if (left <= 0) return -1; int c = super.read(); if (c >= 0) left--; return c; }
        @Override public int read(byte[] b, int off, int len) throws IOException {
            if (left <= 0) return -1;
            int n = super.read(b, off, (int) Math.min(len, left)); if (n > 0) left -= n; return n;
        }
        @Override public long skip(long n) throws IOException { long k = super.skip(Math.min(n, left)); left -= k; return k; }
        @Override public int available() throws IOException { return (int) Math.min(super.available(), left); }
    }
}
