package io.github.jens0606.readaloud;

import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.BatteryManager;
import android.os.Build;
import android.os.PowerManager;
import io.github.jens0606.readaloud.prep.KokoroEngine;
import io.github.jens0606.readaloud.prep.PrepCore;
import java.io.File;
import java.util.concurrent.CopyOnWriteArrayList;

/**
 * The one place that owns the preparation engine for the whole app process.
 * Both the screen (through PrepPlugin) and the background service use it,
 * so preparation carries on whichever of them is alive.
 */
final class Prep implements PrepCore.Listener, PrepCore.Device {

    private static Prep instance;

    static synchronized Prep get(Context c) {
        if (instance == null) instance = new Prep(c.getApplicationContext());
        return instance;
    }

    final Context app;
    final KokoroEngine engine;
    private final KokoroEngine second;
    private final File fullModel;
    private final File fastModel;
    final PrepCore core;
    private final CopyOnWriteArrayList<PrepCore.Listener> listeners = new CopyOnWriteArrayList<>();
    private final PowerManager power;
    private long batteryAt;
    private boolean charging = true;
    private int battery = -1;
    volatile boolean working;
    volatile boolean waiting;

    private Prep(Context app) {
        this.app = app;
        power = (PowerManager) app.getSystemService(Context.POWER_SERVICE);
        File files = app.getFilesDir();
        fullModel = new File(new File(files, "kokoro"), "model.onnx");
        fastModel = new File(new File(files, "kokoro"), "model-q8.onnx");
        File model = app.getSharedPreferences("prep", Context.MODE_PRIVATE).getBoolean("fastModel", false) ? fastModel : fullModel;
        File voices = new File(new File(files, "kokoro"), "voices");
        engine = new KokoroEngine(model, voices);
        // A second engine on the same files: with the fast effort two sentences are made at once,
        // which uses the tablet's cores far better than one sentence on many threads.
        second = new KokoroEngine(model, voices);
        core = new PrepCore(files, new PrepCore.Synth[] {engine, second}, new OpusEncoder(), this, this);
        core.start();
    }

    /** Which copy of the voice model to use: the smaller, quicker one or the full one. Remembered across restarts. */
    void setFastModel(boolean fast) {
        app.getSharedPreferences("prep", Context.MODE_PRIVATE).edit().putBoolean("fastModel", fast).apply();
        File f = fast ? fastModel : fullModel;
        engine.setModelFile(f);
        second.setModelFile(f);
        core.poke();
    }

    boolean fastModel() {
        return engine.modelFile().equals(fastModel);
    }

    void addListener(PrepCore.Listener l) {
        listeners.addIfAbsent(l);
    }

    void removeListener(PrepCore.Listener l) {
        listeners.remove(l);
    }

    // ----- device state -----

    @Override
    public int cores() {
        return Math.max(1, Runtime.getRuntime().availableProcessors());
    }

    /** The tablet's own power saving is on: it holds the processor back. */
    boolean powerSave() {
        return power != null && power.isPowerSaveMode();
    }

    @Override
    public int thermal() {
        try {
            return Build.VERSION.SDK_INT >= 29 ? power.getCurrentThermalStatus() : 0;
        } catch (RuntimeException e) {
            return 0;
        }
    }

    private synchronized void readBattery() {
        long now = System.currentTimeMillis();
        if (now - batteryAt < 5_000) return;
        batteryAt = now;
        try {
            Intent i = app.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            if (i == null) return;
            charging = i.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0;
            int level = i.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
            int scale = i.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
            battery = level < 0 || scale <= 0 ? -1 : level * 100 / scale;
        } catch (RuntimeException ignored) {}
    }

    /** Forget the cached battery reading (the charger was just plugged in or removed). */
    synchronized void refreshBattery() {
        batteryAt = 0;
    }

    @Override
    public boolean charging() {
        readBattery();
        return charging;
    }

    @Override
    public int battery() {
        readBattery();
        return battery;
    }

    // ----- events, passed on to whoever is listening -----

    @Override
    public void onStatus(PrepCore.Status s) {
        for (PrepCore.Listener l : listeners) l.onStatus(s);
    }

    @Override
    public void onClip(String doc, String voice, int index) {
        for (PrepCore.Listener l : listeners) l.onClip(doc, voice, index);
    }

    @Override
    public void onActivity(boolean working, boolean waiting) {
        this.working = working;
        this.waiting = waiting;
        for (PrepCore.Listener l : listeners) l.onActivity(working, waiting);
    }
}
