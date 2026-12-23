package io.github.jens0606.readaloud.prep;

import static org.junit.Assert.*;

import java.io.File;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.Callable;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

public class PrepCoreTest {

    static final class FakeSynth implements PrepCore.Synth {
        final List<Integer> spoken = Collections.synchronizedList(new ArrayList<>());
        final List<Integer> loads = Collections.synchronizedList(new ArrayList<>());
        volatile int delayMs = 5;
        volatile int failIndex = -1;
        volatile boolean voiceMissing;
        volatile boolean loaded;

        final List<Boolean> spins = Collections.synchronizedList(new ArrayList<>());

        public void load(int threads, boolean spin) throws Exception {
            spins.add(spin);
            load(threads);
        }

        public void load(int threads) throws Exception {
            if (voiceMissing) throw new PrepCore.VoiceMissingException("Voice not downloaded");
            loads.add(threads);
            loaded = true;
        }

        public PrepCore.Audio synth(long[] ids, String voice) throws Exception {
            if (!loaded) throw new IllegalStateException("not loaded");
            int marker = (int) ids[1];
            Thread.sleep(delayMs);
            if (marker == failIndex) throw new RuntimeException("boom");
            spoken.add(marker);
            float[] pcm = new float[2400];
            for (int i = 0; i < pcm.length; i++) pcm[i] = (float) Math.sin(i / 10.0) * 0.5f;
            return new PrepCore.Audio(pcm, 24000, "1,2,3");
        }

        public void close() {
            loaded = false;
        }
    }

    static final class FakeDevice implements PrepCore.Device {
        volatile int thermal = 0;
        volatile boolean charging = true;
        volatile int battery = 80;

        public int cores() { return 8; }
        public int thermal() { return thermal; }
        public boolean charging() { return charging; }
        public int battery() { return battery; }
    }

    static final class Events implements PrepCore.Listener {
        final List<String> clips = Collections.synchronizedList(new ArrayList<>());
        volatile PrepCore.Status last;
        volatile boolean working;
        volatile boolean waiting;

        public void onStatus(PrepCore.Status s) { last = s; }
        public void onClip(String doc, String voice, int index) { clips.add(doc + ":" + index); }
        public void onActivity(boolean w, boolean wait) { working = w; waiting = wait; }
    }

    private File root;
    private FakeSynth synth;
    private FakeDevice device;
    private Events events;
    private PrepCore core;

    @Before
    public void setUp() throws Exception {
        root = Files.createTempDirectory("prepcore").toFile();
        synth = new FakeSynth();
        device = new FakeDevice();
        events = new Events();
        core = newCore();
    }

    @After
    public void tearDown() {
        core.shutdown();
        ClipStore.deleteRecursively(root);
    }

    private PrepCore newCore() {
        PrepCore.Encoder enc = (pcm, rate) -> new PrepCore.Encoded(new byte[] {1, 2, 3, 4}, "ogg");
        return new PrepCore(root, synth, enc, device, events);
    }

    private void tokens(String doc, int from, int to) throws Exception {
        int n = to - from;
        int[] idx = new int[n];
        long[][] ids = new long[n][];
        String[] ph = new String[n];
        for (int k = 0; k < n; k++) {
            idx[k] = from + k;
            ids[k] = new long[] {0, from + k, 0};
            ph[k] = "p" + (from + k);
        }
        core.addTokens(doc, "emma", idx, ids, ph);
    }

    private static void await(Callable<Boolean> cond, long ms) throws Exception {
        long end = System.currentTimeMillis() + ms;
        while (System.currentTimeMillis() < end) {
            if (cond.call()) return;
            Thread.sleep(10);
        }
        fail("Timed out waiting for condition");
    }

    private String state(String doc) {
        PrepCore.Status s = core.statusOf(doc);
        return s == null ? null : s.state;
    }

