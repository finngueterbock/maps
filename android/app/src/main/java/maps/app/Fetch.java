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
import android.os.Build;
import android.os.PersistableBundle;

import java.util.Locale;

/**
 * Downloads that carry on when you leave the app, with how far they've got in a notification: the map data (Data) and the
 * app's own updates (Updater). Android runs them as jobs. The ones you ask for are "user-initiated data transfers" on
 * Android 14 and later, with no time limit; the rest are ordinary jobs, which pick up where they left off if cut short.
 */
public class Fetch extends JobService {
    static final int MAP = 8, APP = 9;      // the job and its notification
    private static final int NOTE = 4;      // what's left behind when one ends

    static void map(Context c, String city, long bytes, boolean asked) {
        PersistableBundle x = new PersistableBundle(); x.putString("city", city); x.putBoolean("asked", asked);
        start(c, MAP, x, bytes, asked, asked ? JobInfo.NETWORK_TYPE_ANY : JobInfo.NETWORK_TYPE_UNMETERED);
    }
    static void app(Context c, String why) {
        PersistableBundle x = new PersistableBundle(); x.putString("why", why);
        start(c, APP, x, 0, "now".equals(why) || "check".equals(why), JobInfo.NETWORK_TYPE_ANY);
    }
    private static void start(Context c, int id, PersistableBundle x, long bytes, boolean asked, int net) {
        JobScheduler js = c.getSystemService(JobScheduler.class); int r = JobScheduler.RESULT_FAILURE;
        try {
            JobInfo.Builder b = job(c, id, x, net);
            if (asked && Build.VERSION.SDK_INT >= 34) b.setUserInitiated(true).setEstimatedNetworkBytes(bytes > 0 ? bytes : JobInfo.NETWORK_BYTES_UNKNOWN, JobInfo.NETWORK_BYTES_UNKNOWN);
            else if (id == APP) b.setExpedited(true);
            r = js.schedule(b.build());
        } catch (Exception e) { Store.log(c, "fetch", "job refused", Store.err(e)); }
        if (r != JobScheduler.RESULT_SUCCESS) r = js.schedule(job(c, id, x, net).build());     // not on screen any more, or out of quota: an ordinary one
        Store.log(c, "fetch", "job", Store.obj("id", id, "asked", asked, "ok", r == JobScheduler.RESULT_SUCCESS));
    }
    private static JobInfo.Builder job(Context c, int id, PersistableBundle x, int net) {
        return new JobInfo.Builder(id, new ComponentName(c, Fetch.class)).setExtras(x).setRequiredNetworkType(net).setBackoffCriteria(10000, JobInfo.BACKOFF_POLICY_LINEAR);
    }
    static boolean pending(Context c, int id) { return c.getSystemService(JobScheduler.class).getPendingJob(id) != null; }
    static void cancel(Context c, int id) { c.getSystemService(JobScheduler.class).cancel(id); c.getSystemService(NotificationManager.class).cancel(id); }

    @Override public boolean onStartJob(JobParameters jp) {
        int id = jp.getJobId(); PersistableBundle x = jp.getExtras(); Context c = getApplicationContext();
        if (Build.VERSION.SDK_INT >= 34 && jp.isUserInitiatedJob())     // these must show a notification straight away
            setNotification(jp, id, progress(c, id, id == MAP ? Data.title(c, x.getString("city", "")) : "Checking for a new version", 0, 0), JOB_END_NOTIFICATION_POLICY_REMOVE);
        new Thread(() -> {
            boolean again = false;
            try { if (id == MAP) again = Data.work(c, x.getString("city", ""), x.getBoolean("asked")); else Updater.go(c, x.getString("why", "job")); }
            finally { c.getSystemService(NotificationManager.class).cancel(id); jobFinished(jp, again); }
        }, id == MAP ? "data-get" : "update").start();
        return true;
    }
    /** Android wants it to stop: the connection went, or time's up. It starts again when it can, unless it was called off. */
    @Override public boolean onStopJob(JobParameters jp) {
        int why = jp.getStopReason(); boolean again = why != JobParameters.STOP_REASON_CANCELLED_BY_APP && why != JobParameters.STOP_REASON_USER;
        Store.log(this, "fetch", "job stopped", Store.obj("id", jp.getJobId(), "why", why, "again", again));
        if (jp.getJobId() == MAP) Data.pause(jp.getExtras().getString("city", ""), again); else Updater.stop = true;
        return again;
    }

    private static NotificationManager channel(Context c, String id, String name) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        NotificationChannel ch = new NotificationChannel(id, name, NotificationManager.IMPORTANCE_LOW); ch.setShowBadge(false); nm.createNotificationChannel(ch); return nm;
    }
    private static PendingIntent open(Context c) {
        return PendingIntent.getActivity(c, 3, new Intent(c, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE);
    }
    private static Notification progress(Context c, int id, String title, long got, long size) {
        channel(c, "downloads", "Downloads");
        Notification.Builder b = new Notification.Builder(c, "downloads").setSmallIcon(R.drawable.icon_fg).setContentTitle(title).setColor(0xff6a43ff)
            .setContentText(size > 0 ? String.format(Locale.UK, "%d of %d MB", Math.round(got / 1e6), Math.max(1, Math.round(size / 1e6))) : "Starting…")
            .setProgress(1000, size > 0 ? (int) (1000 * got / size) : 0, size <= 0).setOngoing(true).setOnlyAlertOnce(true).setContentIntent(open(c));
        if (id == MAP) b.addAction(new Notification.Action.Builder(null, "Stop", PendingIntent.getBroadcast(c, id, new Intent(c, Stop.class), PendingIntent.FLAG_IMMUTABLE)).build());
        return b.build();
    }
    private static volatile long shown;
    /** How far it's got, about once a second. */
    static void show(Context c, int id, String title, long got, long size) {
        long now = System.currentTimeMillis(); if (now - shown < 900 && got < size) return; shown = now;
        c.getSystemService(NotificationManager.class).notify(id, progress(c, id, title, got, size));
    }
    /** How it ended, when you're not in the app to see. */
    static void note(Context c, String title, String text) {
        if (Updater.foreground) return;
        channel(c, "downloads", "Downloads").notify(NOTE, new Notification.Builder(c, "downloads").setSmallIcon(R.drawable.icon_fg).setContentTitle(title).setContentText(text)
            .setContentIntent(open(c)).setAutoCancel(true).setColor(0xff6a43ff).build());
    }
    static void clear(Context c) { c.getSystemService(NotificationManager.class).cancel(NOTE); }

    /** Stop, on the map's notification. */
    public static class Stop extends BroadcastReceiver {
        @Override public void onReceive(Context c, Intent i) { Data.halt(c); }
    }
}
