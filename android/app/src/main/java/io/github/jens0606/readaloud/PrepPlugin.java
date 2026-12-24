package io.github.jens0606.readaloud;

import android.Manifest;
import android.content.pm.PackageManager;
import android.os.Build;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import io.github.jens0606.readaloud.prep.ClipStore;
import io.github.jens0606.readaloud.prep.Downloader;
import io.github.jens0606.readaloud.prep.PrepCore;
import java.util.concurrent.ExecutorService;
import org.json.JSONArray;
import org.json.JSONObject;

/** The bridge between the app's screens and the native preparation engine. */
@CapacitorPlugin(name = "ReadAloudPrep")
public class PrepPlugin extends Plugin implements PrepCore.Listener {

    private Prep prep;
    private final ExecutorService io = SafeExecutor.single();
    private final ExecutorService downloads = SafeExecutor.single();

    @Override
    public void load() {
        prep = Prep.get(getContext());
        prep.addListener(this);
        // Carry on with unfinished work as soon as the app opens.
        if (prep.core.hasPendingWork()) PrepService.ensureStarted(getContext());
    }

    @Override
    protected void handleOnDestroy() {
        if (prep != null) prep.removeListener(this);
    }

    // ----- events to the web layer -----

    private JSObject json(PrepCore.Status s) {
        JSObject o = new JSObject();
        o.put("doc", s.doc);
        o.put("voice", s.voice);
        o.put("title", s.title);
        o.put("done", s.done);
        o.put("total", s.total);
        o.put("state", s.state);
        o.put("eta", s.eta);
        o.put("message", s.message);
        o.put("rtf", s.rtf);
        o.put("threads", s.threads);
        o.put("thermal", s.thermal);
        o.put("effort", s.effort);
        o.put("busy", s.busy);
        o.put("engines", s.engines);
        o.put("powerSave", prep.powerSave());
        o.put("charging", prep.charging());
        return o;
    }

    @Override
    public void onStatus(PrepCore.Status s) {
        notifyListeners("prepStatus", json(s));
    }

    @Override
    public void onClip(String doc, String voice, int index) {
        JSObject o = new JSObject();
        o.put("doc", doc);
        o.put("voice", voice);
        o.put("index", index);
        notifyListeners("clipReady", o);
    }

    @Override
    public void onActivity(boolean working, boolean waiting) {
        // Make sure the background service is there whenever there is work.
        if (working || waiting) PrepService.ensureStarted(getContext());
    }

    // ----- device / voice files -----

    @PluginMethod
    public void device(PluginCall call) {
        JSObject o = new JSObject();
        o.put("cores", prep.cores());
        o.put("thermal", prep.thermal());
        o.put("charging", prep.charging());
        o.put("battery", prep.battery());
        o.put("sdk", Build.VERSION.SDK_INT);
        android.os.PowerManager pm = (android.os.PowerManager) getContext().getSystemService(android.content.Context.POWER_SERVICE);
        o.put("powerSave", pm != null && pm.isPowerSaveMode());
        o.put("unrestricted", pm != null && pm.isIgnoringBatteryOptimizations(getContext().getPackageName()));
        call.resolve(o);
    }