    @Test
    public void preparesEverythingFromTheReadingPositionAndStoresIt() throws Exception {
        core.startJob("d", "emma", "Doc", 10, "fp", new int[] {7}, false, 4);
        tokens("d", 0, 10);
        core.start();
        await(() -> "done".equals(state("d")), 5000);
        // Starts at the reading position, wraps round, and leaves out the skipped sentence.
        assertEquals(List.of(4, 5, 6, 8, 9, 0, 1, 2, 3), new ArrayList<>(synth.spoken));
        PrepCore.ClipResult r = core.getClip("d", "emma", 5);
        assertNotNull(r.clip.file);
        assertEquals(2400, r.clip.samples);
        assertEquals("p5", r.phonemes);
        assertNull(core.getClip("d", "emma", 7)); // skipped: nothing stored here
        assertEquals(10, core.statusOf("d").done);
    }

    @Test
    public void continuesAfterACrashWithoutRedoingFinishedSentences() throws Exception {
        synth.delayMs = 30;
        core.startJob("d", "emma", "Doc", 12, "fp", null, false, 0);
        tokens("d", 0, 12);
        core.start();
        await(() -> synth.spoken.size() >= 4, 5000);
        core.shutdown(); // "crash": the process goes away
        int before = synth.spoken.size();
        assertTrue(before < 12);

        core = newCore(); // the app starts again: jobs and audio come back from disk
        int kept = core.statusOf("d").done;
        // Everything finished before the crash is still there; at most the
        // sentence that was being worked on is lost.
        assertTrue("kept " + kept + " of " + before, kept == before || kept == before - 1);
        core.start();
        await(() -> "done".equals(state("d")), 5000);
        assertEquals(12, synth.spoken.stream().distinct().count());
        assertTrue(synth.spoken.size() <= 13);
        for (int i = 0; i < 12; i++) assertNotNull(core.getClip("d", "emma", i).clip.file);
    }

    @Test
    public void theSentenceBeingListenedToComesFirst() throws Exception {
        synth.delayMs = 40;
        core.startJob("d", "emma", "Doc", 100, "fp", null, false, 0);
        tokens("d", 0, 100);
        core.start();
        await(() -> synth.spoken.size() >= 2, 5000);
        core.live("d", "emma", 60);
        await(() -> synth.spoken.contains(62), 5000);
        List<Integer> s = new ArrayList<>(synth.spoken);
        int at = s.indexOf(60);
        assertTrue(at >= 0 && at <= 4);
        assertEquals(Integer.valueOf(61), s.get(at + 1));
        assertEquals(Integer.valueOf(62), s.get(at + 2));
    }

    @Test
    public void aPausedJobOnlyPreparesWhatTheReaderNeeds() throws Exception {
        core.startJob("d", "emma", "Doc", 200, "fp", null, true, 0);
        tokens("d", 0, 200);
        core.start();
        Thread.sleep(150);
        assertEquals(0, synth.spoken.size());
        assertEquals("paused", state("d"));
        core.live("d", "emma", 10);
        await(() -> synth.spoken.size() >= 40, 5000);
        Thread.sleep(200);
        assertEquals(40, synth.spoken.size()); // a window ahead of the reader, no more
        assertEquals(Integer.valueOf(10), synth.spoken.get(0));
        assertEquals(Integer.valueOf(49), synth.spoken.get(39));
    }

    @Test
    public void effortSetsHowManyThreadsAreUsed() throws Exception {
        assertEquals(2, core.threadsFor(PrepCore.Effort.GENTLE));
        assertEquals(4, core.threadsFor(PrepCore.Effort.BALANCED));
        assertEquals(7, core.threadsFor(PrepCore.Effort.FAST));
        core.setEffort(PrepCore.Effort.GENTLE, false);
        core.startJob("d", "emma", "Doc", 6, "fp", null, false, 0);
        tokens("d", 0, 6);
        core.start();
        await(() -> synth.spoken.size() >= 1, 5000);
        assertEquals(Integer.valueOf(2), synth.loads.get(0));
        // Someone starts listening: use more threads so they are not kept waiting.
        core.live("d", "emma", 3);
        await(() -> synth.loads.size() >= 2, 5000);
        assertEquals(Integer.valueOf(4), synth.loads.get(1));
    }

