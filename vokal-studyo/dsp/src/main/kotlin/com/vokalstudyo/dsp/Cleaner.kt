package com.vokalstudyo.dsp

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

/** Arka plan gürültüsü ve oda yankısını frekans bandı başına kestirip bastırır. */
class Cleaner(private val strength: Double) {
    private val n = 2048
    private val hop = 512
    private val bins = n / 2 + 1
    private val fft = Fft(n)
    private val win = DoubleArray(n) { sin(PI * (it + 0.5) / n) }

    var noiseDb = -120.0; private set
    var roomSeconds = 0.0; private set

    fun process(x: FloatArray, progress: (Double) -> Unit) {
        if (strength <= 0.0 || x.size < 4 * n) return
        val frames = (x.size + n) / hop + 1
        val re = DoubleArray(n); val im = DoubleArray(n)

        // 1. geçiş: band başına yumuşatılmış gücün histogramı.
        val levels = 160
        val hist = Array(bins) { IntArray(levels) }
        val smooth = DoubleArray(bins)
        val env = DoubleArray(frames)
        var used = 0
        for (f in 0 until frames) {
            load(x, f, re, im)
            var e = 0.0
            for (k in 1 until bins) e += re[k] * re[k] + im[k] * im[k]
            env[f] = 10 * log10(e / n / n * 2 + 1e-16)
            if (env[f] > -95) {
                val first = used == 0
                used++
                for (k in 0 until bins) {
                    val p = re[k] * re[k] + im[k] * im[k]
                    smooth[k] = if (first) p else 0.85 * smooth[k] + 0.15 * p
                    hist[k][(10 * log10(smooth[k] + 1e-12) + 110).toInt().coerceIn(0, levels - 1)]++
                }
            }
            if (f and 255 == 0) progress(0.35 * f / frames)
        }
        if (used < 20) return
        val noise = DoubleArray(bins)
        val want = (used * 0.08).toInt()
        for (k in 0 until bins) {
            var acc = 0; var l = 0
            while (l < levels - 1 && acc + hist[k][l] <= want) { acc += hist[k][l]; l++ }
            noise[k] = 10.0.pow((l + 0.5 - 110) / 10) * BIAS
        }
        val ns = DoubleArray(bins)
        for (k in 0 until bins) {
            var s = 0.0; var c = 0
            for (j in max(0, k - 2)..min(bins - 1, k + 2)) { s += ln(noise[j]); c++ }
            ns[k] = exp(s / c)
        }
        noiseDb = 10 * log10(ns.sum() / n / n * 2 + 1e-16)

        roomSeconds = estimateDecay(env)
        // Kuru kayıtta konuşmanın kendi sönümü de ~0.2 s görünür; onu yankı sayma.
        val wet = ((roomSeconds - 0.22) / 0.3).coerceIn(0.0, 1.0) * strength
        val delay = 5
        val late = wet * 10.0.pow(-6.0 * delay * hop / SR / max(roomSeconds, 0.2))

        // 2. geçiş: log-spektral MMSE kazancı.
        val floor = undb(-6 - 20 * strength)
        val over = 0.8 + 0.9 * strength
        val past = Array(delay) { DoubleArray(bins) }
        val rev = DoubleArray(bins)
        val prev = DoubleArray(bins)
        val g = DoubleArray(bins)
        val out = FloatArray(x.size)
        for (f in 0 until frames) {
            load(x, f, re, im)
            val old = past[f % delay]
            for (k in 0 until bins) {
                val p = re[k] * re[k] + im[k] * im[k]
                rev[k] = 0.6 * rev[k] + 0.4 * late * old[k]
                old[k] = p
                val d = over * ns[k] + rev[k] + 1e-12
                val post = min(p / d, 1e4)
                val prio = max(0.95 * prev[k] / d + 0.05 * max(post - 1, 0.0), 1e-3)
                val v = prio / (1 + prio) * post
                val gain = min(1.0, prio / (1 + prio) * exp(0.5 * expInt(v)))
                prev[k] = gain * gain * p
                g[k] = max(gain, floor)
            }
            for (k in 0 until bins) {
                val s = (g[max(0, k - 1)] + 2 * g[k] + g[min(bins - 1, k + 1)]) / 4
                re[k] *= s; im[k] *= s
                if (k in 1 until n / 2) { re[n - k] = re[k]; im[n - k] = -im[k] }
            }
            fft.inverse(re, im)
            val o = f * hop - n + hop
            for (i in 0 until n) { val j = o + i; if (j >= 0 && j < out.size) out[j] += (re[i] * win[i] * 0.5).toFloat() }
            if (f and 255 == 0) progress(0.35 + 0.65 * f / frames)
        }
        out.copyInto(x)
    }

