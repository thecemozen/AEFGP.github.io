package com.vokalstudyo.dsp

import kotlin.math.abs
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.roundToInt
import kotlin.math.sqrt

/**
 * Mikrofondan akan sesin perdesini canlı izler ve tutulan en pes ile en tiz notayı saklar.
 * Bir nota ancak yaklaşık 0,2 saniye aynı yerde kalırsa sayılır; çatlama ve kayma sonucu bozmaz.
 */
class RangeMeter {
    private val rate = SR / DEC
    private val lp = arrayOf(Biquad.lowpass(2400.0), Biquad.lowpass(2400.0))
    private val hp = Biquad.highpass(50.0)
    private val tauMin = (rate / FMAX).toInt()
    private val tauMax = (rate / FMIN).toInt()
    private val y = FloatArray(WIN + tauMax + 2)
    private val d = DoubleArray(tauMax + 2)
    private var phase = 0
    private var fresh = 0
    private var filled = 0
    private val quiet = ArrayList<Double>()
    private var gate = 0.0
    private val recent = DoubleArray(HOLD) { Double.NaN }
    private var at = 0

    /** Şu anki perde (MIDI); ses yoksa NaN. */
    var midi = Double.NaN; private set
    var low = Double.NaN; private set
    var high = Double.NaN; private set
    /** Son sesten bu yana geçen süre, saniye. */
    var silence = 0.0; private set
    val heard get() = !low.isNaN()

    /** Ortam gürültüsü ölçüsü korunur, yalnızca notalar sıfırlanır. */
    fun next() { low = Double.NaN; high = Double.NaN; midi = Double.NaN; recent.fill(Double.NaN); silence = 0.0 }

    fun feed(x: FloatArray, n: Int) {
        for (i in 0 until n) {
            val v = lp[1].next(lp[0].next(hp.next(x[i].toDouble())))
            if (++phase < DEC) continue
            phase = 0
            System.arraycopy(y, 1, y, 0, y.size - 1); y[y.size - 1] = v.toFloat()
            if (filled < y.size) filled++
            if (++fresh >= HOP && filled == y.size) { fresh = 0; frame() }
        }
    }

    private fun frame() {
        val level = db(rms(y))
        if (quiet.size < CALIBRATE) {
            quiet.add(level)
            // Kişi hemen söylemeye başlarsa kendi sesi gürültü sanılmasın diye eşik sınırlıdır.
            gate = (quiet.sorted()[quiet.size / 3] + 8).coerceIn(-62.0, -38.0)
        }
        midi = if (level > gate) pitch() else Double.NaN
        silence = if (midi.isNaN()) silence + HOP.toDouble() / rate else 0.0
        recent[at] = midi; at = (at + 1) % HOLD
        // Kablosuz mikrofonun kısa kopmaları notayı bölmesin diye birkaç boş kareye izin var.
        val held = recent.filter { !it.isNaN() }.sorted()
        if (midi.isNaN() || held.size < HOLD - GAPS || held.last() - held.first() > 1.5) return
        val m = held[held.size / 2]
        if (low.isNaN() || m < low) low = m
        if (high.isNaN() || m > high) high = m
    }

    /** YIN; uzun periyoda oktav başına küçük ceza vererek alt oktava düşmeyi önler. */
    private fun pitch(): Double {
        var run = 0.0
        d[0] = 1.0
        for (t in 1..tauMax + 1) {
            var acc = 0f
            for (i in 0 until WIN) { val q = y[i] - y[i + t]; acc += q * q }
            run += acc
            d[t] = if (run > 0) acc * t / run else 1.0
        }
        var best = Double.MAX_VALUE; var tau = 0.0
        for (t in max(2, tauMin)..tauMax) {
            if (d[t] > 0.2 || d[t] > d[t - 1] || d[t] >= d[t + 1]) continue
            val c = d[t] + 0.05 * ln(t.toDouble()) / ln(2.0)
            if (c >= best) continue
            val den = d[t - 1] - 2 * d[t] + d[t + 1]
            best = c; tau = t + if (den > 1e-12) 0.5 * (d[t - 1] - d[t + 1]) / den else 0.0
        }
        return if (tau > 0) hzToMidi(rate / tau) else Double.NaN
    }

    private companion object {
        const val DEC = 4
        const val WIN = 480     // 40 ms
        const val HOP = 240     // 20 ms
        const val HOLD = 12
        const val GAPS = 4
        const val CALIBRATE = 25
        const val FMIN = 55.0
        const val FMAX = 1600.0
    }
}

/** Klasik koro ses türleri ve rahat söyledikleri aralık (MIDI), tizden pese. */
enum class VoiceType(val title: String, val low: Int, val high: Int) {
    SOPRANO("Soprano", 60, 84),
    MEZZO("Mezzo", 57, 81),
    ALTO("Alto", 53, 77),
    TENOR("Tenor", 48, 72),
    BARITONE("Bariton", 45, 69),
    BASS("Bas", 40, 64);

    companion object {
        /**
         * En uç notalardan yaklaşık tür. Mırıldanarak inilen en pes nota rahat söylenenin birkaç yarım ses
         * altındadır; en tiz nota ise falsetto ile kolayca şiştiği için daha az sayılır.
         */
        fun of(low: Double, high: Double) = entries.minByOrNull { abs(low + 3 - it.low) + 0.5 * abs(high - it.high) }!!
    }
}

/** "La3" biçiminde nota adı (La4 = 440 Hz). */
fun noteName(midi: Double): String { val m = midi.roundToInt(); return Key.NAMES[m.mod(12)] + (Math.floorDiv(m, 12) - 1) }