    /** Asks (with the system's own question) to let the app run freely in the background. */
    @PluginMethod
    public void requestUnrestricted(PluginCall call) {
        try {
            android.content.Intent i = new android.content.Intent(android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                android.net.Uri.parse("package:" + getContext().getPackageName()));
            i.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
            call.resolve();
        } catch (Exception e) {
            try {
                android.content.Intent i = new android.content.Intent(android.provider.Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                i.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(i);
                call.resolve();
            } catch (Exception e2) {
                call.reject(String.valueOf(e2.getMessage()));
            }
        }
    }

    /** Chooses the smaller, quicker copy of the voice model (true) or the full one. */
    @PluginMethod
    public void setModel(PluginCall call) {
        prep.setFastModel(Boolean.TRUE.equals(call.getBoolean("fast", false)));
        call.resolve();
    }

    @PluginMethod
    public void voiceReady(PluginCall call) {
        String voice = call.getString("voice", "");
        JSObject o = new JSObject();
        o.put("model", prep.engine.modelReady());
        o.put("voice", prep.engine.voiceReady(voice));
        o.put("fast", prep.fastModel());
        call.resolve(o);
    }

    @PluginMethod
    public void downloadVoice(PluginCall call) {
        String modelUrl = call.getString("modelUrl");
        String voiceUrl = call.getString("voiceUrl");
        String voice = call.getString("voice");
        if (modelUrl == null || voiceUrl == null || voice == null) {
            call.reject("modelUrl, voiceUrl and voice are required");
            return;
        }
        downloads.execute(() -> {
            try {
                if (!prep.engine.voiceReady(voice)) {
                    Downloader.fetch(voiceUrl, prep.engine.voiceFile(voice), (l, t) -> progress("voice", l, t));
                }
                if (!prep.engine.modelReady()) {
                    Downloader.fetch(modelUrl, prep.engine.modelFile(), (l, t) -> progress("model", l, t));
                }
                // Jobs that were waiting for the voice can go on now.
                for (PrepCore.Status s : prep.core.statuses()) if ("voice".equals(s.state)) prep.core.resume(s.doc);
                call.resolve();
            } catch (Exception e) {
                call.reject(message(e));
            }
        });
    }

    private void progress(String part, long loaded, long total) {
        JSObject o = new JSObject();
        o.put("part", part);
        o.put("loaded", loaded);
        o.put("total", total);
        notifyListeners("downloadProgress", o);
    }

    @PluginMethod
    public void deleteVoiceFiles(PluginCall call) {
        String voice = call.getString("voice");
        boolean model = Boolean.TRUE.equals(call.getBoolean("model", false));
        io.execute(() -> {
            if (voice != null) prep.engine.voiceFile(voice).delete();
            if (model) {
                prep.engine.close();
                prep.engine.modelFile().delete();
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void requestNotifications(PluginCall call) {
        try {
            if (Build.VERSION.SDK_INT >= 33
                && getContext().checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                getActivity().requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, 7701);
            }
        } catch (RuntimeException ignored) {}
        call.resolve();
    }

    // ----- jobs -----

    private static int[] ints(JSONArray a) throws Exception {
        if (a == null) return new int[0];
        int[] out = new int[a.length()];
        for (int i = 0; i < out.length; i++) out[i] = a.getInt(i);
        return out;
    }

    @PluginMethod
    public void startJob(PluginCall call) {
        io.execute(() -> {
            try {
                String doc = call.getString("doc");
                String voice = call.getString("voice");
                if (doc == null || voice == null) throw new IllegalArgumentException("doc and voice are required");
                // Sentences that are not spoken as written, with a fingerprint of what is said instead.
                int[] keyIndex = null;
                String[] keys = null;
                if (call.hasOption("keys")) {
                    JSArray list = call.getArray("keys");
                    int n = list == null ? 0 : list.length();
                    keyIndex = new int[n];
                    keys = new String[n];
                    for (int k = 0; k < n; k++) {
                        JSONObject it = list.getJSONObject(k);
                        keyIndex[k] = it.getInt("i");
                        keys[k] = it.optString("k", "");
                    }
                }
                PrepCore.Status s = prep.core.startJob(
                    doc, voice, call.getString("title", ""), call.getInt("total", 0), call.getString("fingerprint", ""),
                    call.hasOption("skip") ? ints(call.getArray("skip")) : null, keyIndex, keys,
                    Boolean.TRUE.equals(call.getBoolean("paused", false)), call.getInt("focus", 0));
                PrepService.ensureStarted(getContext());
                call.resolve(json(s));
            } catch (Exception e) {
                call.reject(message(e));
            }
        });
    }

    @PluginMethod
    public void addTokens(PluginCall call) {
        io.execute(() -> {
            try {
                JSArray items = call.getArray("items");
                int n = items == null ? 0 : items.length();
                int[] index = new int[n];
                long[][] ids = new long[n][];
                String[] ph = new String[n];
                String[] keys = new String[n];
                for (int k = 0; k < n; k++) {
                    JSONObject it = items.getJSONObject(k);
                    index[k] = it.getInt("i");
                    JSONArray a = it.getJSONArray("ids");
                    ids[k] = new long[a.length()];
                    for (int m = 0; m < ids[k].length; m++) ids[k][m] = a.getLong(m);
                    ph[k] = it.optString("ph", "");
                    keys[k] = it.optString("k", "");
                }
                prep.core.addTokens(call.getString("doc", ""), call.getString("voice", ""), index, ids, ph, keys);
                call.resolve();
            } catch (Exception e) {
                call.reject(message(e));
            }
        });
    }

    @PluginMethod
    public void tokensNeeded(PluginCall call) {
        io.execute(() -> {
            try {
                int[] need = prep.core.tokensNeeded(call.getString("doc", ""), call.getString("voice", ""), call.getInt("from", 0), call.getInt("max", 50));
                JSArray a = new JSArray();
                for (int i : need) a.put(i);
                JSObject o = new JSObject();
                o.put("indices", a);
                call.resolve(o);
            } catch (Exception e) {
                call.reject(message(e));
            }
        });
    }

    @PluginMethod
    public void pauseJob(PluginCall call) {
        prep.core.pause(call.getString("doc", ""));
        call.resolve();
    }

    @PluginMethod
    public void prioritizeJob(PluginCall call) {
        prep.core.prioritize(call.getString("doc", ""));
        PrepService.ensureStarted(getContext());
        call.resolve();
    }

    @PluginMethod
    public void resumeJob(PluginCall call) {
        prep.core.resume(call.getString("doc", ""));
        PrepService.ensureStarted(getContext());
        call.resolve();
    }

    @PluginMethod
    public void removeJob(PluginCall call) {
        io.execute(() -> {
            prep.core.remove(call.getString("doc", ""), Boolean.TRUE.equals(call.getBoolean("deleteAudio", false)));
            call.resolve();
        });
    }

    /** The text was read again: sentences that read the same keep their audio. */
    @PluginMethod
    public void remapDoc(PluginCall call) {
        io.execute(() -> {
            try {
                int total = call.getInt("total", 0);
                String[] parts = call.getString("map", "").split(",", -1);
                int[] map = new int[total];
                for (int k = 0; k < total; k++) map[k] = k < parts.length && !parts[k].isEmpty() ? Integer.parseInt(parts[k]) : -1;
                int kept = prep.core.remap(call.getString("doc", ""), call.getInt("oldTotal", 0), call.getString("oldFingerprint", ""), total, call.getString("fingerprint", ""), map);
                JSObject o = new JSObject();
                o.put("kept", kept);
                call.resolve(o);
            } catch (Exception e) {
                call.reject(String.valueOf(e.getMessage()));
            }
        });
    }

    @PluginMethod
    public void setEffort(PluginCall call) {
        prep.core.setEffort(PrepCore.Effort.parse(call.getString("effort", "balanced")), Boolean.TRUE.equals(call.getBoolean("onlyCharging", false)));
        call.resolve();
    }

    /** The reader is listening at this sentence: prepare it (and what follows) first. */
    @PluginMethod
    public void live(PluginCall call) {
        prep.core.live(call.getString("doc", ""), call.getString("voice", ""), call.getInt("index", 0));
        PrepService.ensureStarted(getContext());
        call.resolve();
    }

    @PluginMethod
    public void endLive(PluginCall call) {
        prep.core.endLive();
        call.resolve();
    }

    @PluginMethod
    public void getClip(PluginCall call) {
        io.execute(() -> {
            try {
                PrepCore.ClipResult r = prep.core.getClip(call.getString("doc", ""), call.getString("voice", ""), call.getInt("index", -1));
                JSObject o = new JSObject();
                if (r != null) o.put("key", r.key);
                if (r == null) {
                    o.put("state", "missing");
                } else if (r.clip.file == null) {
                    o.put("state", "skip");
                } else {
                    ClipStore.Clip c = r.clip;
                    o.put("state", "ready");
                    o.put("path", c.file.getAbsolutePath());
                    o.put("samples", c.samples);
                    o.put("sampleRate", c.sampleRate);
                    o.put("durations", c.durations);
                    o.put("phonemes", r.phonemes);
                }
                call.resolve(o);
            } catch (Exception e) {
                call.reject(message(e));
            }
        });
    }

    @PluginMethod
    public void jobs(PluginCall call) {
        io.execute(() -> {
            JSArray a = new JSArray();
            for (PrepCore.Status s : prep.core.statuses()) a.put(json(s));
            JSObject o = new JSObject();
            o.put("jobs", a);
            call.resolve(o);
        });
    }

    /** Space used by prepared audio (per document) and the voice files, and what is free on the tablet. */
    @PluginMethod
    public void usage(PluginCall call) {
        downloads.execute(() -> {
            try {
                JSObject docs = new JSObject();
                for (java.util.Map.Entry<String, Long> e : prep.core.audioUsage().entrySet()) docs.put(e.getKey(), e.getValue().longValue());
                JSObject o = new JSObject();
                o.put("docs", docs);
                o.put("voices", ClipStore.sizeOf(prep.engine.modelFile().getParentFile()));
                o.put("free", getContext().getFilesDir().getUsableSpace());
                call.resolve(o);
            } catch (Exception e) {
                call.reject(message(e));
            }
        });
    }

    private static String message(Throwable e) {
        return e.getMessage() == null ? e.toString() : e.getMessage();
    }
}
