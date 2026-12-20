package maps.app;

import android.net.Uri;

import org.json.JSONObject;

import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Places handed over by other apps: geo:51.508,-0.128, geo:0,0?q=51.508,-0.128(Label), geo:0,0?q=an+address, google.navigation:q=... */
final class Places {
    private static final Pattern LL = Pattern.compile("^\\s*(-?\\d+(?:\\.\\d+)?)\\s*,\\s*(-?\\d+(?:\\.\\d+)?)\\s*(?:\\((.*)\\))?\\s*$");

    /** {lat, lon, label?} or {q}, or null if there's nothing usable. */
    static JSONObject from(Uri u) {
        try {
            String scheme = u.getScheme(), ssp = u.getEncodedSchemeSpecificPart();
            if (ssp == null) return null;
            String where = ssp, query = "";
            int k = ssp.indexOf('?');
            if (k >= 0) { where = ssp.substring(0, k); query = ssp.substring(k + 1); }
            if ("google.navigation".equals(scheme)) { query = ssp; where = ""; }
            String q = null;
            for (String part : query.split("&")) if (part.startsWith("q=")) q = URLDecoder.decode(part.substring(2), StandardCharsets.UTF_8.name()).trim();
            if (q != null && !q.isEmpty()) {
                Matcher m = LL.matcher(q);
                if (m.matches()) return at(m.group(1), m.group(2), m.group(3));
                return new JSONObject().put("q", q.length() > 200 ? q.substring(0, 200) : q);
            }
            Matcher m = LL.matcher(URLDecoder.decode(where.split(";")[0], StandardCharsets.UTF_8.name()));
            if (m.matches()) return at(m.group(1), m.group(2), null);
        } catch (Exception ignored) { }
        return null;
    }

    private static JSONObject at(String la, String lo, String label) throws Exception {
        double lat = Double.parseDouble(la), lon = Double.parseDouble(lo);
        if ((lat == 0 && lon == 0) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
        JSONObject o = new JSONObject().put("lat", lat).put("lon", lon);
        if (label != null && !label.trim().isEmpty()) o.put("label", label.trim());
        return o;
    }
}
