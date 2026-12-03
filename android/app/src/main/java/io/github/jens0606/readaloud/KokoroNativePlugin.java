package io.github.jens0606.readaloud;

import ai.onnxruntime.OnnxTensor;
import ai.onnxruntime.OnnxValue;
import ai.onnxruntime.OrtEnvironment;
import ai.onnxruntime.OrtSession;
import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;
import java.nio.LongBuffer;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Runs the Kokoro voice model natively with ONNX Runtime, using all
 * processor cores (the app's WebView can only use one). The web code turns
 * text into phoneme ids; this plugin turns ids into audio.
 */
@CapacitorPlugin(name = "KokoroNative")
public class KokoroNativePlugin extends Plugin {

    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final ExecutorService downloader = Executors.newSingleThreadExecutor();
    private OrtEnvironment env;
    private OrtSession session;
    private String idsName = "input_ids";
    private String waveName = "waveform";
    private int threads = 1;

    private File modelFile() {
        return new File(new File(getContext().getFilesDir(), "kokoro"), "model.onnx");
    }

    @PluginMethod
    public void status(PluginCall call) {
        File f = modelFile();
        JSObject ret = new JSObject();
        ret.put("modelReady", f.exists() && f.length() > 1000000);
        ret.put("bytes", f.exists() ? f.length() : 0);
        ret.put("loaded", session != null);
        ret.put("cores", Runtime.getRuntime().availableProcessors());
        call.resolve(ret);
    }

    @PluginMethod
    public void download(PluginCall call) {
        String url = call.getString("url");
        if (url == null) {
            call.reject("No url");
            return;
        }
        downloader.execute(() -> {
            File target = modelFile();
            File tmp = new File(target.getParentFile(), "model.onnx.part");
            try {
                target.getParentFile().mkdirs();
                HttpURLConnection con = (HttpURLConnection) new URL(url).openConnection();
                con.setConnectTimeout(30000);
                con.setReadTimeout(60000);
                long total = con.getContentLengthLong();
                if (con.getResponseCode() != 200) throw new Exception("Download failed (" + con.getResponseCode() + ")");
                long loaded = 0;
                long lastNotify = 0;
                try (InputStream in = con.getInputStream(); FileOutputStream out = new FileOutputStream(tmp)) {
                    byte[] buf = new byte[1 << 16];
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        out.write(buf, 0, n);
                        loaded += n;
                        long now = System.currentTimeMillis();
                        if (now - lastNotify > 300) {
                            lastNotify = now;
                            JSObject p = new JSObject();
                            p.put("loaded", loaded);
                            p.put("total", total);
                            notifyListeners("progress", p);
                        }
                    }
                }
                if (total > 0 && loaded != total) throw new Exception("Download incomplete");
                if (target.exists()) target.delete();
                if (!tmp.renameTo(target)) throw new Exception("Could not save the model");
                JSObject ret = new JSObject();
                ret.put("bytes", target.length());
                call.resolve(ret);
            } catch (Exception e) {
                tmp.delete();
                call.reject(e.getMessage() == null ? e.toString() : e.getMessage());
            }
        });
    }

    @PluginMethod
    public void load(PluginCall call) {
        worker.execute(() -> {
            try {
                if (session == null) {
                    File f = modelFile();
                    if (!f.exists()) throw new Exception("Model not downloaded");
                    env = OrtEnvironment.getEnvironment();
                    OrtSession.SessionOptions opts = new OrtSession.SessionOptions();
                    threads = Math.max(1, Runtime.getRuntime().availableProcessors());
                    opts.setIntraOpNumThreads(threads);
                    opts.setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT);
                    session = env.createSession(f.getAbsolutePath(), opts);
                    for (String n : session.getInputNames()) if (!n.equals("style") && !n.equals("speed")) idsName = n;
                    for (String n : session.getOutputNames()) if (!n.equals("durations")) waveName = n;
                }
                JSObject ret = new JSObject();
                ret.put("threads", threads);
                call.resolve(ret);
            } catch (Exception e) {
                session = null;
                call.reject(e.getMessage() == null ? e.toString() : e.getMessage());
            }
        });
    }

    @PluginMethod
    public void synth(PluginCall call) {
        JSArray idsArr = call.getArray("ids");
        String styleB64 = call.getString("style");
        double speed = call.getDouble("speed", 1.0);
        worker.execute(() -> {
            long t0 = System.currentTimeMillis();
            try {
                if (session == null) throw new Exception("Voice not loaded");
                int n = idsArr.length();
                long[] ids = new long[n];
                for (int i = 0; i < n; i++) ids[i] = idsArr.getLong(i);
                byte[] styleBytes = Base64.decode(styleB64, Base64.DEFAULT);
                FloatBuffer style = ByteBuffer.wrap(styleBytes).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer();
                Map<String, OnnxTensor> feeds = new HashMap<>();
                OnnxTensor tIds = OnnxTensor.createTensor(env, LongBuffer.wrap(ids), new long[] {1, n});
                OnnxTensor tStyle = OnnxTensor.createTensor(env, style, new long[] {1, style.remaining()});
                OnnxTensor tSpeed = OnnxTensor.createTensor(env, FloatBuffer.wrap(new float[] {(float) speed}), new long[] {1});
                feeds.put(idsName, tIds);
                feeds.put("style", tStyle);
                feeds.put("speed", tSpeed);
                JSObject ret = new JSObject();
                try (OrtSession.Result res = session.run(feeds)) {
                    OnnxTensor wave = (OnnxTensor) res.get(waveName).get();
                    FloatBuffer fb = wave.getFloatBuffer();
                    int len = fb.remaining();
                    // 16-bit PCM keeps the bridge payload small.
                    ByteBuffer pcm = ByteBuffer.allocate(len * 2).order(ByteOrder.LITTLE_ENDIAN);
                    for (int i = 0; i < len; i++) {
                        float v = Math.max(-1f, Math.min(1f, fb.get(i)));
                        pcm.putShort((short) (v * 32767));
                    }
                    ret.put("pcm", Base64.encodeToString(pcm.array(), Base64.NO_WRAP));
                    ret.put("samples", len);
                    if (res.get("durations").isPresent()) {
                        OnnxTensor d = (OnnxTensor) res.get("durations").get();
                        JSArray durs = new JSArray();
                        Object v = d.getValue();
                        if (v instanceof long[][]) for (long x : ((long[][]) v)[0]) durs.put(x);
                        else if (v instanceof long[]) for (long x : (long[]) v) durs.put(x);
                        else if (v instanceof float[][]) for (float x : ((float[][]) v)[0]) durs.put(x);
                        else if (v instanceof float[]) for (float x : (float[]) v) durs.put(x);
                        ret.put("durations", durs);
                    }
                } finally {
                    tIds.close();
                    tStyle.close();
                    tSpeed.close();
                }
                ret.put("ms", System.currentTimeMillis() - t0);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject(e.getMessage() == null ? e.toString() : e.getMessage());
            }
        });
    }

    @PluginMethod
    public void deleteModel(PluginCall call) {
        worker.execute(() -> {
            if (session != null) {
                try { session.close(); } catch (Exception ignored) {}
                session = null;
            }
            modelFile().delete();
            call.resolve();
        });
    }
}
