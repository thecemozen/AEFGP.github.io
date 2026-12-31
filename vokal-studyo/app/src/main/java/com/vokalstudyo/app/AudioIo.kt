package com.vokalstudyo.app

import android.annotation.SuppressLint
import android.content.ContentValues
import android.content.Context
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import android.media.MediaRecorder
import android.net.Uri
import android.provider.MediaStore
import com.vokalstudyo.dsp.StereoSource
import com.vokalstudyo.dsp.Wav
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.abs
import kotlin.math.roundToInt

/** Stüdyo dönüşümü bellekte çalışır; hız ve reverb diskten aktığı için daha uzun dosya kabul eder. */
const val MAX_STUDIO_SECONDS = 360
const val MAX_SECONDS = 720

/** Kaynak kayıt: 16 bit WAV. Bellekte değil diskte tutulur. */
class SourceWriter(private val file: File, private val channels: Int = 1) {
    private val raf = RandomAccessFile(file, "rw").apply { setLength(0); write(ByteArray(44)) }
    private var buf = ByteBuffer.allocate(1 shl 16).order(ByteOrder.LITTLE_ENDIAN)
    private var samples = 0
    val frames get() = samples / channels

    fun add(v: Float) {
        if (buf.remaining() < 2) flush()
        buf.putShort((v * 32767f).roundToInt().coerceIn(-32768, 32767).toShort())
        samples++
    }

    /** Zaten 16 bit ve aynı kanal sayısındaki veri; örnek örnek çevirmeden yazılır. */
    fun addPcm(b: ByteBuffer) {
        flush()
        samples += b.remaining() / 2
        val a = ByteArray(b.remaining()); b.get(a); raf.write(a)
    }

    private fun flush() { raf.write(buf.array(), 0, buf.position()); buf.clear() }

    fun finish(rate: Int) {
        flush()
        raf.seek(0); raf.write(Wav.header(frames, channels, rate)); raf.close()
    }

    fun abort() { raf.close(); file.delete() }
}

/** Tüm kaydı stüdyo işlemi için tek kanala indirerek belleğe alır. */
fun readMono(file: File): Pair<FloatArray, Int> = WavFile(file).use { w ->
    val out = FloatArray(w.frames); val b = FloatArray(16384); var p = 0
    while (p < out.size) {
        val n = minOf(8192, out.size - p); w.read(p, n, b)
        for (i in 0 until n) out[p + i] = (b[2 * i] + b[2 * i + 1]) / 2
        p += n
    }
    out to w.rate
}

/** Diskteki 16 bit WAV'dan rastgele erişimli okuma; tek kanallı kayıt iki kanala kopyalanır. */
class WavFile(file: File) : StereoSource, java.io.Closeable {
    private val raf = RandomAccessFile(file, "r")
    private val ch: Int
    override val rate: Int
    override val frames: Int
    private var b = ByteArray(0)

    init {
        val h = ByteArray(44); raf.readFully(h)
        val v = ByteBuffer.wrap(h).order(ByteOrder.LITTLE_ENDIAN)
        ch = v.getShort(22).toInt(); rate = v.getInt(24)
        frames = ((raf.length() - 44) / (2 * ch)).toInt()
    }

    override fun read(from: Int, n: Int, out: FloatArray) {
        val size = n * 2 * ch
        if (b.size < size) b = ByteArray(size)
        raf.seek(44L + from.toLong() * 2 * ch); raf.readFully(b, 0, size)
        for (i in 0 until 2 * n) { val k = if (ch == 1) i / 2 else i; out[i] = ((b[2 * k + 1].toInt() shl 8) or (b[2 * k].toInt() and 255)) / 32768f }
    }

    override fun close() = raf.close()
}

