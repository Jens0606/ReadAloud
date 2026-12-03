package io.github.jens0606.readaloud.prep;

import static org.junit.Assert.*;
import static org.junit.Assume.assumeTrue;

import java.io.File;
import org.junit.Test;

/**
 * Runs the real voice model. Needs the model and a voice file; set
 * READALOUD_KOKORO_DIR to a folder containing model.onnx and voices/bf_emma.bin
 * (skipped otherwise).
 */
public class KokoroEngineTest {

    private static File dir() {
        String d = System.getenv("READALOUD_KOKORO_DIR");
        return d == null ? null : new File(d);
    }

    @Test
    public void speaksASentenceFasterThanRealTimeIsNotRequiredButAudioMustBeSane() throws Exception {
        File d = dir();
        assumeTrue("model not available", d != null && new File(d, "model.onnx").isFile());
        KokoroEngine e = new KokoroEngine(new File(d, "model.onnx"), new File(d, "voices"));
        assertTrue(e.modelReady());
        assertTrue(e.voiceReady("bf_emma"));
        e.load(2);
        // "həlˈoʊ wˈɜːld." as Kokoro phoneme ids, padded with 0 at both ends
        long[] ids = {0, 50, 83, 54, 156, 57, 135, 16, 65, 156, 87, 158, 54, 46, 4, 0};
        long t0 = System.currentTimeMillis();
        PrepCore.Audio a = e.synth(ids, "bf_emma");
        long ms = System.currentTimeMillis() - t0;
        double seconds = a.pcm.length / (double) a.sampleRate;
        float peak = 0;
        for (float v : a.pcm) peak = Math.max(peak, Math.abs(v));
        System.out.println("kokoro: " + a.pcm.length + " samples (" + seconds + " s) in " + ms + " ms, peak " + peak + ", durations '" + a.durations + "'");
        assertEquals(24000, a.sampleRate);
        assertTrue("about a second of speech", seconds > 0.5 && seconds < 4);
        assertTrue("not silent", peak > 0.05f);
        // Works again after being reloaded with a different thread count.
        e.load(3);
        assertTrue(e.synth(ids, "bf_emma").pcm.length > 1000);
        e.close();
    }

    @Test
    public void reportsAMissingVoiceClearly() throws Exception {
        KokoroEngine e = new KokoroEngine(new File("/nonexistent/model.onnx"), new File("/nonexistent"));
        try {
            e.load(1);
            fail("expected VoiceMissingException");
        } catch (PrepCore.VoiceMissingException ok) {
            assertFalse(e.modelReady());
        }
    }
}
