package io.github.jens0606.readaloud;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import io.github.jens0606.readaloud.prep.PrepCore;

/**
 * Keeps audio preparation running when ReadAloud is not on screen (or the
 * screen is off). It shows a notification with the progress, keeps the
 * processor awake only while it is actually working, and stops by itself
 * when there is nothing left to do.
 */
public class PrepService extends Service implements PrepCore.Listener {

    private static final String CHANNEL = "prep";
    private static final int NOTE_ID = 41;
    private static final String ACTION_PAUSE = "io.github.jens0606.readaloud.PAUSE_ALL";
    private static final long IDLE_STOP_MS = 60_000;
    /** How long one wake-lock renewal lasts; every status while working renews it. */
    private static final long LOCK_MS = 15 * 60 * 1000L;
    private static final int NOTE_WAITING_ID = 2;

    private static volatile boolean running;

    /** Starts the service if it is not running. Safe to call often; fails quietly in the background. */
    static void ensureStarted(Context c) {
        if (running) return;
        try {
            Intent i = new Intent(c, PrepService.class);
            if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i);
            else c.startService(i);
        } catch (RuntimeException e) {
            // Android does not allow starting it right now (app in the background):
            // preparation simply continues the next time ReadAloud is opened.
        }
    }

    private Prep prep;
    private final Handler main = new Handler(Looper.getMainLooper());
    private PowerManager.WakeLock wakeLock;
    private PrepCore.Status shown;
    private long lastNoteAt;
    private String lastNoteKey = "";
    private BroadcastReceiver powerReceiver;
    private PowerManager.OnThermalStatusChangedListener thermalListener;
    private final Runnable stopIfIdle = this::stopIfIdle;

    @Override
    public void onCreate() {
        super.onCreate();
        running = true;
        prep = Prep.get(this);
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Preparing audio", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("Shows progress while ReadAloud prepares a document's audio");
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        }
        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ReadAloud:prepare");
        wakeLock.setReferenceCounted(false);

        // Re-check straight away when the charger or the temperature changes.
        powerReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                prep.refreshBattery();
                prep.core.poke();
            }
        };
        IntentFilter f = new IntentFilter();
        f.addAction(Intent.ACTION_POWER_CONNECTED);
        f.addAction(Intent.ACTION_POWER_DISCONNECTED);
        f.addAction(Intent.ACTION_BATTERY_LOW);
        f.addAction(Intent.ACTION_BATTERY_OKAY);
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(powerReceiver, f, Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(powerReceiver, f);
        if (Build.VERSION.SDK_INT >= 29) {
            thermalListener = status -> prep.core.poke();
            try {
                pm.addThermalStatusListener(thermalListener);
            } catch (RuntimeException ignored) {}
        }
        prep.addListener(this);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).cancel(NOTE_WAITING_ID);
        Notification n = build(pick());
        try {
            if (Build.VERSION.SDK_INT >= 34) startForeground(NOTE_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
            else startForeground(NOTE_ID, n);
        } catch (RuntimeException e) {
            // Not allowed to run in the foreground right now: stop cleanly.
            stopSelf();
            return START_NOT_STICKY;
        }
        if (intent != null && ACTION_PAUSE.equals(intent.getAction())) {
            for (PrepCore.Status s : prep.core.statuses()) {
                if (!"done".equals(s.state) && !"paused".equals(s.state)) prep.core.pause(s.doc);
            }
        }
        onActivity(prep.working, prep.waiting);
        // If Android stops the app for memory, it starts this service again
        // and preparation continues from what is stored on disk.
        return START_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onDestroy() {
        running = false;
        prep.removeListener(this);
        main.removeCallbacksAndMessages(null);
        try {
            unregisterReceiver(powerReceiver);
        } catch (RuntimeException ignored) {}
        if (Build.VERSION.SDK_INT >= 29 && thermalListener != null) {
            try {
                ((PowerManager) getSystemService(POWER_SERVICE)).removeThermalStatusListener(thermalListener);
            } catch (RuntimeException ignored) {}
        }
        if (wakeLock.isHeld()) wakeLock.release();
        super.onDestroy();
    }

    // ----- engine events (called on the worker thread) -----

    @Override
    public void onStatus(PrepCore.Status s) {
        main.post(() -> {
            // Working: keep the processor awake a while longer (the lock is renewed with every sentence,
            // so it never runs out during a long night of preparing).
            if (prep.working) wakeLock.acquire(LOCK_MS);
            PrepCore.Status p = pick();
            String key = p == null ? "" : p.doc + p.state + p.done;
            long now = System.currentTimeMillis();
            boolean stateChanged = shown == null || p == null || !p.state.equals(shown.state) || !p.doc.equals(shown.doc);
            if (key.equals(lastNoteKey) || (!stateChanged && now - lastNoteAt < 3_000)) return;
            lastNoteKey = key;
            lastNoteAt = now;
            shown = p;
            ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).notify(NOTE_ID, build(p));
        });
    }

    @Override
    public void onClip(String doc, String voice, int index) {}

    @Override
    public void onActivity(boolean working, boolean waiting) {
        main.post(() -> {
            // Keep the processor awake only while a sentence is being made.
            if (working) wakeLock.acquire(LOCK_MS);
            else if (!working && wakeLock.isHeld()) wakeLock.release();
            main.removeCallbacks(stopIfIdle);
            if (!working && !waiting) main.postDelayed(stopIfIdle, IDLE_STOP_MS);
        });
    }

    private void stopIfIdle() {
        if (prep.working || prep.waiting) return;
        // Stopping with a book half done because the app must be opened: leave a note that stays.
        PrepCore.Status p = pick();
        if (p != null && ("tokens".equals(p.state) || "voice".equals(p.state))) {
            Notification n = build(p);
            n.flags &= ~Notification.FLAG_ONGOING_EVENT;
            ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).notify(NOTE_WAITING_ID, n);
        }
        if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    // ----- notification -----

    /** The job to show: the one being worked on, else the first unfinished one. */
    private PrepCore.Status pick() {
        PrepCore.Status first = null;
        for (PrepCore.Status s : prep.core.statuses()) {
            if ("running".equals(s.state)) return s;
            if (first == null && !"done".equals(s.state) && !"paused".equals(s.state)) first = s;
        }
        return first;
    }

    private Notification build(PrepCore.Status s) {
        Intent open = getPackageManager().getLaunchIntentForPackage(getPackageName());
        PendingIntent content = open == null ? null : PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        b.setSmallIcon(R.drawable.ic_stat_prep).setOngoing(true).setOnlyAlertOnce(true).setContentIntent(content);
        if (s == null) {
            b.setContentTitle("ReadAloud").setContentText("Preparing audio…");
            return b.build();
        }
        int pct = s.total > 0 ? (int) Math.floor(s.done * 100.0 / s.total) : 0;
        String title = s.title == null || s.title.isEmpty() ? "your document" : s.title;
        String text;
        switch (s.state) {
            case "running":
            case "queued":
                text = "Preparing audio: " + pct + "%" + (s.eta > 0 ? " · " + eta(s.eta) : "");
                break;
            case "hot":
                text = "Paused: the tablet is warm. Continues when it has cooled (" + pct + "%)";
                break;
            case "battery":
                text = "Paused: battery low. Plug in to continue (" + pct + "%)";
                break;
            case "charger":
                text = "Waiting for the charger (" + pct + "%)";
                break;
            case "tokens":
                text = "Open ReadAloud to continue preparing (" + pct + "%)";
                break;
            case "voice":
                text = "Open ReadAloud to download the voice";
                break;
            default:
                text = "Audio " + pct + "% prepared";
        }
        b.setContentTitle(title).setContentText(text).setProgress(100, pct, false);
        if ("running".equals(s.state) || "queued".equals(s.state)) {
            Intent pause = new Intent(this, PrepService.class).setAction(ACTION_PAUSE);
            PendingIntent pi = PendingIntent.getService(this, 1, pause, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            b.addAction(new Notification.Action.Builder(null, "Pause", pi).build());
        }
        return b.build();
    }

    private static String eta(long secs) {
        if (secs < 90) return "about a minute left";
        long m = Math.round(secs / 60.0);
        if (m < 60) return "about " + m + " min left";
        return "about " + (m / 60) + " h " + (m % 60) + " min left";
    }
}