object Decoder {
    /** Telefonun çözebildiği her ses/video dosyasını stereo yazar. Dosya kırpıldıysa true döner. */
    fun decode(ctx: Context, uri: Uri, out: File, progress: (Double) -> Unit): Boolean {
        val ex = MediaExtractor()
        var codec: MediaCodec? = null
        val w = SourceWriter(out, 2)
        var ok = false
        try {
            ex.setDataSource(ctx, uri, null)
            val track = (0 until ex.trackCount).firstOrNull {
                ex.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
            } ?: throw IOException("Ses izi yok")
            ex.selectTrack(track)
            var fmt = ex.getTrackFormat(track)
            codec = MediaCodec.createDecoderByType(fmt.getString(MediaFormat.KEY_MIME)!!)
            codec.configure(fmt, null, null, 0); codec.start()
            var rate = fmt.getInteger(MediaFormat.KEY_SAMPLE_RATE)
            var ch = fmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
            var enc = AudioFormat.ENCODING_PCM_16BIT
            val length = fmt.getLong(MediaFormat.KEY_DURATION, 0L); var count = 0
            var fed = false; var trimmed = false
            val info = MediaCodec.BufferInfo()
            while (true) {
                if (!fed) {
                    val i = codec.dequeueInputBuffer(5000)
                    if (i >= 0) {
                        val n = ex.readSampleData(codec.getInputBuffer(i)!!, 0)
                        if (n < 0) { codec.queueInputBuffer(i, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM); fed = true }
                        else { codec.queueInputBuffer(i, 0, n, ex.sampleTime, 0); ex.advance() }
                    }
                }
                val o = codec.dequeueOutputBuffer(info, 5000)
                if (o == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    fmt = codec.outputFormat
                    rate = fmt.getInteger(MediaFormat.KEY_SAMPLE_RATE); ch = fmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
                    enc = fmt.getInteger(MediaFormat.KEY_PCM_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
                } else if (o >= 0) {
                    val b = codec.getOutputBuffer(o)!!.order(ByteOrder.LITTLE_ENDIAN)
                    b.position(info.offset).limit(info.offset + info.size)
                    if (enc == AudioFormat.ENCODING_PCM_16BIT && ch == 2) w.addPcm(b) else append(b, enc, ch, w)
                    if (length > 0 && count++ % 64 == 0) progress(info.presentationTimeUs.toDouble() / length)
                    codec.releaseOutputBuffer(o, false)
                    if (w.frames > MAX_SECONDS * rate) { trimmed = true; break }
                    if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) break
                }
            }
            if (w.frames == 0) throw IOException("Boş ses")
            w.finish(rate); ok = true
            return trimmed
        } finally {
            if (!ok) w.abort()
            codec?.release(); ex.release()
        }
    }

    private fun append(b: ByteBuffer, enc: Int, ch: Int, w: SourceWriter) {
        val size = when (enc) {
            AudioFormat.ENCODING_PCM_8BIT -> 1
            AudioFormat.ENCODING_PCM_FLOAT, 22 /* 32 BIT */ -> 4
            21 /* 24 BIT PACKED */ -> 3
            else -> 2
        }
        while (b.remaining() >= size * ch) {
            var first = 0f; var second = 0f
            repeat(ch) { c ->
                val v = when {
                    enc == AudioFormat.ENCODING_PCM_FLOAT -> b.getFloat()
                    size == 4 -> b.getInt() / 2147483648f
                    size == 3 -> ((b.get().toInt() and 255) or ((b.get().toInt() and 255) shl 8) or (b.get().toInt() shl 16)) / 8388608f
                    size == 1 -> ((b.get().toInt() and 255) - 128) / 128f
                    else -> b.getShort() / 32768f
                }
                if (c == 0) { first = v; second = v } else if (c == 1) second = v
            }
            w.add(first); w.add(second)
        }
    }
}

/** Mikrofon kaydı. Telefonun kendi ses filtrelerini devre dışı bırakan kaynağı tercih eder. */
class Recorder(private val file: File, private val onLevel: (Float, Int) -> Unit, private val onDone: (Boolean) -> Unit) {
    @Volatile private var running = true
    private val rate = 48000

