package io.github.jens0606.readaloud.prep;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.List;

/** Wraps Opus packets in an Ogg file (the format voice messages use). */
public final class OggOpusWriter {

    private static final int[] CRC = new int[256];

    static {
        for (int i = 0; i < 256; i++) {
            int r = i << 24;
            for (int j = 0; j < 8; j++) r = (r & 0x80000000) != 0 ? (r << 1) ^ 0x04c11db7 : r << 1;
            CRC[i] = r;
        }
    }

    private OggOpusWriter() {}

    private static void put(ByteArrayOutputStream out, byte[] b) {
        out.write(b, 0, b.length);
    }

    private static int crc(byte[] d) {
        int c = 0;
        for (byte b : d) c = (c << 8) ^ CRC[((c >>> 24) ^ (b & 0xff)) & 0xff];
        return c;
    }

    private static void le32(byte[] b, int o, long v) {
        b[o] = (byte) v;
        b[o + 1] = (byte) (v >>> 8);
        b[o + 2] = (byte) (v >>> 16);
        b[o + 3] = (byte) (v >>> 24);
    }

    private static byte[] page(List<byte[]> packets, int from, int to, long granule, int serial, int seq, int flags) {
        int segs = 0;
        int body = 0;
        for (int i = from; i < to; i++) {
            int n = packets.get(i).length;
            segs += n / 255 + 1;
            body += n;
        }
        byte[] p = new byte[27 + segs + body];
        p[0] = 'O'; p[1] = 'g'; p[2] = 'g'; p[3] = 'S';
        p[5] = (byte) flags;
        le32(p, 6, granule);
        le32(p, 10, granule >>> 32);
        le32(p, 14, serial);
        le32(p, 18, seq);
        p[26] = (byte) segs;
        int s = 27;
        int o = 27 + segs;
        for (int i = from; i < to; i++) {
            byte[] pk = packets.get(i);
            int n = pk.length;
            while (n >= 255) { p[s++] = (byte) 255; n -= 255; }
            p[s++] = (byte) n;
            System.arraycopy(pk, 0, p, o, pk.length);
            o += pk.length;
        }
        le32(p, 22, crc(p));
        return p;
    }

    /** Samples (at 48 kHz) in one Opus packet, from its first (TOC) byte. RFC 6716 §3.1. */
    public static int packetSamples48(byte[] pk) {
        if (pk.length == 0) return 0;
        int toc = pk[0] & 0xff;
        int config = toc >> 3;
        int frame;
        if (config < 12) frame = new int[] {480, 960, 1920, 2880}[config & 3]; // SILK 10/20/40/60 ms
        else if (config < 16) frame = (config & 1) == 0 ? 480 : 960; // hybrid 10/20 ms
        else frame = new int[] {120, 240, 480, 960}[config & 3]; // CELT 2.5/5/10/20 ms
        int code = toc & 3;
        int frames = code == 0 ? 1 : code == 3 ? (pk.length > 1 ? pk[1] & 0x3f : 1) : 2;
        return frame * frames;
    }

    /**
     * @param packets     raw Opus packets in order
     * @param preSkip     encoder delay in 48 kHz samples (from the encoder's OpusHead)
     * @param inputRate   sample rate of the original audio
     * @param inputSamples number of original samples (trims the encoder's padding)
     */
    public static byte[] write(List<byte[]> packets, int preSkip, int inputRate, long inputSamples) {
        int serial = (int) (System.nanoTime() ^ (inputSamples * 2654435761L));
        ByteArrayOutputStream out = new ByteArrayOutputStream();

        byte[] head = new byte[19];
        System.arraycopy("OpusHead".getBytes(StandardCharsets.US_ASCII), 0, head, 0, 8);
        head[8] = 1; // version
        head[9] = 1; // mono
        head[10] = (byte) preSkip;
        head[11] = (byte) (preSkip >>> 8);
        le32(head, 12, inputRate);
        byte[] vendor = "ReadAloud".getBytes(StandardCharsets.US_ASCII);
        byte[] tags = new byte[8 + 4 + vendor.length + 4];
        System.arraycopy("OpusTags".getBytes(StandardCharsets.US_ASCII), 0, tags, 0, 8);
        le32(tags, 8, vendor.length);
        System.arraycopy(vendor, 0, tags, 12, vendor.length);

        put(out, page(Collections.singletonList(head), 0, 1, 0, serial, 0, 0x02));
        put(out, page(Collections.singletonList(tags), 0, 1, 0, serial, 1, 0));

        long total = preSkip + inputSamples * 48000L / inputRate;
        long granule = 0;
        int seq = 2;
        final int perPage = 50;
        for (int i = 0; i < packets.size(); i += perPage) {
            int to = Math.min(packets.size(), i + perPage);
            for (int k = i; k < to; k++) granule += packetSamples48(packets.get(k));
            boolean last = to == packets.size();
            put(out, page(packets, i, to, last ? Math.min(granule, total) : granule, serial, seq++, last ? 0x04 : 0));
        }
        return out.toByteArray();
    }
}
