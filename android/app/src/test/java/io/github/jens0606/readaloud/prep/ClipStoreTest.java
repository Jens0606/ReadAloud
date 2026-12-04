package io.github.jens0606.readaloud.prep;

import static org.junit.Assert.*;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

public class ClipStoreTest {

    private File dir;

    @Before
    public void setUp() throws Exception {
        dir = Files.createTempDirectory("clipstore").toFile();
    }

    @After
    public void tearDown() {
        ClipStore.deleteRecursively(dir);
    }

    @Test
    public void storesTokensAndClipsAndSurvivesReopen() throws Exception {
        ClipStore s = new ClipStore(dir, 5);
        s.addTokens(0, new long[] {0, 50, 83, 0}, "hə");
        s.addTokens(2, new long[] {0, 61, 0}, "s ˈɛkənd");
        s.flushTokens();
        assertTrue(s.hasTokens(0));
        assertFalse(s.hasTokens(1));
        assertEquals(2, s.tokenCount());
        s.writeClip(0, new byte[] {1, 2, 3}, "ogg", 24000, 24000, "3,4,5");
        assertTrue(s.hasClip(0));
        assertEquals(1, s.doneCount());
        s.close();

        ClipStore r = new ClipStore(dir, 5);
        assertEquals(1, r.doneCount());
        assertEquals(2, r.tokenCount());
        ClipStore.Tokens t = r.readTokens(2);
        assertArrayEquals(new long[] {0, 61, 0}, t.ids);
        assertEquals("s ˈɛkənd", t.phonemes);
        ClipStore.Clip c = r.clip(0);
        assertEquals(24000, c.samples);
        assertEquals("3,4,5", c.durations);
        assertEquals(3, c.file.length());
        assertNull(r.clip(1));
        r.close();
    }

    @Test
    public void measuresTheSpaceAFolderTakes() throws Exception {
        assertEquals(0, ClipStore.sizeOf(new File(dir, "nothing here")));
        assertEquals(0, ClipStore.sizeOf(null));
        File sub = new File(new File(dir, "doc"), "voice");
        assertTrue(sub.mkdirs());
        try (FileOutputStream o = new FileOutputStream(new File(sub, "0.ogg"))) { o.write(new byte[1000]); }
        try (FileOutputStream o = new FileOutputStream(new File(sub, "1.ogg"))) { o.write(new byte[234]); }
        try (FileOutputStream o = new FileOutputStream(new File(dir, "top.bin"))) { o.write(new byte[5]); }
        assertEquals(1234, ClipStore.sizeOf(new File(dir, "doc")));
        assertEquals(1239, ClipStore.sizeOf(dir));
        assertEquals(5, ClipStore.sizeOf(new File(dir, "top.bin")));
    }

    @Test
    public void ignoresAndTrimsAHalfWrittenLastLine() throws Exception {
        ClipStore s = new ClipStore(dir, 4);
        s.addTokens(0, new long[] {0, 1, 0}, "a");
        s.addTokens(1, new long[] {0, 2, 0}, "b");
        s.writeClip(0, new byte[] {9}, "ogg", 100, 24000, "");
        s.close();
        // Simulate a crash in the middle of writing the next lines.
        try (FileOutputStream o = new FileOutputStream(new File(dir, "tokens.tsv"), true)) {
            o.write("2\t0,5".getBytes(StandardCharsets.UTF_8));
        }
        try (FileOutputStream o = new FileOutputStream(new File(dir, "meta.tsv"), true)) {
            o.write("1\togg\t10".getBytes(StandardCharsets.UTF_8));
        }
        ClipStore r = new ClipStore(dir, 4);
        assertEquals(2, r.tokenCount());
        assertFalse(r.hasTokens(2));
        assertTrue(r.hasClip(0));
        assertFalse(r.hasClip(1));
        // New lines are appended cleanly after the trimmed file.
        r.addTokens(2, new long[] {0, 7, 0}, "c");
        r.writeClip(1, new byte[] {8, 8}, "ogg", 200, 24000, "1");
        r.close();
        ClipStore again = new ClipStore(dir, 4);
        assertArrayEquals(new long[] {0, 7, 0}, again.readTokens(2).ids);
        assertEquals(200, again.clip(1).samples);
        again.close();
    }

    @Test
    public void choosesWorkInOrderFromTheReadingPosition() throws Exception {
        ClipStore s = new ClipStore(dir, 6);
        for (int i = 0; i < 6; i++) if (i != 4) s.addTokens(i, new long[] {0, i, 0}, "x");
        s.setSkip(new int[] {3});
        s.writeClip(2, new byte[] {1}, "ogg", 1, 24000, "");
        assertEquals(5, s.nextTodo(3, 6)); // 3 skipped, 4 has no tokens yet
        assertEquals(0, s.nextTodo(0, 6));
        assertArrayEquals(new int[] {4}, s.tokensNeeded(0, 10));
        assertTrue(s.isDone(3));
        assertFalse(s.complete());
        s.close();
    }

    @Test
    public void aMissingAudioFileIsPreparedAgain() throws Exception {
        ClipStore s = new ClipStore(dir, 2);
        s.addTokens(0, new long[] {0, 1, 0}, "a");
        s.writeClip(0, new byte[] {1}, "ogg", 1, 24000, "");
        assertTrue(new File(dir, "clips/0.ogg").delete());
        assertNull(s.clip(0));
        assertEquals(0, s.nextTodo(0, 2));
        s.close();
    }