    @SuppressLint("MissingPermission") // İzin MainActivity'de alınır.
    fun start() {
        val min = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        fun open(source: Int) = AudioRecord(source, rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(min, rate))
        Thread {
            var ok = false
            val w = SourceWriter(file)
            var rec: AudioRecord? = null
            try {
                rec = open(MediaRecorder.AudioSource.UNPROCESSED)
                if (rec.state != AudioRecord.STATE_INITIALIZED) { rec.release(); rec = open(MediaRecorder.AudioSource.MIC) }
                rec.startRecording()
                val b = ShortArray(rate / 20)
                while (running && w.frames < MAX_STUDIO_SECONDS * rate) {
                    val n = rec.read(b, 0, b.size)
                    if (n < 0) break
                    var p = 0
                    for (i in 0 until n) { w.add(b[i] / 32768f); p = maxOf(p, abs(b[i].toInt())) }
                    onLevel(p / 32768f, w.frames / rate)
                }
                ok = w.frames > rate / 2
            } catch (_: IllegalStateException) {
            } catch (_: IOException) {
            } finally {
                rec?.release()
                if (ok) w.finish(rate) else w.abort()
                onDone(ok)
            }
        }.start()
    }

    fun stop() { running = false }
}

object Exporter {
    /** Sonucu Müzik/Vokal Stüdyo klasörüne kaydeder. */
    fun save(ctx: Context, wav: File, m4a: Boolean, name: String): Uri {
        val src = if (m4a) File(ctx.cacheDir, "export.m4a").also { encodeAac(wav, it) } else wav
        val cr = ctx.contentResolver
        val v = ContentValues().apply {
            put(MediaStore.Audio.Media.DISPLAY_NAME, name + if (m4a) ".m4a" else ".wav")
            put(MediaStore.Audio.Media.MIME_TYPE, if (m4a) "audio/mp4" else "audio/x-wav")
            put(MediaStore.Audio.Media.RELATIVE_PATH, "Music/Vokal Stüdyo")
            put(MediaStore.Audio.Media.IS_PENDING, 1)
        }
        val uri = cr.insert(MediaStore.Audio.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), v)
            ?: throw IOException("Dosya oluşturulamadı")
        try {
            (cr.openOutputStream(uri) ?: throw IOException("Dosya açılamadı")).use { o -> src.inputStream().use { it.copyTo(o) } }
            cr.update(uri, ContentValues().apply { put(MediaStore.Audio.Media.IS_PENDING, 0) }, null, null)
        } catch (e: IOException) {
            cr.delete(uri, null, null); throw e
        } finally {
            if (m4a) src.delete()
        }
        return uri
    }

    /** 48 kHz stereo 16 bit WAV → 256 kbps AAC. */
    private fun encodeAac(wav: File, out: File) {
        val rate = 48000
        val f = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, rate, 2).apply {
            setInteger(MediaFormat.KEY_BIT_RATE, 256000)
            setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
            setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 16384)
        }
        val codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC)
        val mux = MediaMuxer(out.path, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
        var started = false
        try {
            codec.configure(f, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE); codec.start()
            wav.inputStream().buffered().use { s ->
                s.skip(44)
                val info = MediaCodec.BufferInfo(); val tmp = ByteArray(8192)
                var track = 0; var frames = 0L; var fed = false
                while (true) {
                    if (!fed) {
                        val i = codec.dequeueInputBuffer(5000)
                        if (i >= 0) {
                            val b = codec.getInputBuffer(i)!!
                            // Tam kareler halinde besle ki kanallar kaymasın.
                            var n = 0; val want = minOf(tmp.size, b.capacity()) and 3.inv()
                            while (n < want) { val r = s.read(tmp, n, want - n); if (r < 0) break; n += r }
                            val pts = frames * 1_000_000 / rate
                            b.put(tmp, 0, n); frames += n / 4
                            fed = n == 0
                            codec.queueInputBuffer(i, 0, n, pts, if (fed) MediaCodec.BUFFER_FLAG_END_OF_STREAM else 0)
                        }
                    }
                    val o = codec.dequeueOutputBuffer(info, 5000)
                    if (o == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) { track = mux.addTrack(codec.outputFormat); mux.start(); started = true }
                    else if (o >= 0) {
                        if (info.size > 0 && info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG == 0) mux.writeSampleData(track, codec.getOutputBuffer(o)!!, info)
                        codec.releaseOutputBuffer(o, false)
                        if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) break
                    }
                }
            }
        } finally {
            codec.release()
            if (started) mux.stop()
            mux.release()
        }
    }
}
