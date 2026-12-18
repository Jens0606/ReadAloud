package io.github.jens0606.readaloud.prep;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.BitSet;

/**
 * The prepared speech of one document in one voice, kept as ordinary files:
 *
 * <pre>
 * tokens.tsv   index TAB phoneme-ids(csv) TAB phonemes [TAB key]   (what to say)
 * meta.tsv     index TAB ext TAB samples TAB rate TAB durations(csv)
 * clips/N.ogg  the audio of sentence N
 * skip.txt     sentences that need no audio from here
 * </pre>
 *
 * The key says which wording a sentence's tokens were made for: nothing when
 * it is spoken as written, otherwise a short fingerprint of what is said
 * instead (a citation left out, a name pronounced differently). When the
 * wanted key changes, that one sentence is made again: a line
 * {@code index TAB !} in either file takes back everything before it.
 *
 * Every finished sentence is written to disk and flushed straight away
 * (audio first, then its line in meta.tsv), so a crash or power cut loses at
 * most the sentence being worked on. Half-written lines are ignored and
 * trimmed when the store is opened again.
 */
public final class ClipStore {

    public static final class Tokens {
        public final long[] ids;
        public final String phonemes;

        Tokens(long[] ids, String phonemes) {
            this.ids = ids;
            this.phonemes = phonemes;
        }
    }

    public static final class Clip {
        public final File file; // null: nothing to play for this sentence
        public final int samples;
        public final int sampleRate;
        public final String durations; // csv, may be empty

        Clip(File file, int samples, int sampleRate, String durations) {
            this.file = file;
            this.samples = samples;
            this.sampleRate = sampleRate;
            this.durations = durations;
        }
    }

    public final File dir;
    public final int total;
    private final File tokensFile;
    private final File metaFile;
    private final File clipsDir;
    private final long[] tokenAt;
    private final long[] metaAt;
    private final String[] keyAt; // null: spoken as written
    private final BitSet done = new BitSet();
    private final BitSet skip = new BitSet();
    private int tokenCount;
    private FileOutputStream tokensOut;
    private FileOutputStream metaOut;

    public ClipStore(File dir, int total) throws IOException {
        this.dir = dir;
        this.total = Math.max(0, total);
        this.tokensFile = new File(dir, "tokens.tsv");
        this.metaFile = new File(dir, "meta.tsv");
        this.clipsDir = new File(dir, "clips");
        if (!clipsDir.isDirectory() && !clipsDir.mkdirs()) throw new IOException("Cannot create " + clipsDir);
        tokenAt = new long[this.total];
        metaAt = new long[this.total];
        keyAt = new String[this.total];
        Arrays.fill(tokenAt, -1);
        Arrays.fill(metaAt, -1);
        index(tokensFile, tokenAt, false);
        index(metaFile, metaAt, true);
        for (long o : tokenAt) if (o >= 0) tokenCount++;
        File sk = new File(dir, "skip.txt");
        if (sk.isFile()) {
            for (String s : new String(readAll(sk), StandardCharsets.US_ASCII).split(",")) {
                try {
                    int i = Integer.parseInt(s.trim());
                    if (i >= 0 && i < this.total) skip.set(i);
                } catch (NumberFormatException ignored) {}
            }
        }
    }

    static byte[] readAll(File f) throws IOException {
        try (FileInputStream in = new FileInputStream(f)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream((int) Math.max(32, f.length()));
            byte[] buf = new byte[1 << 16];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return out.toByteArray();
        }
    }

