package com.vokalstudyo.dsp

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.tanh

/** Kaydın uzun dönem spektrumunu stüdyo vokal dengesine yaklaştıran otomatik ekolayzer. */
object AutoEq {
    private val FREQ = doubleArrayOf(100.0, 125.0, 160.0, 200.0, 250.0, 315.0, 400.0, 500.0, 630.0, 800.0, 1000.0, 1250.0,
        1600.0, 2000.0, 2500.0, 3150.0, 4000.0, 5000.0, 6300.0, 8000.0, 10000.0, 12500.0, 16000.0)
    private val TARGET = doubleArrayOf(-14.0, -9.0, -5.0, -2.0, 0.0, 0.0, 0.0, 0.0, -2.0, -4.0, -6.0, -7.0,
        -8.0, -9.0, -10.0, -11.0, -13.0, -15.0, -17.0, -19.0, -22.0, -26.0, -32.0)

    /** Uygulanan en büyük kazancı değil, bant kazançlarını döndürür (rapor ve test için). */
    fun process(x: FloatArray, amount: Double, warmth: Double, air: Double): DoubleArray {
        val lev = spectrum(x)
        val mid = 6..16 // 400 Hz – 4 kHz arası referans
        val shift = mid.map { lev[it] - TARGET[it] }.average()
        val raw = DoubleArray(FREQ.size) { i ->
            val want = TARGET[i] + shift - lev[i]
            when {
                FREQ[i] < 200 -> min(0.0, want) // temel frekansın altında yükseltilecek ses yok
                lev[i] < lev.max() - 62 -> min(0.0, want) // boş bandı açmak yalnızca hışırtı getirir
                else -> want
            }
        }
        val gain = DoubleArray(FREQ.size) { i ->
            var s = 0.0; var c = 0.0
            for (k in -3..3) { val w = 4.0 - abs(k); s += w * raw[(i + k).coerceIn(0, raw.size - 1)]; c += w }
            var g = (s / c * amount).coerceIn(-7.0, 7.0)
            val f = FREQ[i]
            g += warmth * 2.5 * exp(-(ln(f / 180) / 0.5).pow(2))
            if (raw[i] != 0.0 && lev[i] >= lev.max() - 62) g += air * 3.5 / (1 + (7000 / f).pow(3))
            g
        }
        fir(x, gain)
        return gain
    }

    fun spectrum(x: FloatArray): DoubleArray {
        val n = 8192
        val fft = Fft(n)
        val re = DoubleArray(n); val im = DoubleArray(n)
        val acc = DoubleArray(FREQ.size)
        val gate = rms(x) * 0.3
        val step = max(n / 2, x.size / 600) // uzun kayıtta 600 pencere yeter
        var pos = 0
        while (pos + n <= x.size) {
            var e = 0.0
            for (i in 0 until n) { val v = x[pos + i].toDouble(); e += v * v; re[i] = v * (0.5 - 0.5 * cos(2 * PI * i / n)); im[i] = 0.0 }
            if (e / n > gate * gate) {
                fft.forward(re, im)
                for (b in FREQ.indices) {
                    val lo = (FREQ[b] / 1.122 * n / SR).toInt(); val hi = max(lo + 1, (FREQ[b] * 1.122 * n / SR).toInt())
                    for (k in lo until hi) acc[b] += re[k] * re[k] + im[k] * im[k]
                }
            }
            pos += step
        }
        return DoubleArray(FREQ.size) { 10 * log10(acc[it] + 1e-9) }
    }

    /** Doğrusal fazlı FIR, overlap-add. */
    private fun fir(x: FloatArray, gainDb: DoubleArray) {
        val taps = 4096; val n = 16384
        val small = Fft(taps)
        val re = DoubleArray(taps); val im = DoubleArray(taps)
        for (k in 0..taps / 2) {
            val f = k.toDouble() * SR / taps
            val g = undb(interp(f, gainDb))
            re[k] = g; if (k in 1 until taps / 2) re[taps - k] = g
        }
        small.inverse(re, im)
        val hr = DoubleArray(n); val hi = DoubleArray(n)
        for (i in 0 until taps) hr[i] = re[(i + taps / 2) % taps] * (0.5 - 0.5 * cos(2 * PI * i / taps))
        val fft = Fft(n)
        fft.forward(hr, hi)
        val block = n - taps
        val src = x.copyOf(); x.fill(0f)
        val br = DoubleArray(n); val bi = DoubleArray(n)
        var p = 0
        while (p < src.size) {
            for (i in 0 until n) { br[i] = if (i < block && p + i < src.size) src[p + i].toDouble() else 0.0; bi[i] = 0.0 }
            fft.forward(br, bi)
            for (k in 0 until n) { val r = br[k] * hr[k] - bi[k] * hi[k]; bi[k] = br[k] * hi[k] + bi[k] * hr[k]; br[k] = r }
            fft.inverse(br, bi)
            for (i in 0 until n) { val o = p + i - taps / 2; if (o >= 0 && o < x.size) x[o] += br[i].toFloat() }
            p += block
        }
    }

