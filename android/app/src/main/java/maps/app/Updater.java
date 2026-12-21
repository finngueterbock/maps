package maps.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;

import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/** The app updates itself from the project's latest release on GitHub (version.json and maps.apk): it fetches a newer
 *  version when there is one and puts it on when you leave the app, never during a ride. Android allows this without
 *  asking each time, once maps may "install unknown apps". Updates only install over a build signed with the same key. */
final class Updater {
    static volatile boolean stop;            // Android wants the job to end
    static volatile String held;             // an update waiting for a map download to finish, and why it was run
    static volatile boolean foreground;      // the app is on screen: wait, so it isn't closed under you
    private static volatile boolean busy;
    private static final int JOB = 7;

    private static SharedPreferences prefs(Context c) { return c.getSharedPreferences("update", Context.MODE_PRIVATE); }
    private static File apk(Context c, int v) { return new File(c.getCacheDir(), "maps-" + v + ".apk"); }
    static boolean allowed(Context c) { return c.getPackageManager().canRequestPackageInstalls(); }

    static String status(Context c) {
        SharedPreferences p = prefs(c); int latest = p.getInt("latest", 0);
        return Store.obj("have", BuildConfig.VERSION_CODE, "latest", latest, "ready", latest > BuildConfig.VERSION_CODE && p.getInt("ready", 0) == latest && apk(c, latest).exists(),
            "allowed", allowed(c), "checked", p.getLong("checked", 0), "error", p.getString("error", "")).toString();
    }

    /** why: "open" (the app came up), "closed" (you left it), "check" (Check in settings), "now" (Update now), "job" (every few hours). */
    static void run(Context c, String why) {
        Context a = c.getApplicationContext();
        if (BuildConfig.DATA_URL.isEmpty()) return;     // a local build: nowhere to update from
        if ("open".equals(why) && System.currentTimeMillis() - prefs(a).getLong("checked", 0) < 20 * 60000) return;
        if (!busy) Fetch.app(a, why);     // in the background, so it carries on if you leave
    }

    /** Blocking: check, fetch and maybe install. Returns once done (the job waits on it). */
    static void go(Context c, String why) {
        if (busy) return;
        busy = true; stop = false;
        SharedPreferences p = prefs(c);
        try {
            int latest = p.getInt("latest", 0);
            if (!"closed".equals(why) || latest <= BuildConfig.VERSION_CODE) {
                JSONObject v = new JSONObject(new String(get(BuildConfig.DATA_URL + "version.json"), "UTF-8"));
                latest = v.optInt("version");
                p.edit().putInt("latest", latest).putString("sha", v.optString("sha256")).putLong("checked", System.currentTimeMillis()).remove("error").apply();
            }
            if (latest <= BuildConfig.VERSION_CODE) { tidy(c, -1); return; }
            File f = apk(c, latest);
            if (p.getInt("ready", 0) != latest || !f.exists()) {
                tidy(c, latest); File part = new File(f.getPath() + ".part");
                download(c, BuildConfig.DATA_URL + "maps.apk", part, "Downloading maps build " + latest);
                String sha = p.getString("sha", "");
                if (!sha.isEmpty() && !sha.equalsIgnoreCase(Data.hash(part))) { part.delete(); throw new Exception("download didn't match"); }
                if (!part.renameTo(f)) throw new Exception("couldn't keep the download");
                p.edit().putInt("ready", latest).apply();
                Store.log(c, "update", "downloaded", Store.obj("version", latest, "why", why));
            }
            if (RideService.running) { Store.log(c, "update", "waiting for the ride to end"); return; }
            if (Data.busy) { held = "now".equals(why) ? why : "closed"; Store.log(c, "update", "waiting for the map download"); return; }     // installing would cut it off
            if (!allowed(c)) { Store.log(c, "update", "needs the install permission"); return; }
            if (foreground && !"now".equals(why)) { Store.log(c, "update", "ready, goes on when you leave the app"); return; }
            install(c, f, latest, "now".equals(why));
        } catch (Exception e) {
            p.edit().putString("error", String.valueOf(e.getMessage())).apply();
            Store.log(c, "update", "failed", Store.err(e));
            if ("now".equals(why)) Fetch.note(c, "maps didn't update", "Tap to try again, in Settings");
        } finally { busy = false; }
    }

    private static void install(Context c, File f, int v, boolean now) throws Exception {
        PackageInstaller pi = c.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams sp = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        sp.setAppPackageName(c.getPackageName());
        sp.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
        sp.setInstallReason(PackageManager.INSTALL_REASON_USER);
        sp.setSize(f.length());
        int id = pi.createSession(sp);
        try (PackageInstaller.Session s = pi.openSession(id)) {
            try (OutputStream o = s.openWrite("base.apk", 0, f.length()); InputStream in = new FileInputStream(f)) {
                byte[] buf = new byte[65536]; int n; while ((n = in.read(buf)) > 0) o.write(buf, 0, n); s.fsync(o);
            }
            prefs(c).edit().putBoolean("tell", now).apply();
            Intent i = new Intent(c, Done.class).putExtra("version", v);
            s.commit(PendingIntent.getBroadcast(c, id, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_MUTABLE).getIntentSender());
        }
        Store.log(c, "update", "installing", Store.obj("version", v, "now", now));
    }

