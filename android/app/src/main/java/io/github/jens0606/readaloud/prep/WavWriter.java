package io.github.jens0606.readaloud.prep;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;

/** Plain 16-bit WAV: the fallback when the Opus encoder is unavailable. */
public final class WavWriter {

    private WavWriter() {}

    public static short[] toPcm16(float[] pcm) {
        short[] out = new short[pcm.length];
        for (int i = 0; i < pcm.length; i++) {
            float v = pcm[i];
            if (!(v == v)) v = 0; // NaN
            v = Math.max(-1f, Math.min(1f, v));
            out[i] = (short) Math.round(v * 32767f);
        }
        return out;
    }

    public static byte[] write(short[] pcm, int sampleRate) {
        ByteBuffer b = ByteBuffer.allocate(44 + pcm.length * 2).order(ByteOrder.LITTLE_ENDIAN);
        b.put("RIFF".getBytes(StandardCharsets.US_ASCII)).putInt(36 + pcm.length * 2);
        b.put("WAVEfmt ".getBytes(StandardCharsets.US_ASCII)).putInt(16).putShort((short) 1).putShort((short) 1);
        b.putInt(sampleRate).putInt(sampleRate * 2).putShort((short) 2).putShort((short) 16);
        b.put("data".getBytes(StandardCharsets.US_ASCII)).putInt(pcm.length * 2);
        for (short s : pcm) b.putShort(s);
        return b.array();
    }
}