    /** Records where each complete line starts; cuts off a half-written last line. */
    private void index(File f, long[] at, boolean isMeta) throws IOException {
        if (!f.isFile()) return;
        long goodEnd = 0;
        try (BufferedInputStream in = new BufferedInputStream(new FileInputStream(f), 1 << 16)) {
            long pos = 0;
            long lineStart = 0;
            ByteArrayOutputStream head = new ByteArrayOutputStream(16);
            ByteArrayOutputStream key = new ByteArrayOutputStream(16);
            int tabs = 0;
            int second = -1; // the first byte of the second field
            int secondLength = 0;
            int c;
            while ((c = in.read()) >= 0) {
                pos++;
                if (c == '\n') {
                    try {
                        int i = Integer.parseInt(head.toString("US-ASCII"));
                        if (i >= 0 && i < total) {
                            if (tabs == 1 && secondLength == 1 && second == '!') {
                                // Taken back: this sentence is to be made again.
                                at[i] = -1;
                                if (isMeta) done.clear(i);
                                else keyAt[i] = null;
                            } else {
                                at[i] = lineStart;
                                if (isMeta) done.set(i);
                                else keyAt[i] = tabs >= 3 && key.size() > 0 ? key.toString("US-ASCII") : null;
                            }
                        }
                    } catch (NumberFormatException ignored) {}
                    head.reset();
                    key.reset();
                    tabs = 0;
                    second = -1;
                    secondLength = 0;
                    lineStart = pos;
                    goodEnd = pos;
                } else if (c == '\t') {
                    tabs++;
                } else if (tabs == 0) {
                    if (head.size() < 12) head.write(c);
                } else if (tabs == 1) {
                    if (secondLength == 0) second = c;
                    if (secondLength < 2) secondLength++;
                } else if (tabs == 3 && !isMeta) {
                    if (key.size() < 16) key.write(c);
                }
            }
        }
        if (goodEnd < f.length()) {
            try (RandomAccessFile raf = new RandomAccessFile(f, "rw")) {
                raf.setLength(goodEnd);
            }
        }
    }

    private static String readLine(File f, long at) throws IOException {
        try (RandomAccessFile raf = new RandomAccessFile(f, "r")) {
            raf.seek(at);
            ByteArrayOutputStream b = new ByteArrayOutputStream(512);
            byte[] buf = new byte[1024];
            int n;
            outer:
            while ((n = raf.read(buf)) > 0) {
                for (int i = 0; i < n; i++) {
                    if (buf[i] == '\n') {
                        b.write(buf, 0, i);
                        break outer;
                    }
                }
                b.write(buf, 0, n);
            }
            return b.toString("UTF-8");
        }
    }

    // ---------- tokens ----------

    public synchronized void addTokens(int i, long[] ids, String phonemes) throws IOException {
        addTokens(i, ids, phonemes, "");
    }

    /** {@code key}: which wording these tokens are for ("" = the sentence as written). */
    public synchronized void addTokens(int i, long[] ids, String phonemes, String key) throws IOException {
        if (i < 0 || i >= total || tokenAt[i] >= 0) return;
        key = cleanKey(key);
        if (tokensOut == null) tokensOut = new FileOutputStream(tokensFile, true);
        StringBuilder sb = new StringBuilder(ids.length * 4 + phonemes.length() + 16);
        sb.append(i).append('\t');
        for (int k = 0; k < ids.length; k++) {
            if (k > 0) sb.append(',');
            sb.append(ids[k]);
        }
        sb.append('\t').append(phonemes.replace('\t', ' ').replace('\n', ' ').replace('\r', ' '));
        if (!key.isEmpty()) sb.append('\t').append(key);
        sb.append('\n');
        long at = tokensFile.length();
        tokensOut.write(sb.toString().getBytes(StandardCharsets.UTF_8));
        tokenAt[i] = at;
        keyAt[i] = key.isEmpty() ? null : key;
        tokenCount++;
    }

    private static String cleanKey(String key) {
        if (key == null) return "";
        StringBuilder sb = new StringBuilder();
        for (int k = 0; k < key.length() && sb.length() < 16; k++) {
            char ch = key.charAt(k);
            if (ch > ' ' && ch < 127 && ch != '!') sb.append(ch);
        }
        return sb.toString();
    }

    /** The wording the stored tokens of sentence i were made for ("" = as written, or nothing stored). */
    public synchronized String key(int i) {
        return i < 0 || i >= total || keyAt[i] == null ? "" : keyAt[i];
    }

    /**
     * Changes whenever the tokens of sentence i are replaced, so that audio
     * made from tokens that have since been taken back is not stored.
     */
    public synchronized long tokenStamp(int i) {
        return i < 0 || i >= total ? -1 : tokenAt[i];
    }

