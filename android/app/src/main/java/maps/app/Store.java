package maps.app;

import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.content.Context;
import android.net.Uri;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.FileReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.text.SimpleDateFormat;
import java.util.Arrays;
import java.util.Date;
import java.util.Locale;

/** Everything the app keeps, all on the phone: the debug log, rides, and notes (feedback you gave, crashes). Nothing is sent
 *  anywhere, unless you've connected a server of your own (Server); Share in Settings hands the log and notes to another app if you want to pass them on. */
final class Store {
    private Store() {}
    static final String SESSION = new SimpleDateFormat("yyyyMMdd-HHmmss", Locale.ROOT).format(new Date());
    private static final long KEEP_LOGS = 30L * 86400000;

    static File dir(Context c, String name) { File d = new File(c.getFilesDir(), name); d.mkdirs(); return d; }

    static String stamp() { return new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSSZ", Locale.ROOT).format(new Date()); }

    /** One line in the debug log: what happened, from where, with any detail. */
    static void log(Context c, String from, String what, JSONObject detail) {
        try {
            JSONObject o = detail == null ? new JSONObject() : new JSONObject(detail.toString());
            o.put("at", stamp()); o.put("from", from); o.put("what", what);
            append(new File(dir(c, "log"), "log-" + SESSION + ".jsonl"), o.toString());
        } catch (Exception ignored) { }
    }
    static void log(Context c, String from, String what) { log(c, from, what, null); }

    static synchronized void append(File f, String line) {
        try (FileOutputStream o = new FileOutputStream(f, true)) { o.write((line + "\n").getBytes(StandardCharsets.UTF_8)); } catch (Exception ignored) { }
    }

    static JSONArray lines(File f) {
        JSONArray a = new JSONArray();
        try (BufferedReader r = new BufferedReader(new FileReader(f))) {
            String l;
            while ((l = r.readLine()) != null) { try { a.put(new JSONObject(l)); } catch (Exception ignored) { } }
        } catch (Exception ignored) { }
        return a;
    }

    /** A note kept on the phone. kind: plan, pick, feedback, crash. */
    static void send(Context c, String kind, String name, Object data) {
        try {
            JSONObject o = new JSONObject();
            o.put("at", stamp()); o.put("name", name); o.put("data", data); o.put("app", BuildConfig.VERSION_NAME);
            append(new File(dir(c, "notes"), kind.replaceAll("[^a-z]", "") + ".jsonl"), o.toString());
            Server.note(c, kind, name, data instanceof String ? JSONObject.quote((String) data) : String.valueOf(data));     // if you have a server of your own
        } catch (Exception e) { log(c, "store", "note failed", err(e)); }
    }

    /** Logs older than a month go. */
    static void tidy(Context c) {
        File[] fs = dir(c, "log").listFiles();
        if (fs != null) for (File f : fs) if (System.currentTimeMillis() - f.lastModified() > KEEP_LOGS) f.delete();
    }

    /** The last few sessions' logs and all the notes, as one text file, to the share sheet. */
    static void shareLog(Activity a) {
        try {
            File out = new File(Shared.dir(a), "maps-log-" + SESSION + ".txt");
            try (FileOutputStream o = new FileOutputStream(out)) {
                o.write(("maps " + BuildConfig.VERSION_NAME + " on " + Build.MODEL + ", Android " + Build.VERSION.RELEASE + "\n").getBytes(StandardCharsets.UTF_8));
                File[] logs = dir(a, "log").listFiles();
                if (logs != null) {
                    Arrays.sort(logs, (x, y) -> x.getName().compareTo(y.getName()));
                    for (int i = Math.max(0, logs.length - 3); i < logs.length; i++) { o.write(("\n== " + logs[i].getName() + "\n").getBytes(StandardCharsets.UTF_8)); o.write(Files.readAllBytes(logs[i].toPath())); }
                }
                File[] notes = dir(a, "notes").listFiles();
                if (notes != null) for (File f : notes) { o.write(("\n== notes: " + f.getName() + "\n").getBytes(StandardCharsets.UTF_8)); o.write(Files.readAllBytes(f.toPath())); }
            }
            share(a, out, "text/plain", "maps debug log");
        } catch (Exception e) { log(a, "store", "share log failed", err(e)); }
    }

    static void share(Activity a, File f, String type, String subject) {
        Uri u = Shared.uri(a, f);
        Intent i = new Intent(Intent.ACTION_SEND).setType(type).putExtra(Intent.EXTRA_STREAM, u).putExtra(Intent.EXTRA_SUBJECT, subject)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        i.setClipData(ClipData.newRawUri(f.getName(), u));     // so the share sheet itself may show the file too
        a.runOnUiThread(() -> a.startActivity(Intent.createChooser(i, subject)));
    }

    static JSONObject err(Throwable e) {
        JSONObject o = new JSONObject();
        try { o.put("error", String.valueOf(e)); } catch (Exception ignored) { }
        return o;
    }

    static JSONObject obj(Object... kv) {
        JSONObject o = new JSONObject();
        try { for (int i = 0; i + 1 < kv.length; i += 2) o.put(String.valueOf(kv[i]), kv[i + 1]); } catch (Exception ignored) { }
        return o;
    }
}