    @Test
    public void pausesWhenTheTabletIsHotAndContinuesWhenItCools() throws Exception {
        device.thermal = PrepCore.THERMAL_SEVERE;
        core.startJob("d", "emma", "Doc", 5, "fp", null, false, 0);
        tokens("d", 0, 5);
        core.start();
        await(() -> "hot".equals(state("d")) && events.waiting, 3000);
        assertEquals(0, synth.spoken.size());
        device.thermal = PrepCore.THERMAL_MODERATE; // warm: carries on, but gently
        core.poke();
        await(() -> "done".equals(state("d")), 20000);
        assertEquals(Integer.valueOf(2), synth.loads.get(0));
    }

    @Test
    public void respectsBatteryAndChargerRules() throws Exception {
        device.charging = false;
        device.battery = 10;
        core.startJob("d", "emma", "Doc", 3, "fp", null, false, 0);
        tokens("d", 0, 3);
        core.start();
        await(() -> "battery".equals(state("d")), 3000);
        device.battery = 60;
        core.setEffort(PrepCore.Effort.BALANCED, true); // only while charging
        await(() -> "charger".equals(state("d")), 3000);
        assertEquals(0, synth.spoken.size());
        device.charging = true;
        core.poke();
        await(() -> "done".equals(state("d")), 5000);
    }

    @Test
    public void aSentenceThatKeepsFailingIsSkippedNotRetriedForever() throws Exception {
        synth.failIndex = 2;
        core.startJob("d", "emma", "Doc", 5, "fp", null, false, 0);
        tokens("d", 0, 5);
        core.start();
        await(() -> "done".equals(state("d")), 15000);
        assertFalse(synth.spoken.contains(2));
        assertNull(core.getClip("d", "emma", 2).clip.file);
        assertNotNull(core.getClip("d", "emma", 3).clip.file);
    }

    @Test
    public void waitsForTextAndForTheVoice() throws Exception {
        synth.voiceMissing = true;
        core.startJob("d", "emma", "Doc", 4, "fp", null, false, 0);
        core.start();
        await(() -> "tokens".equals(state("d")), 3000);
        assertArrayEquals(new int[] {2, 3, 0, 1}, core.tokensNeeded("d", "emma", 2, 10));
        tokens("d", 0, 4);
        await(() -> "voice".equals(state("d")), 3000);
        synth.voiceMissing = false;
        core.resume("d");
        await(() -> "done".equals(state("d")), 5000);
    }

    @Test
    public void changedTextDiscardsOldAudioAndRemoveDeletesIt() throws Exception {
        core.startJob("d", "emma", "Doc", 3, "fp1", null, false, 0);
        tokens("d", 0, 3);
        core.start();
        await(() -> "done".equals(state("d")), 5000);
        core.startJob("d", "emma", "Doc", 3, "fp2", null, false, 0); // the document's text changed
        assertEquals(0, core.statusOf("d").done);
        assertNull(core.getClip("d", "emma", 0));
        tokens("d", 0, 3);
        await(() -> "done".equals(state("d")), 5000);
        File audio = new File(root, "audio/d");
        assertTrue(audio.isDirectory());
        core.remove("d", true);
        assertFalse(audio.exists());
        assertNull(core.statusOf("d"));
    }

    @Test
    public void fallsBackToWavWhenTheEncoderFails() throws Exception {
        core.shutdown();
        PrepCore.Encoder broken = (pcm, rate) -> { throw new IllegalStateException("no codec"); };
        core = new PrepCore(root, synth, broken, device, events);
        core.startJob("d", "emma", "Doc", 2, "fp", null, false, 0);
        tokens("d", 0, 2);
        core.start();
        await(() -> "done".equals(state("d")), 5000);
        File f = core.getClip("d", "emma", 0).clip.file;
        assertTrue(f.getName().endsWith(".wav"));
        assertEquals(44 + 2400 * 2, f.length());
    }

