package io.github.jens0606.readaloud.prep;

import static org.junit.Assert.*;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import org.junit.Test;

public class OggOpusWriterTest {

    @Test
    public void readsPacketLengthsFromTheTocByte() {
        // config 27 = CELT fullband 20 ms... (27 & 3) == 3 -> 960 samples, one frame
        assertEquals(960, OggOpusWriter.packetSamples48(new byte[] {(byte) (27 << 3), 0}));
        // config 9 = SILK wideband 20 ms, code 1 = two frames
        assertEquals(1920, OggOpusWriter.packetSamples48(new byte[] {(byte) ((9 << 3) | 1), 0}));
        // config 13 = hybrid 20 ms
        assertEquals(960, OggOpusWriter.packetSamples48(new byte[] {(byte) (13 << 3), 0}));
        // code 3: frame count in the second byte
        assertEquals(480 * 3, OggOpusWriter.packetSamples48(new byte[] {(byte) ((26 << 3) | 3), 3}));
    }

    @Test
    public void writesAValidOggStream() {
        List<byte[]> packets = new ArrayList<>();
        // A real encoder emits enough packets to cover its delay plus the input.
        for (int i = 0; i < 121; i++) {
            byte[] p = new byte[20 + (i % 7)];
            p[0] = (byte) (27 << 3); // 20 ms CELT
            packets.add(p);
        }
        long input = 120L * 480; // 24 kHz samples
        byte[] ogg = OggOpusWriter.write(packets, 312, 24000, input - 100);
        ByteBuffer b = ByteBuffer.wrap(ogg).order(ByteOrder.LITTLE_ENDIAN);
        int pages = 0;
        int seq = 0;
        long lastGranule = -1;
        int lastFlags = 0;
        int packetsSeen = 0;
        int pos = 0;
        while (pos < ogg.length) {
            assertEquals("OggS", new String(ogg, pos, 4, StandardCharsets.US_ASCII));
            lastFlags = ogg[pos + 5];
            lastGranule = b.getLong(pos + 6);
            assertEquals(seq++, b.getInt(pos + 18));
            int segs = ogg[pos + 26] & 0xff;
            int body = 0;
            for (int i = 0; i < segs; i++) {
                int l = ogg[pos + 27 + i] & 0xff;
                body += l;
                if (l < 255 && pages >= 2) packetsSeen++;
            }
            // The checksum must match the page with its checksum field zeroed.
            int stored = b.getInt(pos + 22);
            byte[] page = new byte[27 + segs + body];
            System.arraycopy(ogg, pos, page, 0, page.length);
            page[22] = page[23] = page[24] = page[25] = 0;
            assertEquals(stored, crc(page));
            if (pages == 0) {
                assertEquals(2, lastFlags); // beginning of stream
                assertEquals("OpusHead", new String(ogg, pos + 28, 8, StandardCharsets.US_ASCII));
                assertEquals(312, b.getShort(pos + 28 + 10));
                assertEquals(24000, b.getInt(pos + 28 + 12));
            }
            if (pages == 1) assertEquals("OpusTags", new String(ogg, pos + 28, 8, StandardCharsets.US_ASCII));
            pos += page.length;
            pages++;
        }
        assertEquals(121, packetsSeen);
        assertEquals(4, lastFlags); // end of stream
        // The final position trims the encoder's padding to the real length.
        assertEquals(312 + (input - 100) * 2, lastGranule);
    }

    private static int crc(byte[] d) {
        int c = 0;
        for (byte x : d) {
            c ^= (x & 0xff) << 24;
            for (int k = 0; k < 8; k++) c = (c & 0x80000000) != 0 ? (c << 1) ^ 0x04c11db7 : c << 1;
        }
        return c;
    }
}
