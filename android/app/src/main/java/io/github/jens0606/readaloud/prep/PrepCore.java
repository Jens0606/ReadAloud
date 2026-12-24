package io.github.jens0606.readaloud.prep;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Prepares speech for documents in the background, one sentence at a time.
 *
 * <ul>
 *   <li>Jobs and everything prepared so far live on disk, so work continues
 *       where it stopped after the app is closed, killed or crashes.</li>
 *   <li>The sentence the reader is listening to (and the ones just after
 *       it) always comes first.</li>
 *   <li>How hard the tablet works follows the chosen effort, and is reduced
 *       or paused automatically when the tablet is warm or the battery is low.</li>
 * </ul>
 *
 * This class has no Android dependencies so it can be unit tested on a PC.
 */
public final class PrepCore {

    // ---------- what the core needs from the outside ----------

    public static final class Audio {
        public final float[] pcm;
        public final int sampleRate;
        /** per-token durations as csv, or "" */
        public final String durations;

        public Audio(float[] pcm, int sampleRate, String durations) {
            this.pcm = pcm;
            this.sampleRate = sampleRate;
            this.durations = durations == null ? "" : durations;
        }
    }

    public static final class VoiceMissingException extends Exception {
        private static final long serialVersionUID = 1L;

        public VoiceMissingException(String m) {
            super(m);
        }
    }

    public interface Synth {
        /** (Re)loads the voice model to run on this many threads. */
        void load(int threads) throws Exception;

        /** As {@link #load(int)}; {@code spin}: idle threads wait actively (faster, but hotter). */
        default void load(int threads, boolean spin) throws Exception {
            load(threads);
        }

        Audio synth(long[] ids, String voice) throws Exception;

        void close();
    }

    public static final class Encoded {
        public final byte[] data;
        public final String ext;

        public Encoded(byte[] data, String ext) {
            this.data = data;
            this.ext = ext;
        }
    }

    public interface Encoder {
        Encoded encode(short[] pcm, int sampleRate) throws Exception;
    }

    public interface Device {
        int cores();

        /** Android thermal status: 0 none, 1 light, 2 moderate, 3 severe, 4 critical… */
        int thermal();

        boolean charging();

        /** 0–100, or -1 if unknown */
        int battery();
    }

    public interface Listener {
        void onStatus(Status s);

        void onClip(String doc, String voice, int index);

        /**
         * @param working a sentence is being prepared right now
         * @param waiting paused for a reason that ends by itself (heat, battery, charger)
         */
        void onActivity(boolean working, boolean waiting);
    }

    public enum Effort {
        GENTLE, BALANCED, FAST;

        public static Effort parse(String s) {
            if ("gentle".equalsIgnoreCase(s)) return GENTLE;
            if ("fast".equalsIgnoreCase(s)) return FAST;
            return BALANCED;
        }
    }

    public static final class Status {
        public String doc;
        public String voice;
        public String title;
        public int done;
        public int total;
        /** running, queued, paused, tokens, voice, hot, battery, charger, done, error */
        public String state;
        /** seconds, or -1 */
        public long eta = -1;
        public String message = "";
        /** seconds of work per second of speech; 0 if unknown */
        public double rtf;
        public int threads;
        /** Android thermal status of the tablet (0 cool … 4 critical) */
        public int thermal;
        /** gentle, balanced or fast */
        public String effort = "";
        /** percent of the last minute the voice engine was busy making sound (-1: not known yet) */
        public int busy = -1;
        /** voice engines making a sentence now */
        public int engines;
    }

    private static final class Job {
        String doc;
        String voice;
        String title = "";
        int total;
        String fingerprint = "";
        boolean paused;
        int focus;
        String error = "";
        /** Every sentence is known to be stored: the store need not be opened to say so. */
        boolean knownComplete;
    }

    private static final class Plan {
        Job job;
        int index = -1;
        int threads;
        boolean spin;
        double rest;
        boolean live;
        String blocked;
        boolean wantsTokens;
        long waitMs = 5000;
    }

    public static final int THERMAL_MODERATE = 2;
    public static final int THERMAL_SEVERE = 3;
    public static final int THERMAL_CRITICAL = 4;
    private static final long LIVE_MS = 20_000;
    private static final int LIVE_AHEAD = 40;
    private static final int LOW_BATTERY = 15;
    /** How long a warm reading keeps its effect after the tablet reports cooler again (package-visible for tests). */
    long warmHoldMs = 180_000;
    private long warmUntil;

    private final File root;
    /** One voice engine, and the thread that uses it. With the fast effort two of them work side by side. */
    private static final class Worker {
        final int id;
        final Synth synth;
        /** threads * 2 + (spinning ? 1 : 0) of the loaded model; 0 = not loaded */
        int loaded;
        /** the document this worker is making a sentence of, or null */
        String doc;
        Thread thread;

        Worker(int id, Synth synth) {
            this.id = id;
            this.synth = synth;
        }

        int threads() {
            return loaded >> 1;
        }
    }