    private fun load(x: FloatArray, f: Int, re: DoubleArray, im: DoubleArray) {
        val o = f * hop - n + hop
        for (i in 0 until n) { val j = o + i; re[i] = if (j >= 0 && j < x.size) x[j] * win[i] else 0.0; im[i] = 0.0 }
        fft.forward(re, im)
    }

    /** Cümle sonlarındaki sönüm eğiminden yaklaşık yankı süresi (RT60). */
    private fun estimateDecay(env: DoubleArray): Double {
        val found = ArrayList<Double>()
        val dt = hop.toDouble() / SR
        val top = env.sorted()[(env.size * 0.95).toInt().coerceAtMost(env.size - 1)]
        val bottom = noiseDb + 8
        var i = 1
        while (i < env.size - 1) {
            if (env[i] > top - 20 && env[i] >= env[i - 1] && env[i] > env[i + 1]) {
                var j = i
                while (j + 1 < env.size && env[j + 1] < env[j] + 0.5 && env[j + 1] > bottom) j++
                val drop = env[i] - env[j]
                if (drop > 18 && j - i >= 5) {
                    // İlk 6 dB sesin kesilmesidir; oda kuyruğu ondan sonra başlar.
                    var s = i; while (env[s] > env[i] - 6) s++
                    if (j - s >= 4) found.add((60 * (j - s) * dt / max(1.0, env[s] - env[j])).coerceIn(0.05, 1.5))
                }
                i = max(j, i + 1)
            } else i++
        }
        if (found.size < 2) return 0.0
        found.sort()
        return found[found.size / 2]
    }

    private fun expInt(x: Double): Double {
        if (x < 1e-6) return 13.2
        if (x <= 1) return -ln(x) - 0.57721566 + x * (0.99999193 + x * (-0.24991055 + x * (0.05519968 + x * (-0.00976004 + x * 0.00107857))))
        val a = x * x + 2.334733 * x + 0.250621
        val b = x * x + 3.330657 * x + 1.681534
        return exp(-x) / x * a / b
    }

    companion object {
        /** %8'lik dilimden ortalama güce geçiş; beyaz gürültüyle kalibre edildi (CleanerTest). */
        const val BIAS = 2.0
    }
}

/** Cümle aralarında kalan nefes ve oda sesini yumuşakça kısar. */
fun expander(x: FloatArray, amount: Double) {
    if (amount <= 0) return
    val hop = SR / 200
    val frames = x.size / hop + 1
    val lev = DoubleArray(frames) { f ->
        var s = 0.0; var c = 0
        for (i in f * hop until min(x.size, (f + 1) * hop)) { s += x[i].toDouble() * x[i]; c++ }
        10 * log10(s / max(1, c) + 1e-12)
    }
    val loud = lev.sorted()[(frames * 0.9).toInt().coerceAtMost(frames - 1)]
    val thr = loud - 34
    val target = DoubleArray(frames) { f ->
        var m = -120.0
        for (k in max(0, f - 4)..min(frames - 1, f + 4)) m = max(m, lev[k]) // 20 ms ileri bakış: hece başını yeme
        -min(14.0 * amount, max(0.0, (thr - m) * amount))
    }
    var g = target[0]
    val open = coef(0.006); val close = coef(0.09)
    for (i in x.indices) {
        val t = target[i / hop]
        val c = if (t > g) open else close
        g = c * g + (1 - c) * t
        if (abs(g) > 0.01) x[i] = (x[i] * undb(g)).toFloat()
    }
}
