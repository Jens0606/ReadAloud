package io.github.jens0606.readaloud.prep;

import ai.onnxruntime.OnnxTensor;
import ai.onnxruntime.OnnxValue;
import ai.onnxruntime.OrtEnvironment;
import ai.onnxruntime.OrtSession;
import java.io.File;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;
import java.nio.LongBuffer;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;

/**
 * Runs the Kokoro voice model with ONNX Runtime as native code. The app's
 * web layer turns text into phoneme ids; this turns ids into audio.
 */
public final class KokoroEngine implements PrepCore.Synth {

    public static final int SAMPLE_RATE = 24000;
    private static final int STYLE_DIM = 256;

    private File modelFile;
    private final File voicesDir;
    private int lastThreads;
    private boolean lastSpin;
    private final Map<String, float[]> voices = new HashMap<>();
    private OrtEnvironment env;
    private OrtSession session;
    private String idsName = "input_ids";
    private String waveName = "waveform";

    public KokoroEngine(File modelFile, File voicesDir) {
        this.modelFile = modelFile;
        this.voicesDir = voicesDir;
    }

    public synchronized File modelFile() {
        return modelFile;
    }

    /** Switches to another copy of the model (loaded again, with the same settings, when next needed). */
    public synchronized void setModelFile(File f) {
        if (f.equals(modelFile)) return;
        modelFile = f;
        close();
    }

    public File voiceFile(String voice) {
        return new File(voicesDir, voice.replaceAll("[^A-Za-z0-9_.-]", "_") + ".bin");
    }

    public synchronized boolean modelReady() {
        return modelFile.isFile() && modelFile.length() > 50_000_000L;
    }

    public boolean voiceReady(String voice) {
        File f = voiceFile(voice);
        return f.isFile() && f.length() >= STYLE_DIM * 4;
    }

    @Override
    public void load(int threads) throws Exception {
        load(threads, false);
    }

    @Override
    public synchronized void load(int threads, boolean spin) throws Exception {
        close();
        lastThreads = threads;
        lastSpin = spin;
        if (!modelReady()) throw new PrepCore.VoiceMissingException("The voice has not been downloaded yet");
        env = OrtEnvironment.getEnvironment();
        try (OrtSession.SessionOptions opts = new OrtSession.SessionOptions()) {
            opts.setIntraOpNumThreads(Math.max(1, threads));
            opts.setInterOpNumThreads(1);
            opts.setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT);
            // Idle threads sleep instead of spinning: slightly slower, much cooler.
            // (Spinning is for when speed is what was asked for.)
            opts.addConfigEntry("session.intra_op.allow_spinning", spin ? "1" : "0");
            // Very small numbers in the audio maths are treated as zero: the same sound, less processor time.
            opts.addConfigEntry("session.set_denormal_as_zero", "1");
            session = env.createSession(modelFile.getAbsolutePath(), opts);
        }
        for (String n : session.getInputNames()) if (!n.equals("style") && !n.equals("speed")) idsName = n;
        for (String n : session.getOutputNames()) if (!n.equals("durations")) waveName = n;
    }

    private float[] voice(String voice) throws Exception {
        float[] v = voices.get(voice);
        if (v != null) return v;
        if (!voiceReady(voice)) throw new PrepCore.VoiceMissingException("The voice has not been downloaded yet");
        byte[] raw = ClipStore.readAll(voiceFile(voice));
        v = new float[raw.length / 4];
        ByteBuffer.wrap(raw).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer().get(v);
        voices.put(voice, v);
        return v;
    }

    @Override
    public synchronized PrepCore.Audio synth(long[] ids, String voice) throws Exception {
        if (session == null && lastThreads > 0) load(lastThreads, lastSpin); // the model file was switched
        if (session == null) throw new IllegalStateException("Voice not loaded");
        float[] all = voice(voice);
        // The voice file holds one style per input length.
        int rows = Math.max(1, all.length / STYLE_DIM);
        int row = Math.min(Math.max(ids.length - 2, 0), rows - 1);
        float[] style = new float[STYLE_DIM];
        System.arraycopy(all, row * STYLE_DIM, style, 0, STYLE_DIM);

        Map<String, OnnxTensor> feeds = new HashMap<>();
        OnnxTensor tIds = OnnxTensor.createTensor(env, LongBuffer.wrap(ids), new long[] {1, ids.length});
        OnnxTensor tStyle = OnnxTensor.createTensor(env, FloatBuffer.wrap(style), new long[] {1, STYLE_DIM});
        OnnxTensor tSpeed = OnnxTensor.createTensor(env, FloatBuffer.wrap(new float[] {1f}), new long[] {1});
        feeds.put(idsName, tIds);
        feeds.put("style", tStyle);
        feeds.put("speed", tSpeed);
        try (OrtSession.Result res = session.run(feeds)) {
            Optional<OnnxValue> wave = res.get(waveName);
            if (!wave.isPresent()) throw new IllegalStateException("The voice model returned no audio");
            FloatBuffer fb = ((OnnxTensor) wave.get()).getFloatBuffer();
            float[] pcm = new float[fb.remaining()];
            fb.get(pcm);
            StringBuilder durs = new StringBuilder();
            Optional<OnnxValue> d = res.get("durations");
            if (d.isPresent()) {
                Object v = d.get().getValue();
                if (v instanceof long[][]) v = ((long[][]) v)[0];
                if (v instanceof float[][]) v = ((float[][]) v)[0];
                if (v instanceof int[][]) v = ((int[][]) v)[0];
                if (v instanceof long[]) for (long x : (long[]) v) durs.append(durs.length() > 0 ? "," : "").append(x);
                else if (v instanceof int[]) for (int x : (int[]) v) durs.append(durs.length() > 0 ? "," : "").append(x);
                else if (v instanceof float[]) for (float x : (float[]) v) durs.append(durs.length() > 0 ? "," : "").append(Math.round(x));
            }
            return new PrepCore.Audio(pcm, SAMPLE_RATE, durs.toString());
        } finally {
            tIds.close();
            tStyle.close();
            tSpeed.close();
        }
    }

    @Override
    public synchronized void close() {
        if (session != null) {
            try {
                session.close();
            } catch (Exception ignored) {}
            session = null;
        }
    }
}
