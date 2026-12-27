package maps.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.PictureInPictureParams;
import android.content.Context;
import android.content.res.Configuration;
import android.util.Rational;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.location.LocationRequest;
import android.net.Uri;
import android.os.Bundle;
import android.os.PowerManager;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.provider.Settings;
import android.speech.tts.TextToSpeech;
import android.view.View;
import android.window.OnBackInvokedDispatcher;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebResourceResponse;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.util.Locale;

/** The map and panels are a web page that comes with the app (web/ in the repo, served by Web); this is the phone around it:
 *  location, the compass, voice, buzzes, recording rides with the screen off, the map data and updates. */
public class MainActivity extends Activity implements SensorEventListener {
    private Page web;
    private LocationManager lm;
    private TextToSpeech tts;
    private boolean ttsReady, watching;
    private SensorManager sm;
    private float heading = -1;
    private long lastHeading;
    private final LocationListener here = this::here;
    private String insets = "{}";
    private volatile String opened;          // a place handed over by another app, waiting for the page to take it
    private boolean guiding, floating = true;

    /**
     * The page. Out of sight, Android's web view stops a page's timers after a minute, and newer ones can hold up its requests
     * too, which a new route may need. So during a ride it isn't told it's out of sight. The page knows from "away", and leaves
     * the map alone meanwhile.
     */
    private static final class Page extends WebView {
        Page(Context c) { super(c); }
        @Override protected void onWindowVisibilityChanged(int v) { super.onWindowVisibilityChanged(RideService.running ? View.VISIBLE : v); }
        /** The ride's over: back to how things are. */
        void settle() { super.onWindowVisibilityChanged(getWindowVisibility()); }
    }