    /**
     * Brings the store in line with how the sentences are to be spoken now.
     * {@code index[k]} is to be spoken with wording {@code keys[k]}; every
     * other sentence as written. A sentence whose tokens or audio were made
     * for other wording is forgotten, so that it is made again. The key "-"
     * means the sentence is not spoken at all: what is stored for it is kept
     * for the day it is spoken again.
     *
     * @return how many sentences will be made again
     */
    public synchronized int syncKeys(int[] index, String[] keys) throws IOException {
        String[] want = new String[total];
        if (index != null) {
            for (int k = 0; k < index.length; k++) {
                int i = index[k];
                if (i >= 0 && i < total) want[i] = keys != null && k < keys.length ? cleanKey(keys[k]) : "";
            }
        }
        int[] redo = new int[16];
        int n = 0;
        for (int i = 0; i < total; i++) {
            if (tokenAt[i] < 0 && metaAt[i] < 0) continue;
            String w = want[i] == null ? "" : want[i];
            if (w.equals("-") || w.equals(key(i))) continue;
            if (n == redo.length) redo = Arrays.copyOf(redo, n * 2);
            redo[n++] = i;
        }
        if (n == 0) return 0;
        // The audio goes first and its tokens last: if this is cut short, the
        // old tokens (with their old key) are still there and are found again.
        boolean metaChanged = false;
        for (int k = 0; k < n; k++) {
            int i = redo[k];
            if (metaAt[i] < 0) continue;
            if (metaOut == null) metaOut = new FileOutputStream(metaFile, true);
            metaOut.write((i + "\t!\n").getBytes(StandardCharsets.US_ASCII));
            metaAt[i] = -1;
            done.clear(i);
            metaChanged = true;
        }
        if (metaChanged) {
            metaOut.flush();
            metaOut.getFD().sync();
        }
        for (int k = 0; k < n; k++) {
            int i = redo[k];
            new File(clipsDir, i + ".ogg").delete();
            new File(clipsDir, i + ".wav").delete();
            if (tokenAt[i] < 0) continue;
            if (tokensOut == null) tokensOut = new FileOutputStream(tokensFile, true);
            tokensOut.write((i + "\t!\n").getBytes(StandardCharsets.US_ASCII));
            tokenAt[i] = -1;
            keyAt[i] = null;
            tokenCount--;
        }
        flushTokens();
        return n;
    }

    /** Makes sure the token lines written so far are safely on disk. */
    public synchronized void flushTokens() throws IOException {
        if (tokensOut != null) {
            tokensOut.flush();
            tokensOut.getFD().sync();
        }
    }

    public synchronized boolean hasTokens(int i) {
        return i >= 0 && i < total && tokenAt[i] >= 0;
    }

    public synchronized int tokenCount() {
        return tokenCount;
    }

    public synchronized Tokens readTokens(int i) throws IOException {
        if (!hasTokens(i)) return null;
        if (tokensOut != null) tokensOut.flush();
        String[] p = readLine(tokensFile, tokenAt[i]).split("\t", 4);
        if (p.length < 2) return null;
        String[] parts = p[1].isEmpty() ? new String[0] : p[1].split(",");
        long[] ids = new long[parts.length];
        for (int k = 0; k < parts.length; k++) ids[k] = Long.parseLong(parts[k]);
        return new Tokens(ids, p.length > 2 ? p[2] : "");
    }

    // ---------- clips ----------

    public synchronized void setSkip(int[] indices) throws IOException {
        skip.clear();
        StringBuilder sb = new StringBuilder();
        for (int i : indices) {
            if (i < 0 || i >= total) continue;
            skip.set(i);
            if (sb.length() > 0) sb.append(',');
            sb.append(i);
        }
        File tmp = new File(dir, "skip.txt.tmp");
        try (FileOutputStream o = new FileOutputStream(tmp)) {
            o.write(sb.toString().getBytes(StandardCharsets.US_ASCII));
            o.getFD().sync();
        }
        if (!tmp.renameTo(new File(dir, "skip.txt"))) throw new IOException("Cannot save skip list");
    }

    /** True when sentence i needs no (more) work here. */
    public synchronized boolean isDone(int i) {
        return i < 0 || i >= total || done.get(i) || skip.get(i);
    }

    public synchronized boolean hasClip(int i) {
        return i >= 0 && i < total && done.get(i);
    }

    /** Sentences finished (prepared here, or not needing audio from here). */
    public synchronized int doneCount() {
        BitSet b = (BitSet) done.clone();
        b.or(skip);
        return b.cardinality();
    }

    /** Next sentence at or after {@code from} (wrapping round) that can be prepared now, or -1. */
    public synchronized int nextTodo(int from, int limit) {
        return nextTodo(from, limit, i -> false);
    }

    /** As above, passing over the sentences {@code busy} says someone is already making. */
    public synchronized int nextTodo(int from, int limit, java.util.function.IntPredicate busy) {
        if (total == 0) return -1;
        int start = Math.max(0, Math.min(total - 1, from));
        int n = Math.min(total, limit);
        for (int k = 0; k < n; k++) {
            int i = (start + k) % total;
            if (!done.get(i) && !skip.get(i) && tokenAt[i] >= 0 && !busy.test(i)) return i;
        }
        return -1;
    }

