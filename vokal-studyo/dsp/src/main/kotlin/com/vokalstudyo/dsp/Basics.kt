package com.vokalstudyo.dsp

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.log10
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

/** Motorun iç örnekleme hızı. */
const val SR = 48000

fun db(x: Double) = 20 * log10(x.coerceAtLeast(1e-10))
fun undb(x: Double) = 10.0.pow(x / 20)

/** Üstel yumuşatma katsayısı. */
fun coef(seconds: Double, rate: Double = SR.toDouble()) = exp(-1.0 / (seconds * rate))

class Biquad(private val b0: Double, private val b1: Double, private val b2: Double,
             private val a1: Double, private val a2: Double) {
    private var z1 = 0.0
    private var z2 = 0.0

    fun next(x: Double): Double {
        val y = b0 * x + z1
        z1 = b1 * x - a1 * y + z2
        z2 = b2 * x - a2 * y
        return y
    }

    fun run(x: FloatArray) {
        for (i in x.indices) x[i] = next(x[i].toDouble()).toFloat()
    }

    companion object {
        private const val Q = 0.7071067811865476

        fun highpass(f: Double, q: Double = Q): Biquad {
            val w = 2 * PI * f / SR; val c = cos(w); val al = sin(w) / (2 * q); val a0 = 1 + al
            return Biquad((1 + c) / 2 / a0, -(1 + c) / a0, (1 + c) / 2 / a0, -2 * c / a0, (1 - al) / a0)
        }

        fun lowpass(f: Double, q: Double = Q): Biquad {
            val w = 2 * PI * f / SR; val c = cos(w); val al = sin(w) / (2 * q); val a0 = 1 + al
            return Biquad((1 - c) / 2 / a0, (1 - c) / a0, (1 - c) / 2 / a0, -2 * c / a0, (1 - al) / a0)
        }

        /** ITU-R BS.1770 K-ağırlıklandırması (48 kHz katsayıları). */
        fun kWeighting() = arrayOf(
            Biquad(1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585),
            Biquad(1.0, -2.0, 1.0, -1.99004745483398, 0.99007225036621),
        )
    }
}

/** Pencerelenmiş sinc ile örnekleme hızı dönüşümü. */
fun resample(x: FloatArray, from: Int, to: Int): FloatArray {
    if (from == to) return x
    val half = 24
    val phases = 512
    val cutoff = minOf(1.0, to.toDouble() / from) * 0.95
    val span = if (to < from) (half / cutoff).toInt() + 1 else half
    val taps = 2 * span
    val table = Array(phases + 1) { p ->
        val frac = p.toDouble() / phases
        val row = FloatArray(taps)
        var sum = 0.0
        for (k in 0 until taps) {
            val t = k - span + 1 - frac
            val s = if (abs(t) < 1e-9) 1.0 else sin(PI * cutoff * t) / (PI * cutoff * t)
            val u = t / span
            val w = if (abs(u) >= 1) 0.0 else 0.42 + 0.5 * cos(PI * u) + 0.08 * cos(2 * PI * u)
            row[k] = (s * w).toFloat(); sum += s * w
        }
        for (k in 0 until taps) row[k] = (row[k] / sum).toFloat()
        row
    }
    val out = FloatArray((x.size.toLong() * to / from).toInt())
    val step = from.toDouble() / to
    for (i in out.indices) {
        val pos = i * step
        val base = floor(pos).toInt()
        val row = table[((pos - base) * phases + 0.5).toInt()]
        var acc = 0f
        for (k in 0 until taps) {
            val j = base + k - span + 1
            if (j >= 0 && j < x.size) acc += x[j] * row[k]
        }
        out[i] = acc
    }
    return out
}

fun peak(x: FloatArray): Double { var p = 0f; for (v in x) { val a = abs(v); if (a > p) p = a }; return p.toDouble() }
fun rms(x: FloatArray): Double { var s = 0.0; for (v in x) s += v.toDouble() * v; return sqrt(s / x.size.coerceAtLeast(1)) }
