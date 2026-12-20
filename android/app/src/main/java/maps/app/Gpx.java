package maps.app;

import android.app.Activity;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStreamWriter;
import java.io.Writer;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;

/** A recorded ride as a GPX file, for Strava, Komoot or anything else, through the share sheet. */
final class Gpx {
    private Gpx() {}

    static void share(Activity a, String id) {
        try {
            JSONArray pts = Store.lines(new File(Store.dir(a, "rides"), id + ".jsonl"));
            SimpleDateFormat iso = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.ROOT); iso.setTimeZone(TimeZone.getTimeZone("UTC"));
            File out = new File(Shared.dir(a), "ride-" + id + ".gpx"); String kind = "cycling";
            for (int i = 0; i < pts.length(); i++) { JSONObject p = pts.getJSONObject(i); if ("start".equals(p.optString("type")) && "walk".equals(p.optString("mode"))) kind = "walking"; }
            try (Writer w = new OutputStreamWriter(new FileOutputStream(out), StandardCharsets.UTF_8)) {
                w.write("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<gpx version=\"1.1\" creator=\"maps\" xmlns=\"http://www.topografix.com/GPX/1/1\">\n");
                w.write("<trk><name>" + id + "</name><type>" + kind + "</type><trkseg>\n");
                for (int i = 0; i < pts.length(); i++) {
                    JSONObject p = pts.getJSONObject(i);
                    if (!p.has("la") || !p.has("lo")) continue;
                    w.write(String.format(Locale.ROOT, "<trkpt lat=\"%.7f\" lon=\"%.7f\">", p.getDouble("la"), p.getDouble("lo")));
                    if (p.has("alt")) w.write(String.format(Locale.ROOT, "<ele>%.1f</ele>", p.getDouble("alt")));
                    if (p.has("t")) w.write("<time>" + iso.format(new Date(p.getLong("t"))) + "</time>");
                    w.write("</trkpt>\n");
                }
                w.write("</trkseg></trk>\n</gpx>\n");
            }
            Store.share(a, out, "application/gpx+xml", "Ride " + id);
            Store.log(a, "ride", "shared as gpx", Store.obj("id", id));
        } catch (Exception e) { Store.log(a, "ride", "gpx failed", Store.err(e)); }
    }
}
