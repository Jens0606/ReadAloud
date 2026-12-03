package io.github.jens0606.readaloud.prep;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.URL;

/** Downloads a large file safely: to a ".part" file, resuming where it stopped. */
public final class Downloader {

    public interface Progress {
        void on(long loaded, long total);
    }

    private Downloader() {}

    public static void fetch(String url, File target, Progress progress) throws IOException {
        File dir = target.getParentFile();
        if (dir != null && !dir.isDirectory() && !dir.mkdirs()) throw new IOException("Cannot create " + dir);
        File part = new File(target.getPath() + ".part");
        IOException last = null;
        for (int attempt = 0; attempt < 4; attempt++) {
            try {
                if (attempt(url, target, part, progress)) return;
            } catch (IOException e) {
                last = e;
                try {
                    Thread.sleep(1500L * (attempt + 1));
                } catch (InterruptedException ie) {
                    Thread.currentThread().interrupt();
                    throw e;
                }
            }
        }
        throw last != null ? last : new IOException("Download failed");
    }

    private static boolean attempt(String url, File target, File part, Progress progress) throws IOException {
        long have = part.isFile() ? part.length() : 0;
        HttpURLConnection con = (HttpURLConnection) new URL(url).openConnection();
        con.setConnectTimeout(30_000);
        con.setReadTimeout(60_000);
        con.setRequestProperty("Accept-Encoding", "identity");
        if (have > 0) con.setRequestProperty("Range", "bytes=" + have + "-");
        try {
            int code = con.getResponseCode();
            if (code == 416) { // the part file is already complete (or stale)
                part.delete();
                throw new IOException("Restarting download");
            }
            if (code != 200 && code != 206) throw new IOException("Download failed (" + code + ")");
            if (code == 200) have = 0; // server ignored the range: start again
            long length = con.getContentLengthLong();
            long total = length >= 0 ? have + length : -1;
            try (InputStream in = con.getInputStream(); RandomAccessFile out = new RandomAccessFile(part, "rw")) {
                out.setLength(have);
                out.seek(have);
                byte[] buf = new byte[1 << 16];
                long loaded = have;
                long lastNote = 0;
                int n;
                while ((n = in.read(buf)) > 0) {
                    out.write(buf, 0, n);
                    loaded += n;
                    long now = System.currentTimeMillis();
                    if (progress != null && now - lastNote > 250) {
                        lastNote = now;
                        progress.on(loaded, total);
                    }
                }
                out.getFD().sync();
                if (total >= 0 && loaded != total) throw new IOException("Download interrupted");
                if (progress != null) progress.on(loaded, total >= 0 ? total : loaded);
            }
        } finally {
            con.disconnect();
        }
        if (target.exists() && !target.delete()) throw new IOException("Cannot replace " + target);
        if (!part.renameTo(target)) throw new IOException("Cannot save " + target);
        return true;
    }
}