    @Test
    public void aSentenceThatKillsTheAppTwiceIsSkipped() throws Exception {
        core.startJob("d", "emma", "Doc", 4, "fp", null, false, 0);
        tokens("d", 0, 4);
        core.shutdown();
        // The app died twice while speaking sentence 1 (the note it leaves behind is still there).
        File note = new File(root, "prep/inflight.tsv");
        java.nio.file.Files.write(note.toPath(), "d\t1\t0".getBytes(java.nio.charset.StandardCharsets.UTF_8));
        core = newCore(); // first restart: remembers one death, will try once more
        assertFalse(core.getClip("d", "emma", 1) != null);
        core.shutdown();
        core = newCore(); // second restart with the note still there: give up on that sentence
        assertNull(core.getClip("d", "emma", 1).clip.file);
        assertFalse(note.exists());
        core.start();
        await(() -> "done".equals(state("d")), 5000);
        assertFalse(synth.spoken.contains(1));
        assertEquals(3, synth.spoken.size());
    }

    @Test
    public void theNoteIsRemovedAfterEachSentence() throws Exception {
        core.startJob("d", "emma", "Doc", 2, "fp", null, false, 0);
        tokens("d", 0, 2);
        core.start();
        await(() -> "done".equals(state("d")), 5000);
        assertFalse(new File(root, "prep/inflight.tsv").exists());
    }

    @Test
    public void replacingAJobWhileASentenceIsBeingMadeDoesNotDisturbTheNewJob() throws Exception {
        synth.delayMs = 120;
        for (int round = 0; round < 6; round++) {
            String fp = "fp" + round;
            core.startJob("d", "emma", "Doc", 3, fp, null, false, 0);
            tokens("d", 0, 3);
            core.start();
            // Replace the job (its text "changed") while a sentence is in the making.
            final int before = synth.spoken.size();
            await(() -> synth.spoken.size() > before, 5000);
            Thread.sleep(40 + round * 15);
        }
        core.startJob("d", "emma", "Doc", 3, "final", null, false, 0);
        tokens("d", 0, 3);
        await(() -> "done".equals(state("d")), 8000);
        for (int k = 0; k < 3; k++) assertNotNull(core.getClip("d", "emma", k).clip.file);
    }

    @Test
    public void changedWordingRemakesOnlyThoseSentences() throws Exception {
        core.startJob("d", "emma", "Doc", 6, "fp", null, new int[0], new String[0], false, 0);
        tokens("d", 0, 6);
        core.start();
        await(() -> "done".equals(state("d")), 5000);
        assertEquals("", core.getClip("d", "emma", 2).key);
        synth.spoken.clear();

        // A name in sentence 2 is to be pronounced differently and a citation leaves sentence 4.
        PrepCore.Status st = core.startJob("d", "emma", "Doc", 6, "fp", null, new int[] {2, 4}, new String[] {"11112222", "33334444"}, false, 0);
        assertEquals(4, st.done);
        assertNull(core.getClip("d", "emma", 2));
        assertArrayEquals(new int[] {2, 4}, core.tokensNeeded("d", "emma", 0, 10));
        core.addTokens("d", "emma", new int[] {2, 4}, new long[][] {{0, 102, 0}, {0, 104, 0}}, new String[] {"two", "four"},
            new String[] {"11112222", "33334444"});
        await(() -> "done".equals(state("d")), 5000);
        List<Integer> made = new ArrayList<>(synth.spoken);
        Collections.sort(made);
        assertEquals(List.of(102, 104), made);
        PrepCore.ClipResult r = core.getClip("d", "emma", 2);
        assertEquals("11112222", r.key);
        assertEquals("two", r.phonemes);
        assertNotNull(r.clip.file);
        assertEquals("", core.getClip("d", "emma", 3).key);

        // Opening the document again with the same wishes changes nothing.
        synth.spoken.clear();
        st = core.startJob("d", "emma", "Doc", 6, "fp", null, new int[] {2, 4}, new String[] {"11112222", "33334444"}, false, 0);
        assertEquals(6, st.done);
        Thread.sleep(100);
        assertTrue(synth.spoken.isEmpty());
    }

    @Test
    public void audioMadeFromOutdatedWordingIsNotStored() throws Exception {
        synth.delayMs = 300;
        core.startJob("d", "emma", "Doc", 1, "fp", null, new int[0], new String[0], false, 0);
        tokens("d", 0, 1);
        core.start();
        // While sentence 0 is being made, its wording changes.
        Thread.sleep(100);
        core.startJob("d", "emma", "Doc", 1, "fp", null, new int[] {0}, new String[] {"aaaabbbb"}, false, 0);
        core.addTokens("d", "emma", new int[] {0}, new long[][] {{0, 77, 0}}, new String[] {"new"}, new String[] {"aaaabbbb"});
        await(() -> "done".equals(state("d")), 5000);
        PrepCore.ClipResult r = core.getClip("d", "emma", 0);
        assertEquals("aaaabbbb", r.key);
        assertEquals("new", r.phonemes);
        assertTrue(synth.spoken.contains(77));
    }