    /** Sentences that still need tokens, nearest to {@code from} first (wrapping round). */
    public synchronized int[] tokensNeeded(int from, int max) {
        int[] out = new int[Math.max(0, max)];
        int n = 0;
        if (total == 0) return new int[0];
        int start = Math.max(0, Math.min(total - 1, from));
        for (int k = 0; k < total && n < out.length; k++) {
            int i = (start + k) % total;
            if (!done.get(i) && !skip.get(i) && tokenAt[i] < 0) out[n++] = i;
        }
        return Arrays.copyOf(out, n);
    }

    public synchronized boolean complete() {
        return doneCount() >= total;
    }

    /**
     * Saves one finished sentence. {@code data == null} records that the
     * sentence has no audio (it could not be spoken) so it is not retried forever.
     */
    public synchronized void writeClip(int i, byte[] data, String ext, int samples, int sampleRate, String durations) throws IOException {
        if (i < 0 || i >= total) return;
        if (data != null) {
            File tmp = new File(clipsDir, i + ".tmp");
            try (FileOutputStream o = new FileOutputStream(tmp)) {
                o.write(data);
                o.getFD().sync();
            }
            File dst = new File(clipsDir, i + "." + ext);
            if (!tmp.renameTo(dst)) {
                dst.delete();
                if (!tmp.renameTo(dst)) throw new IOException("Cannot save clip " + i);
            }
        }
        if (metaOut == null) metaOut = new FileOutputStream(metaFile, true);
        String line = i + "\t" + (data == null ? "none" : ext) + "\t" + samples + "\t" + sampleRate + "\t" + (durations == null ? "" : durations) + "\n";
        long at = metaFile.length();
        metaOut.write(line.getBytes(StandardCharsets.UTF_8));
        metaOut.flush();
        metaOut.getFD().sync();
        metaAt[i] = at;
        done.set(i);
    }

    /** The stored audio of sentence i, or null if it has not been prepared here. */
    public synchronized Clip clip(int i) throws IOException {
        if (i < 0 || i >= total || metaAt[i] < 0) return null;
        String[] p = readLine(metaFile, metaAt[i]).split("\t", 5);
        if (p.length < 4) return null;
        int samples = Integer.parseInt(p[2]);
        int rate = Integer.parseInt(p[3]);
        if ("none".equals(p[1])) return new Clip(null, 0, rate, "");
        File f = new File(clipsDir, i + "." + p[1]);
        if (!f.isFile() || f.length() == 0) {
            // The audio file is missing: forget the entry so it is made again.
            done.clear(i);
            metaAt[i] = -1;
            return null;
        }
        return new Clip(f, samples, rate, p.length > 4 ? p[4] : "");
    }

    // ---------- text that changed ----------

    /**
     * The document's sentences were numbered again (its text was read again).
     * Carries over everything stored for a sentence whose wording is the same
     * as before: {@code newToOld[j]} is the old number of new sentence j, or -1.
     * The store must not be open. The new store is built next to the old one
     * and swapped in at the end, so nothing is lost if this is cut short.
     *
     * @return how many sentences with audio were kept
     */
    public static int remap(File dir, int oldTotal, int newTotal, String info, int[] newToOld) throws IOException {
        File parent = dir.getParentFile();
        File fresh = new File(parent, dir.getName() + ".remap");
        File old = new File(parent, dir.getName() + ".old");
        deleteRecursively(fresh);
        deleteRecursively(old);
        if (!fresh.mkdirs() || !new File(fresh, "clips").mkdirs()) throw new IOException("Cannot create " + fresh);
        String[] tokenLines = lastLines(new File(dir, "tokens.tsv"), oldTotal);
        String[] metaLines = lastLines(new File(dir, "meta.tsv"), oldTotal);
        boolean[] used = new boolean[Math.max(0, oldTotal)];
        int kept = 0;
        try (FileOutputStream tok = new FileOutputStream(new File(fresh, "tokens.tsv"));
             FileOutputStream meta = new FileOutputStream(new File(fresh, "meta.tsv"))) {
            for (int j = 0; j < newTotal && j < newToOld.length; j++) {
                int i = newToOld[j];
                if (i < 0 || i >= oldTotal || used[i]) continue;
                String t = tokenLines[i];
                String m = metaLines[i];
                if (t == null && m == null) continue;
                String[] mp = m == null ? null : m.split("\t", 5);
                File src = null;
                if (mp != null && mp.length >= 4 && !"none".equals(mp[1])) {
                    src = new File(new File(dir, "clips"), i + "." + mp[1]);
                    if (!src.isFile() || src.length() == 0) { m = null; mp = null; }
                }
                if (t == null && m == null) continue;
                used[i] = true;
                if (t != null) tok.write((j + t.substring(t.indexOf('\t')) + "\n").getBytes(StandardCharsets.UTF_8));
                if (m != null) {
                    if (src != null) link(src, new File(new File(fresh, "clips"), j + "." + mp[1]));
                    meta.write((j + m.substring(m.indexOf('\t')) + "\n").getBytes(StandardCharsets.UTF_8));
                    kept++;
                }
            }
            tok.getFD().sync();
            meta.getFD().sync();
        }
        try (FileOutputStream o = new FileOutputStream(new File(fresh, "info.tsv"))) {
            o.write(info.getBytes(StandardCharsets.UTF_8));
            o.getFD().sync();
        }
        try (FileOutputStream o = new FileOutputStream(new File(fresh, "complete"))) {
            o.write('1');
            o.getFD().sync();
        }
        if (!swapIn(dir)) throw new IOException("Could not put the re-numbered audio in place");
        return kept;
    }

