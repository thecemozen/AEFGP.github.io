package com.vokalstudyo.dsp

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin

class Stereo(val left: FloatArray, val right: FloatArray) { val size get() = left.size }

/** Sekiz hatlı geri beslemeli gecikme ağı: küçük stüdyo odasından geniş plate'e. */
class Reverb(seconds: Double) {
    private val lines = Array(8) { DoubleArray(DELAYS[it]) }
    private val pos = IntArray(8)
    private val g = DoubleArray(8) { 10.0.pow(-3.0 * DELAYS[it] / (seconds * SR)) }
    private val damp = DoubleArray(8)
    private val o = DoubleArray(8)
    private val pre = DoubleArray(SR * 22 / 1000)
    private var pp = 0
    private val hp = Biquad.highpass(280.0)
    private val lp = Biquad.lowpass(7500.0)
    private val ap = Array(3) { DoubleArray(AP[it]) }
    private val ai = IntArray(3)
    var left = 0.0; private set
    var right = 0.0; private set

    fun next(x: Double) {
        var s = pre[pp]; pre[pp] = lp.next(hp.next(x)); pp = (pp + 1) % pre.size
        for (k in 0..2) {
            val b = ap[k][ai[k]]; val v = s - 0.6 * b
            ap[k][ai[k]] = v; ai[k] = (ai[k] + 1) % AP[k]; s = b + 0.6 * v
        }
        var sum = 0.0
        for (k in 0..7) {
            damp[k] += 0.62 * (lines[k][pos[k]] - damp[k])
            o[k] = damp[k] * g[k]; sum += o[k]
        }
        sum *= 0.25
        for (k in 0..7) { lines[k][pos[k]] = s * 0.35 + o[k] - sum; pos[k] = (pos[k] + 1) % DELAYS[k] }
        left = o[0] - o[2] + o[4] - o[6]
        right = o[1] - o[3] + o[5] - o[7]
    }

    private companion object {
        val DELAYS = intArrayOf(1423, 1637, 1879, 2081, 2333, 2557, 2801, 3049)
        val AP = intArrayOf(229, 347, 523)
    }
}

object Space {
    /** x kuru sinyaldir ve sol kanal olarak yeniden kullanılır. */
    fun process(x: FloatArray, wet: Double, seconds: Double): Stereo {
        val r = x.copyOf()
        if (wet <= 0) return Stereo(x, r)
        val reverb = Reverb(seconds)
        val level = 0.55 * wet
        for (i in x.indices) {
            reverb.next(x[i].toDouble())
            x[i] += (level * reverb.left).toFloat()
            r[i] += (level * reverb.right).toFloat()
        }
        return Stereo(x, r)
    }
}

object Loudness {
    /** ITU-R BS.1770-4 kapılı bütünleşik ses yüksekliği (LUFS). Tek kanal için r = null. */
    fun integrated(l: FloatArray, r: FloatArray? = null): Double {
        val hop = SR / 10
        val parts = l.size / hop
        if (parts < 4) return if (l.isEmpty()) -120.0 else 20 * log10(rms(l) * (if (r != null) 1.414 else 1.0) + 1e-9) - 0.691
        val e = DoubleArray(parts)
        for (ch in listOfNotNull(l, r)) {
            val (a, b) = Biquad.kWeighting()
            for (p in 0 until parts) {
                var s = 0.0
                for (i in p * hop until (p + 1) * hop) { val v = b.next(a.next(ch[i].toDouble())); s += v * v }
                e[p] += s / hop
            }
        }
        val blocks = DoubleArray(parts - 3) { (e[it] + e[it + 1] + e[it + 2] + e[it + 3]) / 4 }
        fun lufs(p: Double) = -0.691 + 10 * log10(p + 1e-12)
        val abs = blocks.filter { lufs(it) > -70 }
        if (abs.isEmpty()) return -120.0
        val gate = lufs(abs.average()) - 10
        return lufs(abs.filter { lufs(it) > gate }.average())
    }

    /** Kazanç uygulayıp gerçek tepeyi (4x örnekleme) tavanın altında tutan ileri bakışlı sınırlayıcı. */
    fun limit(s: Stereo, gain: Double, ceilingDb: Double) {
        val n = s.size
        val ceil = undb(ceilingDb)
        val look = SR / 250 // 4 ms
        val need = FloatArray(n) { 1f }
        for (ch in arrayOf(s.left, s.right)) for (i in 0 until n) {
            ch[i] = (ch[i] * gain).toFloat()
        }
        for (ch in arrayOf(s.left, s.right)) for (i in 0 until n) {
            var p = abs(ch[i])
            // Ara örnekler yalnızca tavana yakınken hesaplanır.
            if (p > ceil * 0.6 && i >= 8 && i + 8 < n) for (row in INTERP) {
                var v = 0f
                for (k in 0 until 16) v += ch[i - 7 + k] * row[k]
                p = max(p, abs(v))
            }
            if (p > ceil) need[i] = min(need[i], (ceil / p).toFloat())
        }
        // Kayan minimum, ardından aynı uzunlukta ortalama: kazanç tepeye varmadan tam iner.
        // Tamponlar halka biçiminde: uzun kayıtta kayıt boyu ek bellek istemez.
        val q = IntArray(look + 2); var head = 0; var tail = 0
        val held = FloatArray(look) { 1f }
        val rel = coef(0.06)
        var env = 1.0
        var sum = look.toDouble()
        for (i in 0 until n + look) {
            if (i < n) { while (tail > head && need[q[(tail - 1) % q.size]] >= need[i]) tail--; q[tail++ % q.size] = i }
            val c = i - look
            if (c < 0) continue
            while (q[head % q.size] < c) head++
            val t = need[q[head % q.size]].toDouble()
            env = if (t < env) t else rel * env + (1 - rel) * t
            sum += env.toFloat() - held[c % look]
            held[c % look] = env.toFloat()
            val g = min(sum / look, need[c].toDouble()).toFloat()
            s.left[c] *= g; s.right[c] *= g
        }
    }

    fun truePeak(ch: FloatArray): Double {
        var p = peak(ch)
        for (i in 8 until ch.size - 8) if (abs(ch[i]) > p * 0.5) for (row in INTERP) {
            var v = 0f
            for (k in 0 until 16) v += ch[i - 7 + k] * row[k]
            p = max(p, abs(v).toDouble())
        }
        return p
    }

    private val INTERP = Array(3) { q ->
        val frac = (q + 1) / 4.0
        FloatArray(16) { k ->
            val t = k - 7 - frac
            (sin(PI * t) / (PI * t) * (0.5 + 0.5 * cos(PI * t / 8.5))).toFloat()
        }
    }
}
