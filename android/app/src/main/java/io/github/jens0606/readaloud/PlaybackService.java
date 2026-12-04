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
import android.graphics.drawable.Icon;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioTrack;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.view.KeyEvent;

/**
 * The controls outside the app while a document is read aloud: the lock
 * screen, the notification and headphone buttons. Running it also keeps the
 * reading going when the screen is off or another app is in front.
 *
 * The reading itself happens in the app's screen layer; this service only
 * shows the state it is told about and passes button presses back.
 */
public class PlaybackService extends Service {

    /** play, pause, next, prev (a chapter on or back), forward, back (about 30 seconds) */
    public interface ActionListener {
        void onAction(String action);
    }

    private static final String CHANNEL = "listen";
    private static final int NOTE_ID = 42;
    private static final String PREFIX = "io.github.jens0606.readaloud.media.";
    private static final String ACTION_DISMISS = PREFIX + "dismiss";
    private static final String BACK_30 = "back";
    private static final String FORWARD_30 = "forward";
    /** A paused reading stays "in the foreground" this long, so that play on the lock screen always works. */
    private static final long PAUSED_FOREGROUND_MS = 10 * 60_000;

    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static volatile ActionListener listener;
    private static volatile PlaybackService instance;
    private static String title = "";
    private static String subtitle = "";
    private static boolean playing;
    private static boolean wanted;

    static void setListener(ActionListener l) {
        listener = l;
    }

    public static boolean isRunning() {
        return instance != null;
    }

    /** Shows the controls (from the first play on) or brings them up to date. */
    static void update(Context c, String newTitle, String newSubtitle, boolean nowPlaying) {
        Context app = c.getApplicationContext();
        MAIN.post(() -> {
            title = newTitle == null ? "" : newTitle;
            subtitle = newSubtitle == null ? "" : newSubtitle;
            playing = nowPlaying;
            PlaybackService s = instance;
            if (s != null && !s.finished) {
                s.apply();
                return;
            }
            if (!nowPlaying && !wanted) return;
            wanted = true;
            try {
                app.startForegroundService(new Intent(app, PlaybackService.class));
            } catch (RuntimeException e) {
                // Android does not allow it right now (the app is in the background): reading goes on without the controls.
                wanted = false;
            }
        });
    }

    /** Takes the controls away (the document was closed). */
    static void stop(Context c) {
        Context app = c.getApplicationContext();
        MAIN.post(() -> {
            wanted = false;
            playing = false;
            PlaybackService s = instance;
            if (s != null) s.finish();
            else app.stopService(new Intent(app, PlaybackService.class));
        });
    }

    private MediaSession session;
    private PowerManager.WakeLock wakeLock;
    private BroadcastReceiver noisy;
    private boolean foreground;
    private boolean finished;
    private boolean claimed;
    private final Runnable leaveForeground = this::leaveForeground;

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        NotificationChannel ch = new NotificationChannel(CHANNEL, "Reading aloud", NotificationManager.IMPORTANCE_LOW);
        ch.setDescription("Play, pause and skip while ReadAloud reads a document to you");
        ch.setShowBadge(false);
        nm.createNotificationChannel(ch);