    @SuppressLint("SetJavaScriptEnabled")
    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::back);
        Thread.setDefaultUncaughtExceptionHandler((t, e) -> {
            java.io.StringWriter w = new java.io.StringWriter(); e.printStackTrace(new java.io.PrintWriter(w));
            Store.send(this, "crash", "crash-" + System.currentTimeMillis(), w.toString()); Store.log(this, "app", "crash", Store.obj("trace", w.toString()));
            System.exit(1);
        });
        getWindow().setDecorFitsSystemWindows(false);
        getWindow().setNavigationBarContrastEnforced(false);
        web = new Page(this);
        web.setBackgroundColor(Color.parseColor("#0f0c1d"));
        setContentView(web);
        web.setOnApplyWindowInsetsListener((v, in) -> {
            android.graphics.Insets s = in.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            android.graphics.Insets k = in.getInsets(WindowInsets.Type.ime());
            float d = getResources().getDisplayMetrics().density;
            insets = String.format(Locale.UK, "{\"top\":%d,\"bottom\":%d,\"left\":%d,\"right\":%d,\"keyboard\":%d}",
                Math.round(s.top / d), Math.round(s.bottom / d), Math.round(s.left / d), Math.round(s.right / d), Math.round(k.bottom / d));
            push("insets", insets);
            return in;
        });
        WebSettings w = web.getSettings();
        w.setJavaScriptEnabled(true); w.setDomStorageEnabled(true); w.setMediaPlaybackRequiresUserGesture(false); w.setAllowFileAccess(false); w.setAllowContentAccess(false);
        w.setSupportZoom(false); w.setTextZoom(100); w.setCacheMode(WebSettings.LOAD_DEFAULT);
        w.setUserAgentString(w.getUserAgentString() + " maps-app/" + BuildConfig.VERSION_NAME);
        WebView.setWebContentsDebuggingEnabled(true);     // chrome://inspect on a computer, with the phone plugged in
        web.addJavascriptInterface(new Bridge(), "Native");
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onConsoleMessage(ConsoleMessage m) {
                if (m.messageLevel() == ConsoleMessage.MessageLevel.ERROR || m.messageLevel() == ConsoleMessage.MessageLevel.WARNING)
                    Store.log(MainActivity.this, "page", m.messageLevel().name().toLowerCase(Locale.UK), Store.obj("msg", m.message(), "src", m.sourceId() + ":" + m.lineNumber()));
                return true;
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                Store.log(MainActivity.this, "page", "load error", Store.obj("url", r.getUrl().toString(), "error", String.valueOf(e.getDescription()), "main", r.isForMainFrame()));
            }
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                if (u.toString().startsWith(Web.ORIGIN)) return false;
                startActivity(new Intent(Intent.ACTION_VIEW, u)); return true;
            }
            @Override public void onPageFinished(WebView v, String url) { push("insets", insets); }
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
                try { return Web.serve(MainActivity.this, r); }
                catch (Exception e) { Store.log(MainActivity.this, "web", "serve failed", Store.err(e)); return null; }
            }
        });
        lm = getSystemService(LocationManager.class);
        sm = getSystemService(SensorManager.class);
        tts = new TextToSpeech(this, s -> { ttsReady = s == TextToSpeech.SUCCESS; if (ttsReady) tts.setLanguage(voice()); });
        Store.log(this, "app", "open", Store.obj("version", BuildConfig.VERSION_NAME));
        Store.tidy(this);
        recover();
        Data.settle(this);
        Data.apply(this, Data.city(this));     // newer map data fetched last time goes into use now, before the page opens
        Data.checkSoon(this);
        Data.resume(this);
        shortcuts();
        take(getIntent());
        Updater.schedule(this);
        Server.flush(this);
        load();
    }

    @Override protected void onNewIntent(Intent i) { super.onNewIntent(i); setIntent(i); if (take(i)) push("open", "{}"); }
    private boolean take(Intent i) {
        if (i == null || !Intent.ACTION_VIEW.equals(i.getAction()) || i.getData() == null) return false;
        JSONObject code = Link.from(i.getData());
        if (code != null) { Store.log(this, "app", "scanned a code"); opened = code.toString(); return true; }
        if ("https".equals(i.getData().getScheme())) return false;
        if ("maps-app".equals(i.getData().getScheme())) {     // a shortcut on the app icon: home, work or a round trip
            String go = i.getData().getLastPathSegment();
            Store.log(this, "app", "shortcut", Store.obj("go", go));
            opened = "{\"go\":" + JSONObject.quote(go == null ? "" : go) + "}"; return true;
        }
        JSONObject o = Places.from(i.getData());
        Store.log(this, "app", "opened with a place", Store.obj("ok", o != null, "scheme", i.getData().getScheme()));
        if (o == null) return false;
        opened = o.toString(); return true;
    }

    /** While guiding: shown over the lock screen, and a floating window when you leave the app (if that's on). */
    private void guiding() {
        setShowWhenLocked(guiding);
        try {
            setPictureInPictureParams(new PictureInPictureParams.Builder().setAspectRatio(new Rational(2, 3))
                .setAutoEnterEnabled(guiding && floating).setSeamlessResizeEnabled(true).build());
        } catch (Exception e) { Store.log(this, "app", "floating window", Store.err(e)); }
    }
    @Override public void onPictureInPictureModeChanged(boolean on, Configuration c) {
        super.onPictureInPictureModeChanged(on, c);
        push("pip", "{\"on\":" + on + "}");
    }

    private void load() { web.loadUrl(Web.ORIGIN + "/"); }

    /** Spoken turns in the region's language (voice in region.json, such as en-GB or es-ES). */
    private Locale voice() {
        try { String v = new JSONObject(Web.region(this)).optString("voice", "en-GB"); return Locale.forLanguageTag(v); } catch (Exception e) { return Locale.UK; }
    }

    /** Hold the app icon: home, work, or a round trip from where you are (the page handles maps-app://go/...). */
    private void shortcuts() {
        try {
            android.content.pm.ShortcutManager sm = getSystemService(android.content.pm.ShortcutManager.class);
            java.util.List<android.content.pm.ShortcutInfo> l = new java.util.ArrayList<>();
            String[][] all = { { "home", "Home", "Take me home" }, { "work", "Work", "Go to work" }, { "loop", "Round trip", "Round trip, 45 min" } };
            int[] icons = { R.drawable.sc_home, R.drawable.sc_work, R.drawable.sc_loop };
            for (int i = 0; i < all.length; i++)
                l.add(new android.content.pm.ShortcutInfo.Builder(this, all[i][0]).setShortLabel(all[i][1]).setLongLabel(all[i][2])
                    .setIcon(android.graphics.drawable.Icon.createWithResource(this, icons[i]))
                    .setIntent(new Intent(Intent.ACTION_VIEW, Uri.parse("maps-app://go/" + all[i][0]), this, MainActivity.class)).build());
            sm.setDynamicShortcuts(l);
        } catch (Exception e) { Store.log(this, "app", "shortcuts", Store.err(e)); }
    }

    /** A ride left unfinished (the phone or the app was shut down while recording) is closed, so it shows with the rest. */
    private void recover() {
        File[] fs = Store.dir(this, "rides").listFiles();
        if (fs == null) return;
        for (File f : fs) {
            String id = f.getName().replace(".jsonl", "");
            if (RideService.running && id.equals(RideService.rideId)) continue;
            JSONArray a = Store.lines(f);
            try {
                if (a.length() > 0 && !"end".equals(a.getJSONObject(a.length() - 1).optString("type"))) {
                    Store.append(f, Store.obj("type", "end", "t", System.currentTimeMillis(), "why", "recovered").toString());
                    Store.log(this, "ride", "recovered", Store.obj("id", id));
                }
            } catch (Exception ignored) { }
        }
    }

    @Override protected void onStart() { super.onStart(); Updater.foreground = true; push("away", "{\"on\":false}"); }
    @Override protected void onStop() {
        super.onStop(); Updater.foreground = false; push("away", "{\"on\":true}");
        // a new version that's been fetched goes on now you've left the app (not during a ride; the updater checks).
        // Not when the screen just went off with the app open: you'd wake the phone to find it gone. The background check does it later.
        if (!isChangingConfigurations() && getSystemService(PowerManager.class).isInteractive()) Updater.run(this, "closed");
    }
    @Override protected void onResume() {
        super.onResume(); Updater.run(this, "open"); web.onResume(); watch(true);
        getSystemService(android.app.NotificationManager.class).cancel(3); Fetch.clear(this);     // "maps is updated" or "a new version is ready": you're here now
        // battery saver on or off: the page goes into lite mode with it
        if (saverRx == null) { saverRx = new android.content.BroadcastReceiver() { @Override public void onReceive(android.content.Context c, Intent i) { pushSaver(); } };
            registerReceiver(saverRx, new android.content.IntentFilter(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED), RECEIVER_NOT_EXPORTED); }
        pushSaver();
        Sensor r = sm.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR);
        if (r != null) sm.registerListener(this, r, SensorManager.SENSOR_DELAY_UI);
        push("resume", "{}");
    }
    @Override protected void onPause() {
        push("pause", "{}");
        watch(false); sm.unregisterListener(this);
        // while recording, the page keeps running on the ride service's positions, so turns are still spoken with the screen off
        if (RideService.running) { RideService.listener = MainActivity.this::ride; Store.log(this, "app", "background, still guiding"); }
        else web.onPause();
        super.onPause();
    }
    private android.content.BroadcastReceiver saverRx;
    private void pushSaver() { push("saver", "{\"on\":" + getSystemService(PowerManager.class).isPowerSaveMode() + "}"); }
    @Override protected void onDestroy() { if (saverRx != null) { try { unregisterReceiver(saverRx); } catch (Exception ignored) { } saverRx = null; } RideService.listener = null; if (guiding) RideService.guide(null);     // nothing to keep the turn up to date now
        if (tts != null) tts.shutdown(); super.onDestroy(); }
    /** Back goes to the page first (close a panel, drop a plan); only when there's nothing left does the app go to the background. Android 16 and later only tell apps about back this way. */
    private void back() { web.evaluateJavascript("window.app&&app.back&&app.back()", v -> { Store.log(this, "back", String.valueOf(v)); if (!"true".equals(v)) moveTaskToBack(true); }); }

    private boolean can() { return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED; }

    /** Where you are, while the app is on screen (the ride service does it with the screen off). */
    private void watch(boolean on) {
        if (!on) { if (watching) lm.removeUpdates(here); watching = false; return; }
        if (!can() || watching) return;
        try {
            String p = lm.hasProvider(LocationManager.FUSED_PROVIDER) ? LocationManager.FUSED_PROVIDER : LocationManager.GPS_PROVIDER;
            Location l = lm.getLastKnownLocation(p);
            if (l != null) here(l);
            lm.requestLocationUpdates(p, new LocationRequest.Builder(RideService.lite ? 3000 : 1000).setQuality(LocationRequest.QUALITY_HIGH_ACCURACY).build(), getMainExecutor(), here);
            watching = true;
        } catch (SecurityException e) { Store.log(this, "loc", "denied", Store.err(e)); }
    }
    private void here(Location l) {
        JSONObject o = Store.obj("la", l.getLatitude(), "lo", l.getLongitude(), "acc", l.getAccuracy(), "t", l.getTime());
        try { if (l.hasSpeed()) o.put("spd", l.getSpeed()); if (l.hasBearing()) o.put("brg", l.getBearing()); if (l.hasAltitude()) o.put("alt", l.getAltitude()); } catch (Exception ignored) { }
        push("loc", o.toString());
    }

    @Override public void onSensorChanged(SensorEvent e) {
        float[] r = new float[9], o = new float[3];
        SensorManager.getRotationMatrixFromVector(r, e.values); SensorManager.getOrientation(r, o);
        float h = (float) ((Math.toDegrees(o[0]) + 360) % 360);
        long now = System.currentTimeMillis();
        if (now - lastHeading > 200 && (heading < 0 || Math.abs(((h - heading + 540) % 360) - 180) > 2)) { heading = h; lastHeading = now; push("heading", String.valueOf(Math.round(h))); }
    }
    @Override public void onAccuracyChanged(Sensor s, int a) { }

    /** The phone's colours changed (a new wallpaper or style): the page picks them up without starting again, so a trip carries on. */
    @Override public void onConfigurationChanged(android.content.res.Configuration c) { super.onConfigurationChanged(c); push("colors", "{}"); }

    private void push(String what, String json) {
        if (web == null) return;
        runOnUiThread(() -> web.evaluateJavascript("window.fromPhone&&fromPhone('" + what + "'," + json + ")", null));
    }

    /** From the ride service: where you are, and when the ride ends (from the notification, say, with the app out of sight). */
    private void ride(JSONObject p) {
        push("ride", p.toString());
        if ("end".equals(p.optString("type"))) runOnUiThread(() -> { if (web != null) web.settle(); });
    }

    @Override public void onRequestPermissionsResult(int code, String[] p, int[] g) {
        Store.log(this, "app", "permissions", Store.obj("location", can()));
        watch(true); push("perms", perms());
    }
    private String perms() {
        PowerManager pm = getSystemService(PowerManager.class);
        return Store.obj("location", can(), "notify", checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED,
            "battery", pm.isIgnoringBatteryOptimizations(getPackageName())).toString();
    }

    /** What the page can ask the phone to do. */
    final class Bridge {
        @JavascriptInterface public String info() {
            return Store.obj("version", BuildConfig.VERSION_NAME, "recording", RideService.running, "ride", RideService.rideId, "lite", RideService.lite,
                "metres", Math.round(RideService.metres), "started", RideService.startedAt).toString();
        }
        @JavascriptInterface public String perms() { return MainActivity.this.perms(); }
        @JavascriptInterface public void ask() {
            runOnUiThread(() -> requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.POST_NOTIFICATIONS}, 1));
        }
        @SuppressLint("BatteryLife")
        @JavascriptInterface public void battery() {
            runOnUiThread(() -> startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName()))));
        }
        @JavascriptInterface public void start(String meta) {
            if (!can()) { ask(); return; }
            RideService.listener = MainActivity.this::ride;
            Intent i = new Intent(MainActivity.this, RideService.class).putExtra("meta", meta);
            startForegroundService(i);
        }
        @JavascriptInterface public String stop(String why) {
            RideService s = RideService.self;
            return s == null ? "" : String.valueOf(s.finish(why));
        }
        @JavascriptInterface public void listen() { RideService.listener = MainActivity.this::ride; }
        @JavascriptInterface public void lite(boolean on) {
            RideService.lite = on;
            if (RideService.running) startService(new Intent(MainActivity.this, RideService.class).setAction("lite").putExtra("on", on));
            runOnUiThread(() -> { watch(false); watch(true); });
        }
        @JavascriptInterface public String ride(String id) {
            File f = new File(Store.dir(MainActivity.this, "rides"), id.replaceAll("[^0-9-]", "") + ".jsonl");
            return Store.lines(f).toString();
        }
        @JavascriptInterface public String rides() {
            JSONArray a = new JSONArray(); File[] fs = Store.dir(MainActivity.this, "rides").listFiles();
            if (fs != null) for (File f : fs) a.put(f.getName().replace(".jsonl", ""));
            return a.toString();
        }
        @JavascriptInterface public void say(String text) { if (ttsReady) tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, "say"); }
        @JavascriptInterface public void buzz(String pattern) {
            try {
                String[] s = pattern.split(","); long[] t = new long[s.length + 1];
                for (int i = 0; i < s.length; i++) t[i + 1] = Long.parseLong(s[i].trim());
                getSystemService(Vibrator.class).vibrate(VibrationEffect.createWaveform(t, -1));
            } catch (Exception ignored) { }
        }
        @JavascriptInterface public void awake(boolean on) {
            runOnUiThread(() -> { if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON); else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON); });
        }
        @JavascriptInterface public void dim(boolean on) {
            runOnUiThread(() -> { WindowManager.LayoutParams p = getWindow().getAttributes(); p.screenBrightness = on ? 0.08f : WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE; getWindow().setAttributes(p); });
        }
        /** The screen's brightness while this app shows: 0 (as dim as the phone goes) to 1, or below 0 for the phone's own setting. */
        @JavascriptInterface public void bright(float level) {
            runOnUiThread(() -> { WindowManager.LayoutParams p = getWindow().getAttributes(); p.screenBrightness = level < 0 ? WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE : Math.min(1f, level); getWindow().setAttributes(p); });
        }
        @JavascriptInterface public boolean saver() { return getSystemService(PowerManager.class).isPowerSaveMode(); }
        /** The phone's Material You colours: the main one, a second accent and the greys, from light (0) to dark (1000). */
        @JavascriptInterface public String colors() {
            JSONObject o = new JSONObject(); String[][] sets = {{"a1", "accent1"}, {"a3", "accent3"}, {"n1", "neutral1"}, {"n2", "neutral2"}};
            try {
                for (String[] s : sets) {
                    JSONObject t = new JSONObject();
                    for (int k : new int[]{0, 10, 50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000}) {
                        int id = getResources().getIdentifier("system_" + s[1] + "_" + k, "color", "android");
                        t.put(String.valueOf(k), String.format(Locale.ROOT, "#%06x", getColor(id) & 0xffffff));
                    }
                    o.put(s[0], t);
                }
            } catch (Exception e) { Store.log(MainActivity.this, "app", "no system colours", Store.err(e)); return "null"; }
            return o.toString();
        }
        @JavascriptInterface public void bars(boolean light) {
            runOnUiThread(() -> getWindow().getInsetsController().setSystemBarsAppearance(light ? android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS : 0,
                android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS));
        }
        @JavascriptInterface public void log(String what, String detail) {
            JSONObject d = null; try { d = new JSONObject(detail); } catch (Exception e) { d = Store.obj("detail", detail); }
            Store.log(MainActivity.this, "page", what, d);
        }
        @JavascriptInterface public void send(String kind, String name, String json) {
            Object data; try { data = json.trim().startsWith("[") ? new JSONArray(json) : new JSONObject(json); } catch (Exception e) { data = json; }
            Store.send(MainActivity.this, kind, name, data);
        }
        @JavascriptInterface public String data() { return Data.status(MainActivity.this); }
        @JavascriptInterface public void dataGet() { cityGet(Data.city(MainActivity.this)); }
        @JavascriptInterface public String cities() { return Data.forPage(MainActivity.this); }
        @JavascriptInterface public void citiesCheck() { Data.refreshSoon(MainActivity.this); }
        @JavascriptInterface public boolean cityDelete(String slug) { return Data.remove(MainActivity.this, slug); }
        /** Download a city's map, to have ready: it doesn't change the one in use. */
        @JavascriptInterface public void cityGet(String slug) {
            Data.get(MainActivity.this, slug, true);
            if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)     // how far it's got shows there
                runOnUiThread(() -> requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 3));
        }
        @JavascriptInterface public void dataStop() { Data.halt(MainActivity.this); }
        @JavascriptInterface public void dataCheck() { Data.check(MainActivity.this); }
        @JavascriptInterface public void dataApply() { if (Data.apply(MainActivity.this, Data.city(MainActivity.this))) runOnUiThread(MainActivity.this::load); }
        /** Change city (by its slug), and whether the page picks it by where you are; the page opens again on the new one. */
        @JavascriptInterface public void city(String slug, boolean auto) {
            boolean same = slug.equals(Data.city(MainActivity.this));
            Data.pick(MainActivity.this, slug, auto);
            if (!same) runOnUiThread(() -> { if (ttsReady) tts.setLanguage(voice()); load(); });
        }
        @JavascriptInterface public void shareLog() { Store.shareLog(MainActivity.this); }
        @JavascriptInterface public void shareRide(String id) { Gpx.share(MainActivity.this, id.replaceAll("[^0-9-]", "")); }
        @JavascriptInterface public void reload() { runOnUiThread(MainActivity.this::load); }
        @JavascriptInterface public String updates() { return Updater.status(MainActivity.this); }
        @JavascriptInterface public void update(boolean now) { Updater.run(MainActivity.this, now ? "now" : "check"); }
        @JavascriptInterface public void allowUpdates() {
            runOnUiThread(() -> startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName()))));
        }
        @JavascriptInterface public String take() { String o = opened; opened = null; return o == null ? "" : o; }
        @JavascriptInterface public void guiding(boolean on, boolean floatMap) {
            guiding = on; floating = floatMap;
            runOnUiThread(MainActivity.this::guiding);
            if (!on) RideService.guide(null);
            Store.log(MainActivity.this, "app", "guiding", Store.obj("on", on, "floating", floatMap));
        }
        @JavascriptInterface public void guide(String json) { RideService.guide(json); }
        /** The desktop site this build goes with ("" for none), and sending it an encrypted snapshot. */
        @JavascriptInterface public String web() { return BuildConfig.WEB; }
        @JavascriptInterface public void relay(String id, String b64) { Link.send(MainActivity.this, id, b64, r -> push("relay", r.toString())); }
        /** A server of your own, if you've connected one (Server). Answers come back to the page as "answer", with the number it gave. */
        @JavascriptInterface public String server() { return Server.status(MainActivity.this); }
        @JavascriptInterface public void serverJoin(int id, String host, String code) { Server.join(MainActivity.this, id, host, code, r -> push("answer", r.toString())); }
        @JavascriptInterface public void serverLeave(int id) { Server.leave(MainActivity.this, id, r -> push("answer", r.toString())); }
        @JavascriptInterface public void serverCall(int id, String method, String path, String body, String rev, int ms) { Server.call(MainActivity.this, id, method, path, body, rev, ms, r -> push("answer", r.toString())); }
        @JavascriptInterface public void serverGet(int id, String name) { Server.get(MainActivity.this, id, name, r -> push("answer", r.toString())); }
        @JavascriptInterface public void serverFlush() { Server.flush(MainActivity.this); }
        @JavascriptInterface public void serverLogs(boolean on) { Server.logs(MainActivity.this, on); }
        @JavascriptInterface public void open(String url) { runOnUiThread(() -> startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)))); }
    }
}