    @Test
    public void recordsSentencesThatCannotBeSpoken() throws Exception {
        ClipStore s = new ClipStore(dir, 2);
        s.writeClip(1, null, "none", 0, 0, "");
        assertTrue(s.isDone(1));
        assertNull(s.clip(1).file);
        s.close();
    }

    @Test
    public void remembersWhichWordingASentenceWasMadeFor() throws Exception {
        ClipStore s = new ClipStore(dir, 4);
        s.addTokens(0, new long[] {0, 1, 0}, "a");
        s.addTokens(1, new long[] {0, 2, 0}, "b c", "1a2b3c4d");
        s.addTokens(2, new long[] {0, 0}, "", "-");
        s.flushTokens();
        assertEquals("", s.key(0));
        assertEquals("1a2b3c4d", s.key(1));
        assertEquals("-", s.key(2));
        assertEquals("", s.key(3));
        assertEquals("b c", s.readTokens(1).phonemes);
        s.close();
        ClipStore r = new ClipStore(dir, 4);
        assertEquals("", r.key(0));
        assertEquals("1a2b3c4d", r.key(1));
        assertEquals("b c", r.readTokens(1).phonemes);
        assertArrayEquals(new long[] {0, 2, 0}, r.readTokens(1).ids);
        assertEquals("-", r.key(2));
        r.close();
    }

    @Test
    public void onlySentencesWhoseWordingChangedAreMadeAgain() throws Exception {
        ClipStore s = new ClipStore(dir, 6);
        for (int i = 0; i < 5; i++) {
            s.addTokens(i, new long[] {0, i + 1, 0}, "p" + i, i == 1 ? "aaaa1111" : "");
            s.writeClip(i, new byte[] {(byte) i}, i == 3 ? "wav" : "ogg", 100 + i, 24000, "1");
        }
        long stamp0 = s.tokenStamp(0);
        long stamp2 = s.tokenStamp(2);
        // Nothing changed: nothing is touched.
        assertEquals(0, s.syncKeys(new int[] {1}, new String[] {"aaaa1111"}));
        assertEquals(5, s.doneCount());

        // 1 is now spoken as written, 2 and 3 get other wording, 4 is not spoken at all (kept for later).
        assertEquals(3, s.syncKeys(new int[] {2, 3, 4}, new String[] {"bbbb2222", "cccc3333", "-"}));
        assertTrue(s.hasClip(0));
        assertFalse(s.hasClip(1));
        assertFalse(s.hasClip(2));
        assertFalse(s.hasClip(3));
        assertTrue(s.hasClip(4));
        assertFalse(s.hasTokens(1));
        assertEquals(2, s.tokenCount());
        assertEquals(stamp0, s.tokenStamp(0));
        assertNotEquals(stamp2, s.tokenStamp(2));
        assertFalse(new File(dir, "clips/1.ogg").exists());
        assertFalse(new File(dir, "clips/3.wav").exists());
        assertTrue(new File(dir, "clips/0.ogg").exists());
        assertNull(s.clip(2));
        assertArrayEquals(new int[] {1, 2, 3, 5}, s.tokensNeeded(0, 10));

        // The new wording arrives and is made.
        s.addTokens(2, new long[] {0, 42, 0}, "new", "bbbb2222");
        s.flushTokens();
        assertNotEquals(stamp2, s.tokenStamp(2));
        assertEquals(2, s.nextTodo(0, 6));
        s.writeClip(2, new byte[] {7, 7}, "ogg", 222, 24000, "2");
        s.close();

        // All of it survives closing and opening.
        ClipStore r = new ClipStore(dir, 6);
        assertTrue(r.hasClip(0));
        assertFalse(r.hasClip(1));
        assertFalse(r.hasTokens(1));
        assertTrue(r.hasClip(2));
        assertEquals(222, r.clip(2).samples);
        assertEquals("bbbb2222", r.key(2));
        assertArrayEquals(new long[] {0, 42, 0}, r.readTokens(2).ids);
        assertFalse(r.hasClip(3));
        assertFalse(r.hasTokens(3));
        assertTrue(r.hasClip(4));
        assertEquals(3, r.tokenCount());
        assertEquals(3, r.doneCount());
        // Asked again with the same wishes: nothing more to do.
        assertEquals(0, r.syncKeys(new int[] {2, 3, 4}, new String[] {"bbbb2222", "cccc3333", "-"}));
        // Back to the sentence as written: only sentence 2 is made again.
        assertEquals(1, r.syncKeys(new int[0], new String[0]));
        assertFalse(r.hasClip(2));
        assertTrue(r.hasClip(4));
        r.close();
    }

    @Test
    public void aSentenceTakenBackHalfwayIsFoundAgain() throws Exception {
        ClipStore s = new ClipStore(dir, 2);
        s.addTokens(0, new long[] {0, 1, 0}, "a", "old00000");
        s.writeClip(0, new byte[] {1}, "ogg", 1, 24000, "");
        s.close();
        // The app stopped after the audio was taken back but before its tokens were.
        try (FileOutputStream o = new FileOutputStream(new File(dir, "meta.tsv"), true)) {
            o.write("0\t!\n".getBytes(StandardCharsets.UTF_8));
        }
        ClipStore r = new ClipStore(dir, 2);
        assertFalse(r.hasClip(0));
        assertTrue(r.hasTokens(0));
        assertEquals("old00000", r.key(0));
        assertEquals(1, r.syncKeys(new int[] {0}, new String[] {"new11111"}));
        assertFalse(r.hasTokens(0));
        assertArrayEquals(new int[] {0, 1}, r.tokensNeeded(0, 10));
        r.close();
    }
}