    /** What Android says about the install. Usually the app is closed and replaced before this comes. */
    public static class Done extends BroadcastReceiver {
        @Override public void onReceive(Context c, Intent i) {
            int st = i.getIntExtra(PackageInstaller.EXTRA_STATUS, -999);
            if (st == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                // Android wants a yes this time (the first update, or it decided so): ask now if the app is open, otherwise leave a note
                Intent ok = i.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class);
                Store.log(c, "update", "Android asks to confirm", Store.obj("open", foreground));
                if (ok != null && foreground) { ok.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK); c.startActivity(ok); }
                else note(c, "A new version of maps is ready", "Tap, then confirm the update");
            } else if (st != PackageInstaller.STATUS_SUCCESS) {
                String m = i.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
                prefs(c).edit().putString("error", m == null ? "status " + st : m).apply();
                Store.log(c, "update", "install failed", Store.obj("status", st, "message", m));
            }
        }
    }

    /** After an update: tidy up and, if you asked for it with Update now, say it's done (the app doesn't reopen by itself). */
    public static class Replaced extends BroadcastReceiver {
        @Override public void onReceive(Context c, Intent i) {
            tidy(c, -1);
            SharedPreferences p = prefs(c);
            Store.log(c, "update", "updated", Store.obj("version", BuildConfig.VERSION_NAME));
            if (p.getBoolean("tell", false)) { p.edit().remove("tell").apply(); note(c, "maps is updated to " + BuildConfig.VERSION_NAME, "Tap to open"); }
            schedule(c);
        }
    }

    /** Every few hours in the background too, so it's up to date before you next open it. */
    public static class Job extends JobService {
        @Override public boolean onStartJob(JobParameters jp) {
            new Thread(() -> { go(getApplicationContext(), "job"); getSystemService(NotificationManager.class).cancel(Fetch.APP); jobFinished(jp, false); }, "update-job").start();
            return true;
        }
        @Override public boolean onStopJob(JobParameters jp) { stop = true; return false; }
    }

    static void schedule(Context c) {
        JobScheduler js = c.getSystemService(JobScheduler.class);
        if (js.getPendingJob(JOB) != null) return;
        js.schedule(new JobInfo.Builder(JOB, new ComponentName(c, Job.class)).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setPeriodic(6 * 3600000L, 3600000L).setPersisted(true).build());
    }

    private static void note(Context c, String title, String text) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        // no dot on the app's icon for these (the old channel had one, and its setting can't be changed, so it's replaced)
        if (nm.getNotificationChannel("update") != null) nm.deleteNotificationChannel("update");
        NotificationChannel ch = new NotificationChannel("updates", "Updates", NotificationManager.IMPORTANCE_LOW); ch.setShowBadge(false); nm.createNotificationChannel(ch);
        PendingIntent open = PendingIntent.getActivity(c, 3, new Intent(c, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE);
        nm.notify(3, new Notification.Builder(c, "updates").setSmallIcon(R.drawable.icon_fg).setContentTitle(title).setContentText(text)
            .setContentIntent(open).setAutoCancel(true).setColor(0xff6a43ff).build());
    }

    /** Drop downloaded versions other than keep. */
    private static void tidy(Context c, int keep) {
        File[] fs = c.getCacheDir().listFiles((d, n) -> n.startsWith("maps-") && n.endsWith(".apk"));
        if (fs != null) for (File f : fs) if (!f.getName().equals("maps-" + keep + ".apk")) f.delete();
    }

    private static HttpURLConnection open(String url) throws Exception {
        HttpURLConnection h = (HttpURLConnection) new URL(url).openConnection();
        h.setConnectTimeout(10000); h.setReadTimeout(30000); h.setUseCaches(false); h.setInstanceFollowRedirects(true);
        if (h.getResponseCode() != 200) { int code = h.getResponseCode(); h.disconnect(); throw new Exception(url.substring(url.lastIndexOf('/') + 1) + " " + code); }
        return h;
    }
    private static byte[] get(String url) throws Exception {
        HttpURLConnection h = open(url);
        try (InputStream in = h.getInputStream()) { return in.readAllBytes(); } finally { h.disconnect(); }
    }
    private static void download(Context c, String url, File to, String title) throws Exception {
        HttpURLConnection h = open(url);
        try (InputStream in = h.getInputStream(); OutputStream o = new FileOutputStream(to)) {
            byte[] b = new byte[65536]; int n; long got = 0, size = h.getContentLengthLong();
            while ((n = in.read(b)) > 0) { if (stop) throw new Exception("stopped"); o.write(b, 0, n); got += n; Fetch.show(c, Fetch.APP, title, got, size); }
        } finally { h.disconnect(); }
    }
}
