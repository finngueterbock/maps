package maps.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.drawable.Icon;
import android.os.Build;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.location.LocationRequest;
import android.os.IBinder;
import android.os.SystemClock;

import org.json.JSONObject;

import java.io.File;
import java.util.Locale;

/** Records a ride or walk with the screen off: a point a second (every few seconds in battery saver mode), written straight to a file. */
public class RideService extends Service {
    interface Tick { void tick(JSONObject p); }
    static volatile Tick listener;
    static volatile boolean running;
    static volatile String rideId;
    static volatile boolean lite;
    static volatile double metres;
    static volatile long startedAt;
    static volatile JSONObject guide;        // the next turn while guiding, from the page; null when just recording

    private LocationManager lm;
    private File file;
    private Location last;
    private int n;
    private final LocationListener got = this::got;

    @Override public IBinder onBind(Intent i) { return null; }

    @Override public int onStartCommand(Intent i, int flags, int id) {
        String act = i == null ? null : i.getAction();
        if ("stop".equals(act)) { finish("notification"); return START_NOT_STICKY; }
        if ("lite".equals(act)) { lite = i.getBooleanExtra("on", false); listen(); notifyNow(); return START_STICKY; }
        if (running) return START_STICKY;
        running = true; metres = 0; n = 0; last = null; startedAt = System.currentTimeMillis();
        rideId = new java.text.SimpleDateFormat("yyyyMMdd-HHmmss", Locale.UK).format(new java.util.Date());
        file = new File(Store.dir(this, "rides"), rideId + ".jsonl");
        try {
            JSONObject meta = new JSONObject(i != null && i.getStringExtra("meta") != null ? i.getStringExtra("meta") : "{}");
            meta.put("type", "start"); meta.put("id", rideId); meta.put("t", startedAt); meta.put("lite", lite);
            Store.append(file, meta.toString());
        } catch (Exception e) { Store.log(this, "ride", "bad meta", Store.err(e)); }
        NotificationManager nm = getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel("ride", "Recording", NotificationManager.IMPORTANCE_LOW));
        startForeground(1, note(), ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
        listen();
        Store.log(this, "ride", "started", Store.obj("id", rideId, "lite", lite));
        return START_STICKY;
    }

    private void listen() {
        if (lm == null) lm = getSystemService(LocationManager.class);
        try {
            lm.removeUpdates(got);
            LocationRequest r = new LocationRequest.Builder(lite ? 4000 : 1000).setQuality(LocationRequest.QUALITY_HIGH_ACCURACY)
                .setMinUpdateDistanceMeters(lite ? 6 : 0).build();
            String p = lm.hasProvider(LocationManager.FUSED_PROVIDER) ? LocationManager.FUSED_PROVIDER : LocationManager.GPS_PROVIDER;
            lm.requestLocationUpdates(p, r, getMainExecutor(), got);
        } catch (SecurityException e) { Store.log(this, "ride", "no location permission", Store.err(e)); }
    }

    private void got(Location l) {
        try {
            JSONObject p = new JSONObject();
            p.put("t", l.getTime()); p.put("la", round(l.getLatitude(), 6)); p.put("lo", round(l.getLongitude(), 6)); p.put("acc", round(l.getAccuracy(), 1));
            if (l.hasAltitude()) p.put("alt", round(l.getAltitude(), 1));
            if (l.hasSpeed()) p.put("spd", round(l.getSpeed(), 2));
            if (l.hasBearing()) p.put("brg", round(l.getBearing(), 0));
            p.put("el", SystemClock.elapsedRealtime());
            Store.append(file, p.toString());
            if (last != null && l.getAccuracy() < 25) metres += last.distanceTo(l);
            if (l.getAccuracy() < 25) last = l;
            if (++n % 15 == 0) notifyNow();
            Tick t = listener;
            if (t != null) { p.put("metres", Math.round(metres)); p.put("secs", (System.currentTimeMillis() - startedAt) / 1000); t.tick(p); }
        } catch (Exception e) { Store.log(this, "ride", "point failed", Store.err(e)); }
    }

    private static double round(double v, int k) { double f = Math.pow(10, k); return Math.round(v * f) / f; }

    /** The page tells us the next turn; it goes in the notification, which shows on the lock screen and as a live update. */
    static void guide(String json) {
        try { guide = json == null ? null : new JSONObject(json); } catch (Exception e) { guide = null; }
        RideService s = self; if (s != null) s.notifyNow();
    }

    private Notification note() {
        JSONObject g = guide;
        if (g != null) try { return guideNote(g); } catch (Exception e) { Store.log(this, "ride", "turn notification failed", Store.err(e)); }
        Intent open = new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent po = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop = PendingIntent.getService(this, 1, new Intent(this, RideService.class).setAction("stop"), PendingIntent.FLAG_IMMUTABLE);
        long mins = (System.currentTimeMillis() - startedAt) / 60000;
        String text = String.format(Locale.UK, "%.1f km · %d min%s", metres / 1000, mins, lite ? " · Battery saver" : "");
        return new Notification.Builder(this, "ride").setSmallIcon(R.drawable.icon_fg).setContentTitle("maps is recording").setContentText(text)
            .setOngoing(true).setContentIntent(po).setColor(0xff6a43ff)
            .addAction(new Notification.Action.Builder(null, "Stop", stop).build()).build();
    }

