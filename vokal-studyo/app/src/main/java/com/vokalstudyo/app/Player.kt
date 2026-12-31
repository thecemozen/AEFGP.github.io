package com.vokalstudyo.app

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import com.vokalstudyo.dsp.SR
import com.vokalstudyo.dsp.VibeEngine
import java.io.File

/**
 * Motoru hoparlöre akıtır. Hız ve reverb çalarken değişebilir; orijinal ile stüdyo sürümü
 * arasında aynı noktadan kesintisiz geçilir.
 */
class Player(original: File) {
    private class Deck(file: File) { val src = WavFile(file); val engine = VibeEngine(src) }

    private val first = Deck(original)
    private var second: Deck? = null
    @Volatile private var deck = first
    @Volatile var playing = false; private set
    @Volatile var marker = 0f
    @Volatile var loop = false
    /** Tekrar modunda işarete dönünce ses iş parçacığında çağrılır. */
    var onLoop: () -> Unit = {}
    @Volatile var speed = 1.0
    @Volatile var reverb = 0.0
    @Volatile private var jump = -1f
    @Volatile private var next: Deck? = null
    private var thread: Thread? = null

    /** Orijinal hızdaki süre, saniye. */
    val seconds get() = first.src.frames.toDouble() / first.src.rate
    val fraction: Float get() { val j = jump; return if (j >= 0) j else at(deck) }

    private fun at(d: Deck) = (d.engine.position / d.src.frames.coerceAtLeast(1)).toFloat()

    fun setMaster(file: File?) {
        pause(); choose(false)
        second?.src?.close(); second = file?.let { Deck(it) }
    }

    fun choose(master: Boolean) { next = if (master) second ?: first else first; if (!playing) apply() }
    fun seek(p: Float) { jump = p.coerceIn(0f, 1f); if (!playing) apply() }

    /** Bekleyen kaynak değişimi ve sarmayı uygular; çalarken yalnızca ses iş parçacığı çağırır. */
    private fun apply() {
        val n = next
        if (n != null) {
            next = null
            if (n !== deck) { val p = at(deck); go(n, p); deck = n }
        }
        val j = jump
        if (j >= 0) { go(deck, j); jump = -1f }
    }

    private fun go(d: Deck, p: Float) = d.engine.seek(p.toDouble() * d.src.frames)
    private fun restart() = go(deck, if (marker < 0.999f) marker else 0f)

    fun play(onEnd: () -> Unit) {
        if (playing) return
        playing = true
        thread = Thread {
            var ended = false
            var track: AudioTrack? = null
            try {
                val min = AudioTrack.getMinBufferSize(SR, AudioFormat.CHANNEL_OUT_STEREO, AudioFormat.ENCODING_PCM_FLOAT)
                val t = AudioTrack.Builder()
                    .setAudioFormat(AudioFormat.Builder().setSampleRate(SR).setEncoding(AudioFormat.ENCODING_PCM_FLOAT)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_STEREO).build())
                    .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build())
                    .setBufferSizeInBytes(maxOf(min, SR / 10 * 8)).build()
                track = t
                t.play()
                val b = FloatArray(2048)
                while (playing) {
                    apply()
                    val e = deck.engine
                    if (loop && e.position >= deck.src.frames) { restart(); onLoop(); continue }
                    e.speed = speed; e.reverb = reverb
                    val n = e.render(b, 1024)
                    if (n == 0) { ended = true; break }
                    if (t.write(b, 0, n * 2, AudioTrack.WRITE_BLOCKING) < 0) break
                }
                if (ended) t.stop() else { t.pause(); t.flush() }
            } catch (_: Exception) { // ses çıkışı kapandı; arayüz durmuş görünür
            } finally {
                track?.release()
                if (playing) { if (ended) restart(); playing = false; onEnd() }
            }
        }.also { it.start() }
    }

    fun pause() { playing = false; thread?.join(1000); thread = null; apply() }
    fun close() { pause(); first.src.close(); second?.src?.close() }
}