    // ----- two engines side by side (fast effort) -----

    private PrepCore twoEngines(FakeSynth a, FakeSynth b) {
        PrepCore.Encoder enc = (pcm, rate) -> new PrepCore.Encoded(new byte[] {1, 2, 3, 4}, "ogg");
        core.shutdown();
        core = new PrepCore(root, new PrepCore.Synth[] {a, b}, enc, device, events);
        return core;
    }

    @Test
    public void fastEffortMakesSentencesOnTwoEnginesAtOnceAndNeverTwiceTheSame() throws Exception {
        FakeSynth second = new FakeSynth();
        synth.delayMs = 15;
        second.delayMs = 15;
        PrepCore c = twoEngines(synth, second);
        c.setEffort(PrepCore.Effort.FAST, false);
        c.startJob("d", "emma", "Doc", 60, "fp", null, false, 0);
        c.addTokens("d", "emma", range(0, 60), ids(0, 60), phonemes(0, 60));
        c.start();
        await(() -> "done".equals(state("d")), 10000);
        assertFalse("the first engine worked", synth.spoken.isEmpty());
        assertFalse("the second engine worked", second.spoken.isEmpty());
        List<Integer> all = new ArrayList<>(synth.spoken);
        all.addAll(second.spoken);
        assertEquals("every sentence was made exactly once", 60, all.size());
        assertEquals(60, new java.util.HashSet<>(all).size());
        assertEquals(60, c.statusOf("d").done);
        // 8 cores: seven threads in all, three for each engine, waiting actively.
        assertEquals(List.of(3), new ArrayList<>(synth.loads.subList(0, 1)));
        assertEquals(List.of(3), new ArrayList<>(second.loads.subList(0, 1)));
        assertTrue(synth.spins.get(0) && second.spins.get(0));
    }

    @Test
    public void otherEffortsUseTheFirstEngineOnly() throws Exception {
        FakeSynth second = new FakeSynth();
        PrepCore c = twoEngines(synth, second);
        c.setEffort(PrepCore.Effort.BALANCED, false);
        c.startJob("d", "emma", "Doc", 20, "fp", null, false, 0);
        c.addTokens("d", "emma", range(0, 20), ids(0, 20), phonemes(0, 20));
        c.start();
        await(() -> "done".equals(state("d")), 10000);
        assertEquals(20, synth.spoken.size());
        assertTrue(second.spoken.isEmpty());
        assertTrue("no busy waiting at the balanced effort", synth.spins.stream().noneMatch(b -> b));
    }

    @Test
    public void aWarmTabletGoesBackToOneEngine() throws Exception {
        FakeSynth second = new FakeSynth();
        device.thermal = PrepCore.THERMAL_MODERATE;
        PrepCore c = twoEngines(synth, second);
        c.setEffort(PrepCore.Effort.FAST, false);
        c.startJob("d", "emma", "Doc", 12, "fp", null, false, 0);
        c.addTokens("d", "emma", range(0, 12), ids(0, 12), phonemes(0, 12));
        c.start();
        await(() -> "done".equals(state("d")), 20000);
        assertTrue(second.spoken.isEmpty());
        assertTrue("no busy waiting when warm", synth.spins.stream().noneMatch(b -> b));
    }