    private Notification guideNote(JSONObject g) {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm.getNotificationChannel("guide") == null) {
            NotificationChannel ch = new NotificationChannel("guide", "Turn by turn", NotificationManager.IMPORTANCE_DEFAULT);
            ch.setSound(null, null); ch.enableVibration(false); ch.setShowBadge(false); ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            ch.setDescription("The next turn while guiding, on the lock screen too. Spoken turns and buzzes come from the app, not this.");
            nm.createNotificationChannel(ch);
        }
        Intent open = new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent po = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop = PendingIntent.getService(this, 1, new Intent(this, RideService.class).setAction("stop"), PendingIntent.FLAG_IMMUTABLE);
        int bend = g.optInt("a"); String dist = g.optString("dist");
        boolean arrive = g.optBoolean("arrive");
        Notification.Builder b = new Notification.Builder(this, "guide")
            .setSmallIcon(Icon.createWithBitmap(arrow(bend, arrive, 0xffffffff, 96)))
            .setLargeIcon(Icon.createWithBitmap(arrow(bend, arrive, 0xff6a43ff, 192)))
            .setContentTitle(dist).setContentText(g.optString("text")).setSubText(g.optString("sub"))
            .setOngoing(true).setOnlyAlertOnce(true).setContentIntent(po).setColor(0xff6a43ff)
            .setCategory(Notification.CATEGORY_NAVIGATION).setVisibility(Notification.VISIBILITY_PUBLIC)
            .addAction(new Notification.Action.Builder(null, "End", stop).build());
        if (Build.VERSION.SDK_INT >= 36) {
            // Android 16 and later: a live update, with the distance in the status bar chip
            android.os.Bundle x = new android.os.Bundle(); x.putBoolean("android.requestPromotedOngoing", true); b.addExtras(x);
            b.setShortCriticalText(dist);
            b.setStyle(new Notification.ProgressStyle().setStyledByProgress(true)
                .setProgressSegments(java.util.List.of(new Notification.ProgressStyle.Segment(1000).setColor(0xff6a43ff)))
                .setProgress((int) Math.round(1000 * Math.max(0, Math.min(1, g.optDouble("frac", 0))))));
        }
        return b.build();
    }

    /** The turn arrow, as the page draws it (web/turns.js: change both together): one line, up and round by `bend` degrees, right
     *  is positive; a pin's ring for a stop or the end. */
    private static Bitmap arrow(int bend, boolean arrive, int colour, int size) {
        Bitmap bm = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
        Canvas c = new Canvas(bm); Paint p = new Paint(Paint.ANTI_ALIAS_FLAG); p.setColor(colour);
        c.scale(size / 48f, size / 48f);
        if (arrive) { p.setStyle(Paint.Style.STROKE); p.setStrokeWidth(6); c.drawCircle(24, 24, 13, p); p.setStyle(Paint.Style.FILL); c.drawCircle(24, 24, 5, p); return bm; }
        double a = Math.toRadians(Math.abs(bend)), k = bend < 0 ? -1 : 1, dx = 0, dy = -1, ex = 0, ey = -28;
        Path line = new Path(); line.moveTo(0, 0);
        if (bend != 0) {
            double r = Math.max(8, Math.min(24, 11 / Math.tan(a / 2))), y = a > 3 ? -18 : -12, out = a > 3 ? 7 : 5;
            for (int i = 0; i <= 14; i++) { double t = a * i / 14; ex = k * r * (1 - Math.cos(t)); ey = y - r * Math.sin(t); line.lineTo((float) ex, (float) ey); }
            dx = k * Math.sin(a); dy = -Math.cos(a); ex += dx * out; ey += dy * out;
        }
        line.lineTo((float) ex, (float) ey);
        Path head = new Path(); head.moveTo((float) (ex - dy * 9), (float) (ey + dx * 9)); head.lineTo((float) (ex + dx * 11), (float) (ey + dy * 11)); head.lineTo((float) (ex + dy * 9), (float) (ey - dx * 9)); head.close();
        android.graphics.RectF b = new android.graphics.RectF(), h = new android.graphics.RectF(); line.computeBounds(b, true); head.computeBounds(h, true); b.union(h);
        float z = Math.min(1.25f, 41 / Math.max(b.width(), b.height()));
        c.translate(24, 24); c.scale(z, z); c.translate(-b.centerX(), -b.centerY());
        p.setStrokeCap(Paint.Cap.ROUND); p.setStrokeJoin(Paint.Join.ROUND);
        p.setStyle(Paint.Style.STROKE); p.setStrokeWidth(7); c.drawPath(line, p);
        p.setStyle(Paint.Style.FILL_AND_STROKE); p.setStrokeWidth(3 / z); c.drawPath(head, p);
        return bm;
    }

    private void notifyNow() { if (running) getSystemService(NotificationManager.class).notify(1, note()); }

    /** Stop recording and close the file (it stays on the phone, in files/rides). Returns the ride's id. */
    String finish(String why) {
        if (!running) return null;
        running = false; guide = null;
        if (lm != null) lm.removeUpdates(got);
        String id = rideId;
        try {
            Store.append(file, Store.obj("type", "end", "t", System.currentTimeMillis(), "why", why, "metres", Math.round(metres)).toString());
        } catch (Exception e) { Store.log(this, "ride", "save failed", Store.err(e)); }
        Store.log(this, "ride", "stopped", Store.obj("id", id, "why", why, "metres", Math.round(metres), "points", n));
        stopForeground(STOP_FOREGROUND_REMOVE); stopSelf();
        Tick t = listener;
        if (t != null) t.tick(Store.obj("type", "end", "id", id, "why", why));
        Server.flush(this);
        return id;
    }

    static RideService self;
    @Override public void onCreate() { super.onCreate(); self = this; }
    @Override public void onDestroy() { if (running) finish("closed"); self = null; super.onDestroy(); }
}