        wakeLock = ((PowerManager) getSystemService(POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ReadAloud:listen");
        wakeLock.setReferenceCounted(false);

        session = new MediaSession(this, "ReadAloud");
        session.setCallback(new MediaSession.Callback() {
            @Override
            public void onPlay() {
                send("play");
            }

            @Override
            public void onPause() {
                send("pause");
            }

            @Override
            public void onStop() {
                send("pause");
            }

            @Override
            public void onSkipToNext() {
                send("next");
            }

            @Override
            public void onSkipToPrevious() {
                send("prev");
            }

            @Override
            public void onFastForward() {
                send("forward");
            }

            @Override
            public void onRewind() {
                send("back");
            }

            @Override
            public void onCustomAction(String action, Bundle extras) {
                if (BACK_30.equals(action)) send("back");
                else if (FORWARD_30.equals(action)) send("forward");
            }

            @Override
            public boolean onMediaButtonEvent(Intent intent) {
                // On headphones "next" and "previous" jump 30 seconds, which is what
                // one wants while listening; whole chapters are on the screen buttons.
                KeyEvent e = Build.VERSION.SDK_INT >= 33
                    ? intent.getParcelableExtra(Intent.EXTRA_KEY_EVENT, KeyEvent.class)
                    : intent.<KeyEvent>getParcelableExtra(Intent.EXTRA_KEY_EVENT);
                if (e != null && (e.getKeyCode() == KeyEvent.KEYCODE_MEDIA_NEXT || e.getKeyCode() == KeyEvent.KEYCODE_MEDIA_PREVIOUS)) {
                    if (e.getAction() == KeyEvent.ACTION_DOWN && e.getRepeatCount() == 0) {
                        send(e.getKeyCode() == KeyEvent.KEYCODE_MEDIA_NEXT ? "forward" : "back");
                    }
                    return true;
                }
                return super.onMediaButtonEvent(intent);
            }
        }, MAIN);
        Intent open = getPackageManager().getLaunchIntentForPackage(getPackageName());
        if (open != null) {
            session.setSessionActivity(PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
        }

        // Headphones pulled out or switched off: stop rather than read to the room.
        noisy = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (playing) send("pause");
            }
        };
        IntentFilter f = new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY);
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(noisy, f, Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(noisy, f);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? null : intent.getAction();
        if (ACTION_DISMISS.equals(action)) {
            // The notification was swiped away while the reading was paused.
            wanted = false;
            finish();
            return START_NOT_STICKY;
        }
        if (!wanted) {
            // The document was closed before the service got going. (A service
            // that was asked to start must show itself once, even to stop.)
            enterForeground();
            finish();
            return START_NOT_STICKY;
        }
        if (action != null && action.startsWith(PREFIX)) send(action.substring(PREFIX.length()));
        apply();
        return START_NOT_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // ReadAloud was swiped away from the recent apps: the reading has stopped.
        wanted = false;
        finish();
    }

    @Override
    public void onDestroy() {
        if (instance == this) instance = null;
        MAIN.removeCallbacks(leaveForeground);
        try {
            unregisterReceiver(noisy);
        } catch (RuntimeException ignored) {}
        if (wakeLock.isHeld()) wakeLock.release();
        try {
            session.setActive(false);
            session.release();
        } catch (RuntimeException ignored) {}
        super.onDestroy();
    }

    private static void send(String action) {
        ActionListener l = listener;
        if (l == null) return;
        try {
            l.onAction(action);
        } catch (RuntimeException ignored) {}
    }

