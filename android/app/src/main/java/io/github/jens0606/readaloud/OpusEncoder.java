package io.github.jens0606.readaloud;

import android.media.MediaCodec;
import android.media.MediaFormat;
import io.github.jens0606.readaloud.prep.OggOpusWriter;
import io.github.jens0606.readaloud.prep.PrepCore;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/**
 * Compresses speech with Android's built-in Opus encoder (about 11 MB per
 * hour of listening). If anything goes wrong the caller stores plain WAV.
 */
final class OpusEncoder implements PrepCore.Encoder {

    private static final int BITRATE = 24_000;

    @Override
    public PrepCore.Encoded encode(short[] pcm, int sampleRate) throws Exception {
        MediaFormat fmt = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_OPUS, sampleRate, 1);
        fmt.setInteger(MediaFormat.KEY_BIT_RATE, BITRATE);
        MediaCodec codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_OPUS);
        List<byte[]> packets = new ArrayList<>();
        int preSkip = 312; // 6.5 ms, the usual Opus encoder delay
        try {
            codec.configure(fmt, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
            codec.start();
            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            int pos = 0;
            boolean inputDone = false;
            boolean outputDone = false;
            long deadline = System.currentTimeMillis() + 60_000;
            while (!outputDone) {
                if (!inputDone) {
                    int in = codec.dequeueInputBuffer(5_000);
                    if (in >= 0) {
                        ByteBuffer buf = codec.getInputBuffer(in);
                        buf.clear();
                        buf.order(ByteOrder.LITTLE_ENDIAN);
                        int n = Math.min(pcm.length - pos, buf.remaining() / 2);
                        for (int i = 0; i < n; i++) buf.putShort(pcm[pos + i]);
                        long pts = pos * 1_000_000L / sampleRate;
                        pos += n;
                        inputDone = pos >= pcm.length;
                        codec.queueInputBuffer(in, 0, n * 2, pts, inputDone ? MediaCodec.BUFFER_FLAG_END_OF_STREAM : 0);
                    }
                }
                int out = codec.dequeueOutputBuffer(info, 5_000);
                if (out >= 0) {
                    ByteBuffer ob = codec.getOutputBuffer(out);
                    byte[] data = new byte[info.size];
                    if (ob != null && info.size > 0) {
                        ob.position(info.offset);
                        ob.get(data);
                    }
                    if ((info.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0) preSkip = preSkipFrom(data, preSkip);
                    else if (info.size > 0) packets.add(data);
                    if ((info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) outputDone = true;
                    codec.releaseOutputBuffer(out, false);
                } else if (out == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    ByteBuffer csd = codec.getOutputFormat().getByteBuffer("csd-0");
                    if (csd != null) {
                        byte[] b = new byte[csd.remaining()];
                        csd.duplicate().get(b);
                        preSkip = preSkipFrom(b, preSkip);
                    }
                }
                if (System.currentTimeMillis() > deadline) throw new IOException("The audio encoder timed out");
            }
        } finally {
            try {
                codec.stop();
            } catch (Exception ignored) {}
            codec.release();
        }
        if (packets.isEmpty()) throw new IOException("The audio encoder produced nothing");
        return new PrepCore.Encoded(OggOpusWriter.write(packets, preSkip, sampleRate, pcm.length), "ogg");
    }

    /** Finds the encoder delay in the codec's "OpusHead" block. */
    static int preSkipFrom(byte[] csd, int fallback) {
        byte[] magic = "OpusHead".getBytes(StandardCharsets.US_ASCII);
        outer:
        for (int i = 0; i + 12 <= csd.length; i++) {
            for (int k = 0; k < magic.length; k++) if (csd[i + k] != magic[k]) continue outer;
            int v = (csd[i + 10] & 0xff) | ((csd[i + 11] & 0xff) << 8);
            return v > 0 && v < 48_000 ? v : fallback;
        }
        return fallback;
    }
}