    @Test
    public void aWarmReadingKeepsItsEffectForAWhile() throws Exception {
        synth.delayMs = 30;
        core.warmHoldMs = 1500;
        core.startJob("d", "emma", "Doc", 40, "fp", null, false, 0);
        core.addTokens("d", "emma", range(0, 40), ids(0, 40), phonemes(0, 40));
        core.start();
        await(() -> synth.spoken.size() >= 2, 5000);
        assertEquals("balanced: 4 threads", Integer.valueOf(4), synth.loads.get(0));
        device.thermal = PrepCore.THERMAL_MODERATE;
        await(() -> synth.loads.size() >= 2, 5000);
        assertEquals("warm: gentle thread count", Integer.valueOf(2), synth.loads.get(1));
        device.thermal = 0; // cooler again at once: the engine is not reloaded straight away
        Thread.sleep(600);
        assertEquals(2, synth.loads.size());
        await(() -> synth.loads.size() >= 3, 5000); // after the hold it goes back to full speed
        assertEquals(Integer.valueOf(4), synth.loads.get(2));
        await(() -> "done".equals(state("d")), 20000);
    }

    @Test
    public void aDocumentCanBeMovedToTheFrontOfTheQueue() throws Exception {
        synth.delayMs = 40;
        core.startJob("a", "emma", "First", 30, "fp-a", null, false, 0);
        core.startJob("b", "emma", "Second", 6, "fp-b", null, false, 0);
        core.addTokens("a", "emma", range(0, 30), ids(0, 30), phonemes(0, 30));
        core.addTokens("b", "emma", range(0, 6), ids(0, 6), phonemes(0, 6));
        core.start();
        await(() -> synth.spoken.size() >= 2, 5000); // a is being made first
        core.prioritize("b");
        await(() -> "done".equals(state("b")), 10000);
        assertTrue("a is still waiting when b is done: " + core.statusOf("a").done, core.statusOf("a").done < 30);
        await(() -> "done".equals(state("a")), 20000);
    }

    @Test
    public void audioSurvivesTheTextBeingReadAgain() throws Exception {
        core.startJob("d", "emma", "Doc", 10, "fp-old", null, false, 0);
        tokens("d", 0, 10);
        core.start();
        await(() -> "done".equals(state("d")), 5000);
        int made = synth.spoken.size();
        assertEquals(10, made);
        // The text is read again: two new sentences come in at the front, old 3 changed its wording,
        // and old 9 is gone. New numbers 0,1 are new; 2..4 = old 0..2; 5 = changed; 6..10 = old 4..8.
        int[] map = {-1, -1, 0, 1, 2, -1, 4, 5, 6, 7, 8};
        int kept = core.remap("d", 10, "fp-old", 11, "fp-new", map);
        assertEquals(8, kept);
        // Doing it again (the app was closed before it knew it had finished) changes nothing.
        assertEquals(0, core.remap("d", 10, "fp-old", 11, "fp-new", map));
        // Audio made for some other text is left alone, not renumbered.
        assertEquals(0, core.remap("d", 99, "fp-other", 11, "fp-new", map));
        // The same job continues with the new numbering and nothing kept is made again.
        core.startJob("d", "emma", "Doc", 11, "fp-new", null, false, 0);
        PrepCore.ClipResult r = core.getClip("d", "emma", 2);
        assertNotNull(r);
        assertNotNull(r.clip.file);
        assertEquals("p0", r.phonemes); // new 2 is the old sentence 0
        assertNotNull(core.getClip("d", "emma", 10).clip.file); // old 8
        assertNull(core.getClip("d", "emma", 5)); // wording changed: to be made again
        assertNull(core.getClip("d", "emma", 0));
        tokens("d", 0, 2);
        tokens("d", 5, 6);
        await(() -> "done".equals(state("d")), 5000);
        assertEquals(made + 3, synth.spoken.size()); // only 0, 1 and 5 were made
        // And it still holds after the app starts again.
        core.shutdown();
        core = newCore();
        assertEquals(11, core.statusOf("d").done);
    }

    private static int[] range(int from, int to) {
        int[] r = new int[to - from];
        for (int k = 0; k < r.length; k++) r[k] = from + k;
        return r;
    }

    private static long[][] ids(int from, int to) {
        long[][] r = new long[to - from][];
        for (int k = 0; k < r.length; k++) r[k] = new long[] {0, from + k, 0};
        return r;
    }

    private static String[] phonemes(int from, int to) {
        String[] r = new String[to - from];
        for (int k = 0; k < r.length; k++) r[k] = "p" + (from + k);
        return r;
    }
}