    private final Worker[] workers;
    /** "doc#sentence" of every sentence being made right now, so two workers never make the same one. */
    private final Set<String> inFlight = new HashSet<>();
    private final Encoder encoder;
    private final Device device;
    private final Listener listener;
    private final LinkedHashMap<String, Job> jobs = new LinkedHashMap<>();
    /** Open stores, least recently used first. */
    private final LinkedHashMap<String, ClipStore> stores = new LinkedHashMap<>(16, 0.75f, true);
    private final Map<String, String> storeInfo = new HashMap<>();
    private final Map<String, Integer> failures = new HashMap<>();

    private Effort effort = Effort.BALANCED;
    private boolean onlyCharging;
    private String liveDoc;
    private int liveIndex;
    private long liveAt;
    private volatile boolean running;
    private double emaMs;
    private long winStart = System.currentTimeMillis();
    private long winBusy;
    private int busyPct = -1;
    private double rtf;
    private int encoderFailures;
    private long lastStatusAt;
    private boolean lastWorking;
    private boolean lastWaiting;
    private boolean activityKnown;
    /** Sentences that were being made when the app died, with how many times that happened. */
    private final Map<String, Integer> crashed = new HashMap<>();

    public PrepCore(File root, Synth synth, Encoder encoder, Device device, Listener listener) {
        this(root, new Synth[] {synth}, encoder, device, listener);
    }

    /** The first engine always works; the others only join in with the fast effort. */
    public PrepCore(File root, Synth[] synths, Encoder encoder, Device device, Listener listener) {
        this.root = root;
        this.workers = new Worker[synths.length];
        for (int k = 0; k < synths.length; k++) workers[k] = new Worker(k, synths[k]);
        this.encoder = encoder;
        this.device = device;
        this.listener = listener;
        loadJobs();
        checkInflight();
    }

    // ---------- lifecycle ----------

    public synchronized void start() {
        if (running) return;
        running = true;
        for (Worker w : workers) {
            Thread t = new Thread(() -> loop(w), w.id == 0 ? "readaloud-prep" : "readaloud-prep-" + w.id);
            t.setPriority(Thread.MIN_PRIORITY + 1);
            t.setDaemon(true);
            w.thread = t;
            t.start();
        }
    }