    /** Shows the current state everywhere. */
    private void apply() {
        if (finished) return;
        long actions = PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE
            | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS
            | PlaybackState.ACTION_FAST_FORWARD | PlaybackState.ACTION_REWIND | PlaybackState.ACTION_STOP;
        PlaybackState.Builder state = new PlaybackState.Builder()
            .setActions(actions)
            .setState(playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED,
                PlaybackState.PLAYBACK_POSITION_UNKNOWN, playing ? 1f : 0f, SystemClock.elapsedRealtime())
            .addCustomAction(new PlaybackState.CustomAction.Builder(BACK_30, "Back 30 seconds", R.drawable.ic_media_back_ra).build())
            .addCustomAction(new PlaybackState.CustomAction.Builder(FORWARD_30, "Forward 30 seconds", R.drawable.ic_media_forward_ra).build());
        try {
            session.setMetadata(new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, title)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, subtitle)
                .putString(MediaMetadata.METADATA_KEY_ALBUM, "ReadAloud")
                .build());
            session.setPlaybackState(state.build());
            if (!session.isActive()) session.setActive(true);
        } catch (RuntimeException ignored) {}

        Notification n = build();
        MAIN.removeCallbacks(leaveForeground);
        if (playing) {
            enterForeground(n);
            if (!wakeLock.isHeld()) wakeLock.acquire(12 * 60 * 60 * 1000L);
            if (!claimed) claimMediaButtons();
            claimed = true;
        } else {
            claimed = false;
            if (wakeLock.isHeld()) wakeLock.release();
            if (!foreground) enterForeground(n); // a service must show itself once it is started
            MAIN.postDelayed(leaveForeground, PAUSED_FOREGROUND_MS);
        }
        try {
            ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).notify(NOTE_ID, n);
        } catch (RuntimeException ignored) {}
    }

    private void enterForeground() {
        enterForeground(build());
    }

    private void enterForeground(Notification n) {
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(NOTE_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            else startForeground(NOTE_ID, n);
            foreground = true;
        } catch (RuntimeException e) {
            // Not allowed right now: the notification is still shown, the reading goes on.
        }
    }

    /** Long paused: the notification stays, but can now be swiped away. */
    private void leaveForeground() {
        if (playing || !foreground) return;
        stopForeground(STOP_FOREGROUND_DETACH);
        foreground = false;
    }

    private void finish() {
        if (finished) return;
        finished = true;
        MAIN.removeCallbacks(leaveForeground);
        if (wakeLock.isHeld()) wakeLock.release();
        try {
            session.setActive(false);
        } catch (RuntimeException ignored) {}
        stopForeground(STOP_FOREGROUND_REMOVE);
        foreground = false;
        try {
            ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).cancel(NOTE_ID);
        } catch (RuntimeException ignored) {}
        stopSelf();
    }

    /**
     * Android sends headphone buttons to the app that last played sound. The
     * tablet's own voices are played by the tablet's speech engine, not by
     * ReadAloud, so a moment of silence is played here to be that app.
     */
    private void claimMediaButtons() {
        try {
            int rate = 8000;
            short[] silence = new short[rate / 5];
            AudioTrack t = new AudioTrack.Builder()
                .setAudioAttributes(new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                .setAudioFormat(new AudioFormat.Builder()
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(rate).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
                .setTransferMode(AudioTrack.MODE_STATIC)
                .setBufferSizeInBytes(silence.length * 2)
                .build();
            t.write(silence, 0, silence.length);
            t.play();
            MAIN.postDelayed(() -> {
                try {
                    t.stop();
                } catch (RuntimeException ignored) {}
                t.release();
            }, 600);
        } catch (RuntimeException ignored) {}
    }

    private PendingIntent press(String action, int code) {
        Intent i = new Intent(this, PlaybackService.class).setAction(PREFIX + action);
        return PendingIntent.getService(this, code, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private Notification.Action button(int icon, String label, String action, int code) {
        return new Notification.Action.Builder(Icon.createWithResource(this, icon), label, press(action, code)).build();
    }

    private Notification build() {
        Intent open = getPackageManager().getLaunchIntentForPackage(getPackageName());
        PendingIntent content = open == null ? null
            : PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Intent gone = new Intent(this, PlaybackService.class).setAction(ACTION_DISMISS);
        PendingIntent dismissed = PendingIntent.getService(this, 9, gone, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = new Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_prep)
            .setContentTitle(title.isEmpty() ? "ReadAloud" : title)
            .setContentText(subtitle)
            .setContentIntent(content)
            .setDeleteIntent(dismissed)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setCategory(Notification.CATEGORY_TRANSPORT)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setOngoing(playing)
            .addAction(button(R.drawable.ic_media_prev_ra, "Previous chapter", "prev", 1))
            .addAction(button(R.drawable.ic_media_back_ra, "Back 30 seconds", "back", 2))
            .addAction(playing
                ? button(R.drawable.ic_media_pause_ra, "Pause", "pause", 3)
                : button(R.drawable.ic_media_play_ra, "Play", "play", 4))
            .addAction(button(R.drawable.ic_media_forward_ra, "Forward 30 seconds", "forward", 5))
            .addAction(button(R.drawable.ic_media_next_ra, "Next chapter", "next", 6))
            .setStyle(new Notification.MediaStyle().setMediaSession(session.getSessionToken()).setShowActionsInCompactView(1, 2, 3));
        return b.build();
    }
}
