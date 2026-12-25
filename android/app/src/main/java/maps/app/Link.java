package maps.app;

import android.content.Context;
import android.net.Uri;
import android.util.Base64;

import org.json.JSONObject;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.function.Consumer;
import java.util.regex.Pattern;

/**
 * The desktop site (MAPS_WEB at build time; none unless it's set). Two jobs: links from the QR codes it shows (and a server of your
 * own shows: see Server), and sending the
 * snapshot the page has packed and encrypted (web/link.js). It only ever goes to the site built into the app, whatever a code says.
 */
final class Link {
    private static final Pattern CODE = Pattern.compile("[srpd]=[A-Za-z0-9_.-]{1,4000}");
    private static final Pattern ID = Pattern.compile("[0-9a-f]{32}");
    private Link() {}

    /** What's in https://site/go#... or, by way of the browser, maps-app://link?...; null if it's neither. */
    static JSONObject from(Uri u) {
        String code = null;
        if ("https".equals(u.getScheme()) && "/go".equals(u.getPath())) code = u.getEncodedFragment();
        else if ("maps-app".equals(u.getScheme()) && "link".equals(u.getHost())) code = u.getEncodedQuery();
        return code != null && CODE.matcher(code).matches() ? Store.obj("link", code) : null;
    }

    /** Send it, and say how it went: { ok, status } (status 0: no connection). */
    static void send(Context c, String id, String b64, Consumer<JSONObject> done) {
        new Thread(() -> {
            int status = 0;
            HttpURLConnection h = null;
            try {
                if (BuildConfig.WEB.isEmpty() || !ID.matcher(id).matches()) throw new IllegalArgumentException("no site, or not a code");
                byte[] b = Base64.decode(b64, Base64.DEFAULT);
                h = (HttpURLConnection) new URL(BuildConfig.WEB + "/relay/" + id).openConnection();
                h.setRequestMethod("PUT"); h.setDoOutput(true); h.setInstanceFollowRedirects(false); h.setUseCaches(false);
                h.setConnectTimeout(15000); h.setReadTimeout(60000); h.setFixedLengthStreamingMode(b.length);
                h.setRequestProperty("Content-Type", "application/octet-stream");
                try (OutputStream o = h.getOutputStream()) { o.write(b); }
                status = h.getResponseCode();
            } catch (Exception e) { Store.log(c, "link", "not sent", Store.err(e)); }
            finally { if (h != null) h.disconnect(); }
            Store.log(c, "link", "sent", Store.obj("status", status));
            done.accept(Store.obj("ok", status == 204, "status", status));
        }, "link").start();
    }
}