    public void shutdown() {
        List<Thread> threads = new ArrayList<>();
        synchronized (this) {
            running = false;
            for (Worker w : workers) {
                if (w.thread != null) threads.add(w.thread);
                w.thread = null;
            }
            notifyAll();
        }
        for (Thread t : threads) {
            try {
                t.join(30_000);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
        }
        synchronized (this) {
            for (ClipStore s : stores.values()) s.close();
            stores.clear();
            storeInfo.clear();
        }
    }

    // ---------- jobs on disk ----------

    // ----- protection against a sentence that crashes the voice engine -----
    // Before a sentence is spoken its number is noted in a small file, and
    // the note is removed afterwards. If the app starts and finds a note,
    // the app died during that sentence; if that happens twice for the same
    // sentence it is skipped, so one bad sentence cannot cause a crash loop.

    private File inflightFile(int worker) {
        return new File(new File(root, "prep"), worker == 0 ? "inflight.tsv" : "inflight-" + worker + ".tsv");
    }

    private void checkInflight() {
        for (int k = 0; k < Math.max(workers.length, 2); k++) checkInflight(k);
    }

    private void checkInflight(int worker) {
        File f = inflightFile(worker);
        if (!f.isFile()) return;
        try {
            String[] p = new String(ClipStore.readAll(f), StandardCharsets.UTF_8).trim().split("\t");
            if (p.length < 3) {
                f.delete();
                return;
            }
            String doc = p[0];
            int index = Integer.parseInt(p[1]);
            int deaths = Integer.parseInt(p[2]) + 1;
            Job j = jobs.get(doc);
            if (j == null) {
                f.delete();
            } else if (deaths >= 2) {
                store(j).writeClip(index, null, "none", 0, 0, "");
                f.delete();
            } else {
                writeInflight(worker, doc, index, deaths);
                crashed.put(doc + "#" + index, deaths);
            }
        } catch (Exception e) {
            f.delete();
        }
    }

    private void writeInflight(int worker, String doc, int index, int deaths) {
        try {
            File f = inflightFile(worker);
            f.getParentFile().mkdirs();
            try (FileOutputStream o = new FileOutputStream(f)) {
                o.write((clean(doc) + "\t" + index + "\t" + deaths).getBytes(StandardCharsets.UTF_8));
            }
        } catch (IOException ignored) {}
    }

    private File jobsFile() {
        return new File(new File(root, "prep"), "jobs.tsv");
    }

    private File storeDir(String doc, String voice) {
        return new File(new File(new File(root, "audio"), safe(doc)), safe(voice));
    }

    private static String safe(String s) {
        return s.replaceAll("[^A-Za-z0-9_.-]", "_");
    }

    private static String clean(String s) {
        return s == null ? "" : s.replace('\t', ' ').replace('\n', ' ').replace('\r', ' ');
    }

    private void loadJobs() {
        File f = jobsFile();
        if (!f.isFile()) return;
        try {
            for (String line : new String(ClipStore.readAll(f), StandardCharsets.UTF_8).split("\n")) {
                String[] p = line.split("\t", -1);
                if (p.length < 7) continue;
                Job j = new Job();
                j.doc = p[0];
                j.voice = p[1];
                j.total = Integer.parseInt(p[2]);
                j.paused = "1".equals(p[3]);
                j.focus = Integer.parseInt(p[4]);
                j.fingerprint = p[5];
                j.title = p[6];
                jobs.put(j.doc, j);
            }
        } catch (Exception e) {
            // A damaged job list only means jobs must be started again; audio is kept.
        }
    }

    private void saveJobs() {
        StringBuilder sb = new StringBuilder();
        for (Job j : jobs.values()) {
            sb.append(clean(j.doc)).append('\t').append(clean(j.voice)).append('\t').append(j.total).append('\t')
                .append(j.paused ? 1 : 0).append('\t').append(j.focus).append('\t').append(clean(j.fingerprint)).append('\t')
                .append(clean(j.title)).append('\n');
        }
        File f = jobsFile();
        File tmp = new File(f.getParentFile(), "jobs.tsv.tmp");
        try {
            f.getParentFile().mkdirs();
            try (FileOutputStream o = new FileOutputStream(tmp)) {
                o.write(sb.toString().getBytes(StandardCharsets.UTF_8));
                o.getFD().sync();
            }
            if (!tmp.renameTo(f)) {
                f.delete();
                tmp.renameTo(f);
            }
        } catch (IOException ignored) {}
    }

    /** Opens (and caches) the store of a document's voice; wipes it if the text changed. */
    private ClipStore store(String doc, String voice, int total, String fingerprint) throws IOException {
        String key = doc + "/" + voice;
        ClipStore s = stores.get(key);
        String want = total + "\t" + clean(fingerprint);
        if (s != null) {
            // Reuse the open store unless it was opened for different text.
            if (fingerprint == null || want.equals(storeInfo.get(key))) return s;
            s.close();
            stores.remove(key);
            storeInfo.remove(key);
        }
        File dir = storeDir(doc, voice);
        ClipStore.swapIn(dir);
        File info = new File(dir, "info.tsv");
        if (info.isFile()) {
            String have = new String(ClipStore.readAll(info), StandardCharsets.UTF_8).trim();
            if (fingerprint == null) {
                // Opened without a job: trust what is stored.
                want = have;
                total = Integer.parseInt(have.split("\t", -1)[0]);
            } else if (!have.equals(want.trim())) {
                ClipStore.deleteRecursively(dir); // the text changed: old audio no longer fits
            }
        } else if (fingerprint == null) {
            return null;
        }
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("Cannot create " + dir);
        if (!info.isFile()) {
            try (FileOutputStream o = new FileOutputStream(info)) {
                o.write(want.getBytes(StandardCharsets.UTF_8));
                o.getFD().sync();
            }
        }
        s = new ClipStore(dir, total);
        stores.put(key, s);
        storeInfo.put(key, want);
        if (stores.size() > 8) {
            // Close the one not used for longest, but never one a sentence is being made for.
            for (String k : new ArrayList<>(stores.keySet())) {
                if (k.equals(key) || inUse(k)) continue;
                stores.remove(k).close();
                storeInfo.remove(k);
                break;
            }
        }
        return s;
    }

    /** True while a sentence of the store's document is being made. */
    private boolean inUse(String storeKey) {
        String doc = storeKey.substring(0, storeKey.lastIndexOf('/')) + "#";
        for (String f : inFlight) if (f.startsWith(doc)) return true;
        return false;
    }

    /** True while this is still the job for its document (not replaced or removed). */
    private boolean current(Job j) {
        return jobs.get(j.doc) == j;
    }

    private ClipStore store(Job j) throws IOException {
        return store(j.doc, j.voice, j.total, j.fingerprint);
    }

    // ---------- API ----------

    /**
     * Creates the job for a document (or updates it). {@code paused} only
     * applies to a new job; an existing one is resumed when {@code paused} is false.
     */
    public synchronized Status startJob(String doc, String voice, String title, int total, String fingerprint,
                                        int[] skip, boolean paused, int focus) throws IOException {
        return startJob(doc, voice, title, total, fingerprint, skip, null, null, paused, focus);
    }

    /**
     * As above. {@code keyIndex}/{@code keys} list the sentences that are not
     * spoken as written, with a fingerprint of what is said instead; audio
     * that was made for other wording is made again. Null: leave as it is.
     */
    public synchronized Status startJob(String doc, String voice, String title, int total, String fingerprint,
                                        int[] skip, int[] keyIndex, String[] keys, boolean paused, int focus) throws IOException {
        Job j = jobs.get(doc);
        if (j == null || !j.voice.equals(voice) || j.total != total || !j.fingerprint.equals(clean(fingerprint))) {
            Job n = new Job();
            n.doc = doc;
            n.voice = voice;
            n.total = total;
            n.fingerprint = clean(fingerprint);
            // A book that was being prepared in full stays so when the voice or text changes.
            n.paused = j != null ? j.paused && paused : paused;
            jobs.remove(doc);
            jobs.put(doc, n);
            j = n;
        } else if (!paused) {
            j.paused = false;
        }
        j.title = clean(title);
        j.focus = Math.max(0, Math.min(Math.max(0, total - 1), focus));
        j.error = "";
        j.knownComplete = false;
        ClipStore s = store(j);
        if (skip != null) s.setSkip(skip);
        if (keyIndex != null && s.syncKeys(keyIndex, keys) > 0) {
            // say afresh how far this job is
            for (Worker w : workers) if (j.doc.equals(w.doc)) w.doc = null;
        }
        saveJobs();
        notifyAll();
        return status(j);
    }

    public synchronized void addTokens(String doc, String voice, int[] index, long[][] ids, String[] phonemes) throws IOException {
        addTokens(doc, voice, index, ids, phonemes, null);
    }

    /** {@code keys[k]}: the wording the tokens of sentence {@code index[k]} are for (null or "": as written). */
    public synchronized void addTokens(String doc, String voice, int[] index, long[][] ids, String[] phonemes, String[] keys) throws IOException {
        Job j = jobs.get(doc);
        if (j == null || !j.voice.equals(voice)) return;
        ClipStore s = store(j);
        for (int k = 0; k < index.length; k++) s.addTokens(index[k], ids[k], phonemes[k], keys == null ? "" : keys[k]);
        s.flushTokens();
        notifyAll();
    }

    public synchronized int[] tokensNeeded(String doc, String voice, int from, int max) throws IOException {
        Job j = jobs.get(doc);
        if (j == null || !j.voice.equals(voice)) return new int[0];
        return store(j).tokensNeeded(from, max);
    }

    public synchronized void pause(String doc) {
        Job j = jobs.get(doc);
        if (j == null) return;
        j.paused = true;
        saveJobs();
        notifyAll();
        emit(status(j));
    }

    /** Puts a document's job at the front of the queue: it is prepared next, ahead of the others. */
    public synchronized void prioritize(String doc) {
        Job j = jobs.get(doc);
        if (j == null) return;
        LinkedHashMap<String, Job> rest = new LinkedHashMap<>(jobs);
        rest.remove(doc);
        jobs.clear();
        jobs.put(doc, j);
        jobs.putAll(rest);
        j.paused = false;
        j.error = "";
        saveJobs();
        notifyAll();
        emitAll();
    }

    public synchronized void resume(String doc) {
        Job j = jobs.get(doc);
        if (j == null) return;
        j.paused = false;
        j.error = "";
        saveJobs();
        notifyAll();
        emit(status(j));
    }

    /**
     * The document's text was read again and its sentences numbered afresh:
     * keeps the audio of every sentence that still reads the same, in every
     * voice, and points the document's job at the new numbering.
     * {@code newToOld[j]} is the old number of new sentence j (-1: none).
     *
     * @return how many sentences kept their audio
     */
    public synchronized int remap(String doc, int oldTotal, String oldFingerprint, int newTotal, String fingerprint, int[] newToOld) throws IOException {
        List<String> open = new ArrayList<>();
        for (String k : stores.keySet()) if (k.startsWith(doc + "/")) open.add(k);
        for (String k : open) {
            stores.remove(k).close();
            storeInfo.remove(k);
        }
        int kept = 0;
        File docDir = new File(new File(root, "audio"), safe(doc));
        String oldInfo = oldTotal + "\t" + clean(oldFingerprint);
        String info = newTotal + "\t" + clean(fingerprint);
        File[] entries = docDir.listFiles();
        if (entries != null) {
            // names of voice folders, including ones left half-swapped by a crash
            java.util.TreeSet<String> names = new java.util.TreeSet<>();
            for (File v : entries) {
                String n = v.getName();
                if (n.endsWith(".remap")) n = n.substring(0, n.length() - 6);
                else if (n.endsWith(".old")) n = n.substring(0, n.length() - 4);
                names.add(n);
            }
            for (String n : names) {
                File v = new File(docDir, n);
                ClipStore.swapIn(v);
                File infoFile = new File(v, "info.tsv");
                if (!v.isDirectory() || !infoFile.isFile()) continue;
                String have = new String(ClipStore.readAll(infoFile), StandardCharsets.UTF_8).trim();
                if (have.equals(info.trim())) continue; // already done (this was run before)
                if (!have.equals(oldInfo.trim())) continue; // made for some other text: not ours to renumber
                kept = Math.max(kept, ClipStore.remap(v, oldTotal, newTotal, info, newToOld));
            }
        }
        failures.keySet().removeIf(k -> k.startsWith(doc + "#"));
        crashed.keySet().removeIf(k -> k.startsWith(doc + "#"));
        Job j = jobs.get(doc);
        if (j != null && (j.total == newTotal && j.fingerprint.equals(clean(fingerprint)) || j.total == oldTotal && j.fingerprint.equals(clean(oldFingerprint)))) {
            Job n = new Job();
            n.doc = j.doc;
            n.voice = j.voice;
            n.title = j.title;
            n.total = newTotal;
            n.fingerprint = clean(fingerprint);
            n.paused = j.paused;
            n.focus = Math.max(0, Math.min(Math.max(0, newTotal - 1), j.focus));
            jobs.put(doc, n);
            saveJobs();
        }
        notifyAll();
        return kept;
    }

    /** Forgets a document's job and, if asked, deletes all audio prepared for it. */
    public synchronized void remove(String doc, boolean deleteAudio) {
        jobs.remove(doc);
        if (doc.equals(liveDoc)) liveDoc = null;
        saveJobs();
        if (deleteAudio) {
            List<String> keys = new ArrayList<>(stores.keySet());
            for (String k : keys) {
                if (k.startsWith(doc + "/")) {
                    stores.remove(k).close();
                    storeInfo.remove(k);
                }
            }
            ClipStore.deleteRecursively(new File(new File(root, "audio"), safe(doc)));
        }
        notifyAll();
    }

    public synchronized void setEffort(Effort e, boolean onlyWhileCharging) {
        effort = e;
        onlyCharging = onlyWhileCharging;
        notifyAll();
    }

    /** The reader is at this sentence (called while reading aloud). */
    public synchronized void live(String doc, String voice, int index) {
        Job j = jobs.get(doc);
        if (j == null || !j.voice.equals(voice)) return;
        liveDoc = doc;
        liveIndex = Math.max(0, index);
        liveAt = System.currentTimeMillis();
        if (j.focus != liveIndex) j.focus = liveIndex;
        notifyAll();
    }

    public synchronized void endLive() {
        liveDoc = null;
        saveJobs(); // remembers the focus
        notifyAll();
    }

    /** Device conditions changed (charger, temperature): re-check now. */
    public synchronized void poke() {
        notifyAll();
    }

    public static final class ClipResult {
        public ClipStore.Clip clip;
        public String phonemes = "";
        /** the wording the audio was made for ("" = the sentence as written) */
        public String key = "";
    }

    /** Stored audio for a sentence; null if it has not been prepared yet. */
    public synchronized ClipResult getClip(String doc, String voice, int index) throws IOException {
        Job j = jobs.get(doc);
        ClipStore s = j != null && j.voice.equals(voice) ? store(j) : store(doc, voice, 0, null);
        if (s == null) return null;
        ClipStore.Clip c = s.clip(index);
        if (c == null) return null;
        ClipResult r = new ClipResult();
        r.clip = c;
        ClipStore.Tokens t = s.readTokens(index);
        if (t != null) r.phonemes = t.phonemes;
        r.key = s.key(index);
        return r;
    }

    /** The space the audio prepared for each document takes, in bytes, by document. */
    public Map<String, Long> audioUsage() {
        Map<String, Long> out = new HashMap<>();
        File[] docs = new File(root, "audio").listFiles();
        if (docs != null) for (File d : docs) if (d.isDirectory()) out.put(d.getName(), ClipStore.sizeOf(d));
        return out;
    }

    public synchronized List<Status> statuses() {
        List<Status> out = new ArrayList<>();
        for (Job j : jobs.values()) out.add(status(j));
        return out;
    }

    public synchronized Status statusOf(String doc) {
        Job j = jobs.get(doc);
        return j == null ? null : status(j);
    }

    /** True if there is something the core will do by itself (now or when conditions allow). */
    public synchronized boolean hasPendingWork() {
        for (Job j : jobs.values()) {
            try {
                if (!j.paused && !j.knownComplete && !store(j).complete()) return true;
            } catch (IOException ignored) {}
        }
        return liveActive();
    }

    // ---------- policy ----------

    private boolean liveActive() {
        return liveDoc != null && System.currentTimeMillis() - liveAt < LIVE_MS;
    }

    int threadsFor(Effort e) {
        int cores = Math.max(1, device.cores());
        switch (e) {
            case GENTLE:
                return Math.max(1, Math.min(2, cores / 4));
            case FAST:
                return Math.max(1, cores - 1);
            default:
                return Math.max(1, Math.min(cores, Math.max(2, cores / 2)));
        }
    }

    /**
     * The tablet's warmth, held for a while after it cools: the voice model is loaded afresh whenever
     * the thread count changes, and a reading that flips between warm and cool every few seconds
     * would otherwise have the engine spend its time reloading instead of speaking.
     */
    private int warmth() {
        int t = device.thermal();
        long now = System.currentTimeMillis();
        if (t >= THERMAL_MODERATE) {
            warmUntil = now + warmHoldMs;
            return t;
        }
        return now < warmUntil ? THERMAL_MODERATE : t;
    }

    /** True while the second engine should work too: only with the fast effort, on a tablet with enough cores, and while all is well. */
    private boolean parallelOn() {
        return effort == Effort.FAST && workers.length > 1 && device.cores() >= 6 && crashed.isEmpty()
            && warmth() < THERMAL_MODERATE && blockReason() == null;
    }

    /** How many threads each engine gets: all but one core in all, shared out. */
    private int threadsPerWorker(Effort e) {
        if (e == Effort.FAST && parallelOn()) return Math.max(1, (Math.max(1, device.cores()) - 1) / Math.min(2, workers.length));
        return threadsFor(e);
    }

    private boolean anyWorking() {
        for (Worker w : workers) if (w.doc != null) return true;
        return false;
    }

    private int workingCount() {
        int n = 0;
        for (Worker w : workers) if (w.doc != null) n++;
        return Math.max(1, n);
    }

    private double restFor(Effort e) {
        return e == Effort.GENTLE ? 0.6 : e == Effort.BALANCED ? 0.1 : 0;
    }

    private String blockReason() {
        int thermal = device.thermal(); // pausing follows the tablet's actual warmth, with no hold
        if (thermal >= THERMAL_SEVERE || (effort == Effort.GENTLE && thermal >= THERMAL_MODERATE)) return "hot";
        boolean charging = device.charging();
        if (onlyCharging && !charging) return "charger";
        int b = device.battery();
        if (!charging && b >= 0 && b < LOW_BATTERY) return "battery";
        return null;
    }

    private Plan plan(Worker w) {
        Plan p = new Plan();
        int thermal = warmth();
        // The second engine only helps when everything is set for speed.
        if (w.id > 0 && !(parallelOn() && w.id < 2)) {
            p.waitMs = 3000;
            return p;
        }
        // 1. The sentence being listened to, and the ones after it, come first.
        if (liveActive() && thermal < THERMAL_CRITICAL) {
            Job j = jobs.get(liveDoc);
            if (j != null) {
                try {
                    ClipStore s = store(j);
                    int window = j.paused ? LIVE_AHEAD : s.total;
                    int i = nextForward(s, liveIndex, window, j.doc, inFlight);
                    if (i >= 0) {
                        p.job = j;
                        p.index = i;
                        p.live = true;
                        p.threads = parallelOn() ? threadsPerWorker(effort) : Math.max(threadsFor(effort), threadsFor(Effort.BALANCED));
                        p.spin = effort != Effort.GENTLE;
                        return p;
                    }
                    if (hasTokenGap(s, liveIndex, Math.min(window, LIVE_AHEAD))) {
                        p.wantsTokens = true;
                        p.waitMs = 300;
                    }
                } catch (IOException e) {
                    j.error = String.valueOf(e.getMessage());
                }
            }
        }
        // 2. Background preparation, in queue order.
        String block = blockReason();
        for (Job j : jobs.values()) {
            if (j.paused || !j.error.isEmpty() || j.knownComplete) continue;
            try {
                ClipStore s = store(j);
                if (s.complete()) {
                    j.knownComplete = true;
                    continue;
                }
                if (block != null) {
                    p.blocked = block;
                    p.waitMs = Math.min(p.waitMs, 30_000);
                    break;
                }
                final String doc = j.doc;
                int i = s.nextTodo(j.focus, s.total, k -> inFlight.contains(doc + "#" + k));
                if (i >= 0) {
                    p.job = j;
                    p.index = i;
                    p.threads = threadsPerWorker(effort);
                    // Idle threads wait actively only when speed is what was asked for (it makes the tablet warmer).
                    p.spin = effort == Effort.FAST;
                    p.rest = restFor(effort);
                    if (thermal >= THERMAL_MODERATE && effort == Effort.FAST) {
                        // The fast effort was asked for: warm is not dangerous (the tablet protects itself,
                        // and "severe" pauses everything), so it keeps half the cores and short breathers.
                        p.threads = Math.min(p.threads, Math.max(threadsFor(Effort.GENTLE), Math.max(1, device.cores()) / 2));
                        p.spin = false;
                        p.rest = Math.max(p.rest, 0.25);
                    } else if (thermal >= THERMAL_MODERATE) {
                        // Warm: fewer threads and longer breathers.
                        p.threads = Math.min(p.threads, threadsFor(Effort.GENTLE));
                        p.spin = false;
                        p.rest = Math.max(p.rest, 1.0);
                    }
                    return p;
                }
                p.wantsTokens = true;
                p.waitMs = Math.min(p.waitMs, 500);
            } catch (IOException e) {
                j.error = String.valueOf(e.getMessage());
            }
        }
        return p;
    }

    /** Next sentence to prepare at or after {@code from}, looking at most {@code window} sentences ahead. */
    private static int nextForward(ClipStore s, int from, int window, String doc, Set<String> busy) {
        int end = Math.min(s.total, from + Math.max(1, window));
        for (int i = Math.max(0, from); i < end; i++) {
            if (s.isDone(i) || busy.contains(doc + "#" + i)) continue;
            return s.hasTokens(i) ? i : -1; // keep order: wait for tokens of the next one
        }
        return -1;
    }

    private static boolean hasTokenGap(ClipStore s, int from, int window) {
        int end = Math.min(s.total, from + Math.max(1, window));
        for (int i = Math.max(0, from); i < end; i++) if (!s.isDone(i) && !s.hasTokens(i)) return true;
        return false;
    }

    private boolean isRunning(String doc) {
        for (Worker w : workers) if (doc.equals(w.doc)) return true;
        return false;
    }

    private Status status(Job j) {
        Status st = new Status();
        st.doc = j.doc;
        st.voice = j.voice;
        st.title = j.title;
        st.total = j.total;
        st.rtf = rtf;
        st.thermal = device.thermal();
        st.effort = effort.name().toLowerCase(java.util.Locale.ROOT);
        long nowMs = System.currentTimeMillis();
        if (nowMs - winStart > 60_000) {
            busyPct = (int) Math.min(100, Math.round(100.0 * winBusy / ((nowMs - winStart) * (double) (parallelOn() ? 2 : 1))));
            winStart = nowMs;
            winBusy = 0;
        }
        st.busy = busyPct;
        for (Worker w : workers) if (w.doc != null) st.engines++;
        for (Worker w : workers) st.threads += w.threads();
        if (j.knownComplete) {
            st.done = j.total;
            st.state = "done";
            return st;
        }
        try {
            ClipStore s = store(j);
            st.done = Math.min(j.total, s.doneCount());
            if (s.complete()) j.knownComplete = true;
            boolean live = liveActive() && j.doc.equals(liveDoc);
            String block = blockReason();
            if (s.complete()) st.state = "done";
            else if (!j.error.isEmpty()) {
                st.state = j.error.startsWith("voice:") ? "voice" : "error";
                st.message = j.error.startsWith("voice:") ? j.error.substring(6) : j.error;
            } else if (isRunning(j.doc)) st.state = "running";
            else if (j.paused && !live) st.state = "paused";
            else if (block != null && !live) st.state = block;
            else if (s.nextTodo(j.focus, s.total) < 0) st.state = "tokens";
            else st.state = "queued";
            int left = j.total - st.done;
            if (emaMs > 0 && left > 0 && ("running".equals(st.state) || "queued".equals(st.state))) st.eta = Math.round(left * emaMs / workingCount() / 1000.0);
        } catch (IOException e) {
            st.state = "error";
            st.message = String.valueOf(e.getMessage());
        }
        return st;
    }

    private void emit(Status s) {
        try {
            listener.onStatus(s);
        } catch (RuntimeException ignored) {}
    }

    private void emitAll() {
        for (Job j : jobs.values()) emit(status(j));
    }

    private void activity(boolean working, boolean waiting) {
        if (activityKnown && working == lastWorking && waiting == lastWaiting) return;
        activityKnown = true;
        lastWorking = working;
        lastWaiting = waiting;
        try {
            listener.onActivity(working, waiting);
        } catch (RuntimeException ignored) {}
    }

    // ---------- the worker ----------

    private void loop(Worker w) {
        long idleSince = 0;
        while (running) {
            Plan plan;
            String key = null;
            synchronized (this) {
                if (!running) break;
                try {
                    plan = plan(w);
                } catch (Throwable t) {
                    // Never let an unexpected problem end the worker (or the app).
                    plan = new Plan();
                    plan.waitMs = 5000;
                }
                if (plan.index < 0) {
                    w.doc = null;
                    if (w.id == 0) emitAll();
                    activity(anyWorking(), plan.blocked != null);
                    long now = System.currentTimeMillis();
                    if (idleSince == 0) idleSince = now;
                    // Free the voice model's memory when nothing has happened for a while
                    // (the second engine, which is only for speed, soon).
                    if (w.loaded != 0 && now - idleSince > (w.id == 0 ? 90_000 : 6_000)) {
                        w.synth.close();
                        w.loaded = 0;
                    }
                    try {
                        wait(plan.waitMs);
                    } catch (InterruptedException e) {
                        return;
                    }
                    continue;
                }
                idleSince = 0;
                w.doc = plan.job.doc;
                key = plan.job.doc + "#" + plan.index;
                inFlight.add(key);
            }
            activity(true, false);
            try {
                work(plan, w);
            } finally {
                synchronized (this) {
                    inFlight.remove(key);
                }
            }
        }
        w.synth.close();
        w.loaded = 0;
    }

    private void work(Plan plan, Worker w) {
        Job j = plan.job;
        int i = plan.index;
        long t0 = System.currentTimeMillis();
        try {
            ClipStore s;
            ClipStore.Tokens tok;
            long stamp;
            synchronized (this) {
                if (!current(j)) return;
                s = store(j);
                tok = s.readTokens(i);
                stamp = s.tokenStamp(i);
            }
            if (tok == null) return;
            if (tok.ids.length <= 2) {
                // Nothing to say (only symbols): record it so it is not looked at again.
                synchronized (this) {
                    if (current(j) && s.tokenStamp(i) == stamp) s.writeClip(i, null, "none", 0, 0, "");
                }
                return;
            }
            int want = plan.threads * 2 + (plan.spin ? 1 : 0);
            // Loading the model takes seconds. Someone listening is served by an engine that is
            // already loaded with a similar thread count rather than kept waiting for a reload.
            boolean closeEnough = plan.live && w.loaded != 0 && (w.loaded / 2) * 3 >= plan.threads * 2;
            if (w.loaded != want && !closeEnough) {
                w.synth.close();
                w.loaded = 0;
                w.synth.load(plan.threads, plan.spin);
                w.loaded = want;
            }
            long ts = System.currentTimeMillis();
            writeInflight(w.id, j.doc, i, crashed.getOrDefault(j.doc + "#" + i, 0));
            Audio a;
            try {
                a = w.synth.synth(tok.ids, j.voice);
            } finally {
                inflightFile(w.id).delete();
            }
            long synthMs = System.currentTimeMillis() - ts;
            synchronized (this) {
                winBusy += synthMs;
            }
            float peak = 0;
            for (float v : a.pcm) {
                if (v != v) { peak = 0; break; }
                peak = Math.max(peak, Math.abs(v));
            }
            if (a.pcm.length == 0 || peak < 1e-4f) throw new IOException("The voice produced no sound");
            Encoded e = encode(a);
            synchronized (this) {
                // The job may have been replaced or removed while this sentence
                // was being made (its text changed, or it was deleted): drop it.
                if (!running || !current(j)) return;
                // ... or the sentence is now to be said differently: this audio is out of date.
                if (s.tokenStamp(i) != stamp) return;
                s.writeClip(i, e.data, e.ext, a.pcm.length, a.sampleRate, a.durations);
                failures.remove(j.doc + "#" + i);
                failures.remove(j.doc + "#all"); // only failures in a row stop a job
                crashed.remove(j.doc + "#" + i);
                double seconds = a.pcm.length / (double) a.sampleRate;
                if (seconds > 0.3) rtf = rtf == 0 ? synthMs / 1000.0 / seconds : rtf * 0.8 + 0.2 * (synthMs / 1000.0 / seconds);
            }
            try {
                listener.onClip(j.doc, j.voice, i);
            } catch (RuntimeException ignored) {}
            // A breather between sentences keeps the tablet cool (not while someone is listening).
            if (plan.rest > 0 && !plan.live) {
                long rest = Math.min(20_000, Math.round((System.currentTimeMillis() - t0) * plan.rest));
                synchronized (this) {
                    if (running && !liveActive()) {
                        try {
                            wait(rest);
                        } catch (InterruptedException ex) {
                            return;
                        }
                    }
                }
            }
            synchronized (this) {
                if (!current(j)) return;
                double ms = System.currentTimeMillis() - t0;
                emaMs = emaMs == 0 ? ms : emaMs * 0.9 + ms * 0.1;
                long now = System.currentTimeMillis();
                boolean finished = s.complete();
                if (finished || now - lastStatusAt > 1000) {
                    lastStatusAt = now;
                    if (finished) w.doc = null;
                    emit(status(j));
                }
            }
        } catch (VoiceMissingException e) {
            synchronized (this) {
                if (!current(j)) return;
                j.error = "voice:" + e.getMessage();
                w.doc = null;
                emit(status(j));
            }
        } catch (Throwable e) {
            synchronized (this) {
                if (!current(j)) return;
                String key = j.doc + "#" + i;
                int n = failures.merge(key, 1, Integer::sum);
                // Start the voice afresh next time; it may have got into a bad state.
                try {
                    w.synth.close();
                } catch (RuntimeException ignored) {}
                w.loaded = 0;
                if (n >= 2) {
                    // This sentence cannot be spoken: record that and move on.
                    try {
                        store(j).writeClip(i, null, "none", 0, 0, "");
                        failures.remove(key);
                        crashed.remove(key);
                    } catch (IOException io) {
                        j.error = String.valueOf(io.getMessage());
                    }
                }
                int totalFailures = failures.merge(j.doc + "#all", 1, Integer::sum);
                if (totalFailures >= 8) {
                    // Many failures in a row: stop this job and say why.
                    j.error = String.valueOf(e.getMessage() == null ? e.toString() : e.getMessage());
                    failures.remove(j.doc + "#all");
                }
                w.doc = null;
                emit(status(j));
                try {
                    wait(1000);
                } catch (InterruptedException ex) {
                    Thread.currentThread().interrupt();
                }
            }
        }
    }

    private Encoded encode(Audio a) {
        short[] pcm = WavWriter.toPcm16(a.pcm);
        if (encoder != null && encoderFailures < 3) {
            try {
                Encoded e = encoder.encode(pcm, a.sampleRate);
                if (e != null && e.data != null && e.data.length > 0) {
                    encoderFailures = 0;
                    return e;
                }
                encoderFailures++;
            } catch (Throwable t) {
                encoderFailures++;
            }
        }
        return new Encoded(WavWriter.write(pcm, a.sampleRate), "wav");
    }
}