    /**
     * Puts a finished {@code .remap} store in place of the old one, and finishes a swap that was cut
     * short. Never throws away the only copy of a store.
     *
     * @return false when the swap could not be done (the old store is then still where it was)
     */
    public static boolean swapIn(File dir) {
        File parent = dir.getParentFile();
        File fresh = new File(parent, dir.getName() + ".remap");
        File old = new File(parent, dir.getName() + ".old");
        if (new File(fresh, "complete").isFile()) {
            if (dir.exists()) {
                deleteRecursively(old);
                if (!dir.renameTo(old)) return false;
            }
            if (!fresh.renameTo(dir)) {
                if (!dir.exists() && old.exists()) old.renameTo(dir);
                return false;
            }
            new File(dir, "complete").delete();
        } else {
            deleteRecursively(fresh);
            // cut short after the old store was moved aside, before the new one was ready: put it back
            if (!dir.exists() && old.exists()) old.renameTo(dir);
        }
        if (dir.exists()) deleteRecursively(old);
        return true;
    }

    private static void link(File from, File to) throws IOException {
        try {
            java.nio.file.Files.createLink(to.toPath(), from.toPath());
        } catch (IOException | UnsupportedOperationException | SecurityException e) {
            try (FileInputStream in = new FileInputStream(from); FileOutputStream out = new FileOutputStream(to)) {
                byte[] buf = new byte[1 << 16];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                out.getFD().sync();
            }
        }
    }

    /** The newest complete line stored for each sentence (tokens or meta); taken-back ones are null. */
    private static String[] lastLines(File f, int total) throws IOException {
        String[] out = new String[Math.max(0, total)];
        if (!f.isFile()) return out;
        String all = new String(readAll(f), StandardCharsets.UTF_8);
        int from = 0;
        while (from < all.length()) {
            int nl = all.indexOf('\n', from);
            if (nl < 0) break; // a half-written last line is ignored
            String line = all.substring(from, nl);
            from = nl + 1;
            int tab = line.indexOf('\t');
            if (tab <= 0) continue;
            try {
                int i = Integer.parseInt(line.substring(0, tab));
                if (i < 0 || i >= total) continue;
                out[i] = line.endsWith("\t!") && line.length() == tab + 2 ? null : line;
            } catch (NumberFormatException ignored) {}
        }
        return out;
    }

    public synchronized void close() {
        try {
            if (tokensOut != null) tokensOut.close();
            if (metaOut != null) metaOut.close();
        } catch (IOException ignored) {}
        tokensOut = null;
        metaOut = null;
    }

    /** The space a file or a whole folder takes, in bytes. */
    public static long sizeOf(File f) {
        if (f == null) return 0;
        File[] kids = f.listFiles();
        if (kids == null) return f.length();
        long n = 0;
        for (File k : kids) n += sizeOf(k);
        return n;
    }

    public static void deleteRecursively(File f) {
        File[] kids = f.listFiles();
        if (kids != null) for (File k : kids) deleteRecursively(k);
        f.delete();
    }
}
