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
 * tokens.tsv   index TAB phoneme-ids(csv) TAB phonemes      (what to say)
 * meta.tsv     index TAB ext TAB samples TAB rate TAB durations(csv)
 * clips/N.ogg  the audio of sentence N
 * skip.txt     sentences that need no audio from here
 * </pre>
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
            boolean inHead = true;
            int c;
            while ((c = in.read()) >= 0) {
                pos++;
                if (c == '\n') {
                    try {
                        int i = Integer.parseInt(head.toString("US-ASCII"));
                        if (i >= 0 && i < total) {
                            at[i] = lineStart;
                            if (isMeta) done.set(i);
                        }
                    } catch (NumberFormatException ignored) {}
                    head.reset();
                    inHead = true;
                    lineStart = pos;
                    goodEnd = pos;
                } else if (inHead) {
                    if (c == '\t') inHead = false;
                    else if (head.size() < 12) head.write(c);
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
        if (i < 0 || i >= total || tokenAt[i] >= 0) return;
        if (tokensOut == null) tokensOut = new FileOutputStream(tokensFile, true);
        StringBuilder sb = new StringBuilder(ids.length * 4 + phonemes.length() + 16);
        sb.append(i).append('\t');
        for (int k = 0; k < ids.length; k++) {
            if (k > 0) sb.append(',');
            sb.append(ids[k]);
        }
        sb.append('\t').append(phonemes.replace('\t', ' ').replace('\n', ' ').replace('\r', ' ')).append('\n');
        long at = tokensFile.length();
        tokensOut.write(sb.toString().getBytes(StandardCharsets.UTF_8));
        tokenAt[i] = at;
        tokenCount++;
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
        String[] p = readLine(tokensFile, tokenAt[i]).split("\t", 3);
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
        if (total == 0) return -1;
        int start = Math.max(0, Math.min(total - 1, from));
        int n = Math.min(total, limit);
        for (int k = 0; k < n; k++) {
            int i = (start + k) % total;
            if (!done.get(i) && !skip.get(i) && tokenAt[i] >= 0) return i;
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

    public synchronized void close() {
        try {
            if (tokensOut != null) tokensOut.close();
            if (metaOut != null) metaOut.close();
        } catch (IOException ignored) {}
        tokensOut = null;
        metaOut = null;
    }

    public static void deleteRecursively(File f) {
        File[] kids = f.listFiles();
        if (kids != null) for (File k : kids) deleteRecursively(k);
        f.delete();
    }
}
