package io.github.jens0606.readaloud;

import static org.junit.Assert.*;

import android.content.Context;
import android.media.MediaPlayer;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import io.github.jens0606.readaloud.prep.ClipStore;
import io.github.jens0606.readaloud.prep.Downloader;
import io.github.jens0606.readaloud.prep.KokoroEngine;
import io.github.jens0606.readaloud.prep.PrepCore;
import io.github.jens0606.readaloud.prep.WavWriter;
import java.io.File;
import java.io.FileOutputStream;
import org.junit.BeforeClass;
import org.junit.FixMethodOrder;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.junit.runners.MethodSorters;

/** The native voice engine and audio compressor, on a real Android system. */
@RunWith(AndroidJUnit4.class)
@FixMethodOrder(MethodSorters.NAME_ASCENDING)
public class NativeEngineTest {

    static final String SITE = "https://jens0606.github.io/ReadAloud/voices/kokoro/";
    // "həlˈoʊ wˈɜːld." as Kokoro phoneme ids
    static final long[] HELLO = {0, 50, 83, 54, 156, 57, 135, 16, 65, 156, 87, 158, 54, 46, 4, 0};

    static Context ctx() {
        return InstrumentationRegistry.getInstrumentation().getTargetContext();
    }

    static KokoroEngine engine() {
        return Prep.get(ctx()).engine;
    }

    @BeforeClass
    public static void downloadVoice() throws Exception {
        KokoroEngine e = engine();
        if (!e.voiceReady("bf_emma")) Downloader.fetch(SITE + "bf_emma.bin", e.voiceFile("bf_emma"), null);
        if (!e.modelReady()) {
            long t0 = System.currentTimeMillis();
            Downloader.fetch(SITE + "model-fp32.onnx", e.modelFile(), null);
            System.out.println("model downloaded in " + (System.currentTimeMillis() - t0) + " ms, " + e.modelFile().length() + " bytes");
        }
    }

    @Test
    public void a_downloadedFilesAreComplete() {
        assertTrue(engine().modelReady());
        assertTrue(engine().voiceReady("bf_emma"));
        assertTrue(engine().modelFile().length() > 300_000_000L);
    }

    @Test
    public void b_voiceModelSpeaksNatively() throws Exception {
        KokoroEngine e = new KokoroEngine(engine().modelFile(), engine().voiceFile("bf_emma").getParentFile());
        e.load(2);
        long t0 = System.currentTimeMillis();
        PrepCore.Audio a = e.synth(HELLO, "bf_emma");
        long ms = System.currentTimeMillis() - t0;
        double seconds = a.pcm.length / (double) a.sampleRate;
        float peak = 0;
        for (float v : a.pcm) peak = Math.max(peak, Math.abs(v));
        System.out.println("READALOUD synth: " + seconds + " s of audio in " + ms + " ms, peak " + peak + ", durations=" + a.durations);
        assertTrue("about a second of speech, got " + seconds, seconds > 0.5 && seconds < 4);
        assertTrue("not silent", peak > 0.05f);
        assertFalse("the model reports timings for word highlighting", a.durations.isEmpty());
        e.close();
    }

    @Test
    public void c_opusEncoderMakesFilesAndroidCanPlay() throws Exception {
        // One second of a 440 Hz tone at 24 kHz.
        short[] pcm = new short[24000];
        for (int i = 0; i < pcm.length; i++) pcm[i] = (short) (Math.sin(2 * Math.PI * 440 * i / 24000.0) * 12000);
        PrepCore.Encoded enc = new OpusEncoder().encode(pcm, 24000);
        assertEquals("ogg", enc.ext);
        assertTrue("compressed: " + enc.data.length + " bytes", enc.data.length > 500 && enc.data.length < 20_000);
        assertEquals('O', enc.data[0]);
        File f = new File(ctx().getCacheDir(), "tone.ogg");
        try (FileOutputStream o = new FileOutputStream(f)) {
            o.write(enc.data);
        }
        MediaPlayer mp = new MediaPlayer();
        mp.setDataSource(f.getAbsolutePath());
        mp.prepare();
        int ms = mp.getDuration();
        mp.release();
        System.out.println("READALOUD opus: " + enc.data.length + " bytes, plays as " + ms + " ms");
        assertTrue("duration " + ms, Math.abs(ms - 1000) < 80);
        assertTrue(WavWriter.write(pcm, 24000).length > enc.data.length * 5);
    }

    @Test
    public void d_preparesAndStoresADocumentEndToEnd() throws Exception {
        PrepCore core = Prep.get(ctx()).core;
        String doc = "enginetest";
        core.remove(doc, true);
        core.startJob(doc, "bf_emma", "Engine test", 3, "fp", new int[] {1}, false, 0);
        core.addTokens(doc, "bf_emma", new int[] {0, 2}, new long[][] {HELLO, HELLO}, new String[] {"həlˈoʊ wˈɜːld.", "həlˈoʊ wˈɜːld."});
        long end = System.currentTimeMillis() + 180_000;
        PrepCore.Status s = null;
        while (System.currentTimeMillis() < end) {
            s = core.statusOf(doc);
            if ("done".equals(s.state) || "error".equals(s.state)) break;
            Thread.sleep(250);
        }
        assertNotNull(s);
        assertEquals("message: " + s.message, "done", s.state);
        PrepCore.ClipResult r = core.getClip(doc, "bf_emma", 2);
        ClipStore.Clip c = r.clip;
        assertNotNull(c.file);
        assertTrue(c.file.getName().endsWith(".ogg"));
        assertTrue(c.samples > 12000);
        assertFalse(c.durations.isEmpty());
        assertEquals("həlˈoʊ wˈɜːld.", r.phonemes);
        System.out.println("READALOUD prepared clip: " + c.file.length() + " bytes for " + c.samples + " samples; rtf " + s.rtf + " on " + s.threads + " threads");
        core.remove(doc, true);
        assertFalse(c.file.exists());
    }
}