    private fun interp(f: Double, g: DoubleArray): Double {
        if (f <= FREQ[0]) return g[0]
        if (f >= FREQ.last()) return g.last()
        var i = 0; while (FREQ[i + 1] < f) i++
        val u = ln(f / FREQ[i]) / ln(FREQ[i + 1] / FREQ[i])
        return g[i] + (g[i + 1] - g[i]) * u
    }
}

/** Dinamik işlemler. Giriş yaklaşık -20 LUFS'a getirilmiş olmalı. */
object Dynamics {
    /** S, Ş, Z seslerindeki sertliği yalnızca oluştuğu anda kısar. */
    fun deess(x: FloatArray, amount: Double) {
        val hp = arrayOf(Biquad.highpass(5200.0), Biquad.highpass(5200.0))
        var eh = 0.0; var ea = 0.0; var g = 1.0
        val c = coef(0.004); val at = coef(0.001); val rel = coef(0.04)
        for (i in x.indices) {
            val v = x[i].toDouble()
            val h = hp[0].next(v)
            val key = hp[1].next(h)
            eh = c * eh + (1 - c) * key * key
            ea = c * ea + (1 - c) * v * v
            val over = 10 * log10((eh + 1e-12) / (ea * 0.18 + 1e-5))
            val t = undb(-(over * 0.7).coerceIn(0.0, 10 * amount))
            val k = if (t < g) at else rel
            g = k * g + (1 - k) * t
            x[i] = (v - (1 - g) * h).toFloat()
        }
    }

    /** Yavaş seviye dengeleme + hızlı kompresör. En yüksek kazanç azaltmasını döndürür. */
    fun compress(x: FloatArray, amount: Double): Double {
        if (amount <= 0) return 0.0
        val cs = coef(0.4)
        var slow = 0.01
        var lev = 0.0
        val att = coef(0.006); val rel = coef(0.11)
        val fast = coef(0.003)
        var e = 0.0; var gr = 0.0; var worst = 0.0
        val thr = -22.0; val ratio = 1.5 + 3 * amount
        for (i in x.indices) {
            val v = x[i].toDouble()
            val p = v * v
            if (p > 1e-5 || slow > 1e-4) slow = max(cs * slow + (1 - cs) * p, 1e-6)
            // Cümleler arası ses farkı; sessizliği yükseltmemek için alt sınırlı.
            val want = if (slow > 5e-4) ((-20 - 10 * log10(slow)) * 0.5 * amount).coerceIn(-6.0, 5.0) else 0.0
            lev += (want - lev) * (1 - cs)
            val a = v * undb(lev)
            e = max(a * a, fast * e + (1 - fast) * a * a)
            val over = 10 * log10(e + 1e-12) - thr
            val t = if (over <= -4) 0.0 else if (over < 4) (over + 4).pow(2) / 16 * (1 - 1 / ratio) else over * (1 - 1 / ratio)
            val k = if (t > gr) att else rel
            gr = k * gr + (1 - k) * t
            worst = max(worst, gr)
            x[i] = (a * undb(-gr)).toFloat()
        }
        return worst
    }

    /** Hafif analog doygunluk ve üst harmonik parlaklığı. */
    fun color(x: FloatArray, drive: Double, air: Double) {
        val pre = Biquad.highpass(3000.0); val post = Biquad.highpass(6000.0)
        val d = 1 + 2.5 * drive
        for (i in x.indices) {
            val v = x[i].toDouble()
            val s = tanh(v * d) / d
            val h = pre.next(v)
            val ex = post.next(tanh(6 * h + 0.3) - 0.3) * 0.12 * air
            x[i] = (v + (s - v) * min(1.0, 0.4 + drive) + ex).toFloat()
        }
    }
}
