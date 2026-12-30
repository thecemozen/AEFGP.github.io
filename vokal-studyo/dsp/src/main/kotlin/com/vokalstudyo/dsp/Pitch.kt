package com.vokalstudyo.dsp

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

const val PITCH_HOP = SR / 200 // 5 ms

fun hzToMidi(f: Double) = 69 + 12 * ln(f / 440) / ln(2.0)
fun midiToHz(m: Double) = 440 * 2.0.pow((m - 69) / 12)

/** Tek sesli kayıt için perde izleyici: YIN adayları + Viterbi yolu. Sessiz/ünsüz karelerde 0 Hz. */
object PitchTracker {
    private const val DEC = 4
    private const val FMIN = 65.0
    private const val FMAX = 1100.0
    private const val CANDS = 5

    fun track(x: FloatArray, progress: (Double) -> Unit): FloatArray {
        val lp = arrayOf(Biquad.lowpass(2400.0), Biquad.lowpass(2400.0))
        val low = FloatArray(x.size) { lp[1].next(lp[0].next(x[it].toDouble())).toFloat() }
        val y = FloatArray(x.size / DEC) { low[it * DEC] }
        val rate = SR / DEC
        val tauMax = (rate / FMIN).toInt()
        val tauMin = (rate / FMAX).toInt()
        val w = rate / 40
        val frames = x.size / PITCH_HOP
        val hop = PITCH_HOP / DEC
        val floorRms = max(1e-4, rms(y) * 0.02)

        val freq = Array(frames) { FloatArray(CANDS) }
        val cost = Array(frames) { FloatArray(CANDS) }
        val count = IntArray(frames)
        val d = DoubleArray(tauMax + 2)
        for (f in 0 until frames) {
            val s = f * hop - (w + tauMax) / 2
            if (s < 0 || s + w + tauMax + 2 > y.size) continue
            var e = 0.0
            for (i in s until s + w) e += y[i].toDouble() * y[i]
            if (sqrt(e / w) < floorRms) continue
            var run = 0.0
            d[0] = 1.0
            for (t in 1..tauMax + 1) {
                var acc = 0f
                for (i in s until s + w) { val q = y[i] - y[i + t]; acc += q * q }
                run += acc
                d[t] = if (run > 0) acc * t / run else 1.0
            }
            for (t in tauMin..tauMax) {
                if (d[t] < 0.6 && d[t] <= d[t - 1] && d[t] < d[t + 1]) {
                    val den = d[t - 1] - 2 * d[t] + d[t + 1]
                    val off = if (den > 1e-12) 0.5 * (d[t - 1] - d[t + 1]) / den else 0.0
                    // Uzun periyoda küçük ceza: alt oktava düşmeyi önler.
                    val c = (d[t] + 0.12 * t / tauMax).toFloat()
                    var slot = count[f]
                    if (slot == CANDS) {
                        slot = (0 until CANDS).maxByOrNull { cost[f][it] }!!
                        if (cost[f][slot] <= c) continue
                    } else count[f]++
                    freq[f][slot] = (rate / (t + off)).toFloat(); cost[f][slot] = c
                }
            }
            if (f and 255 == 0) progress(0.9 * f / frames)
        }

        // Viterbi; son durum "perdesiz".
        val u = CANDS
        val back = Array(frames) { IntArray(CANDS + 1) }
        var prev = FloatArray(CANDS + 1) { if (it == u) 0f else 1e9f }
        for (f in 1 until frames) {
            val cur = FloatArray(CANDS + 1) { 1e9f }
            for (j in 0..u) {
                if (j < u && j >= count[f]) continue
                val local = if (j == u) 0.32f else cost[f][j]
                var best = Float.MAX_VALUE; var arg = u
                for (i in 0..u) {
                    if (prev[i] >= 1e8f) continue
                    val tr = when {
                        i == u && j == u -> 0f
                        i == u || j == u -> 0.25f
                        else -> (1.6 * abs(ln((freq[f][j] / freq[f - 1][i]).toDouble()) / ln(2.0))).toFloat()
                    }
                    if (prev[i] + tr < best) { best = prev[i] + tr; arg = i }
                }
                cur[j] = best + local; back[f][j] = arg
            }
            val m = cur.min()
            for (i in cur.indices) if (cur[i] < 1e8f) cur[i] -= m
            prev = cur
        }
        val out = FloatArray(frames)
        var s = prev.indices.minByOrNull { prev[it] } ?: u
        for (f in frames - 1 downTo 0) {
            if (s != u) out[f] = freq[f][s]
            s = back[f][s]
        }
        refine(low, out)
        // 40 ms'den kısa perdeli adacıkları güvenme.
        var f = 0
        while (f < frames) {
            if (out[f] > 0) { val a = f; while (f < frames && out[f] > 0) f++; if (f - a < 8) out.fill(0f, a, f) } else f++
        }
        progress(1.0)
        return out
    }

    /** Periyodu tam örnekleme hızında inceltir (birkaç sentlik doğruluk için). */
    private fun refine(x: FloatArray, f0: FloatArray) {
        val r = 4
        val d = DoubleArray(2 * r + 1)
        for (f in f0.indices) {
            if (f0[f] <= 0) continue
            val t0 = (SR / f0[f]).roundToInt()
            val w = max(960, 2 * t0)
            val s = f * PITCH_HOP - (w + t0) / 2
            if (s < 0 || s + w + t0 + r >= x.size) continue
            var b = 0
            for (k in -r..r) {
                var acc = 0.0
                var i = s
                while (i < s + w) { val q = x[i] - x[i + t0 + k]; acc += q * q; i += 2 }
                d[k + r] = acc
                if (acc < d[b]) b = k + r
            }
            if (b == 0 || b == 2 * r) continue
            val den = d[b - 1] - 2 * d[b] + d[b + 1]
            if (den > 0) f0[f] = (SR / (t0 + b - r + 0.5 * (d[b - 1] - d[b + 1]) / den)).toFloat()
        }
    }
}

/** Ton: root 0=Do … 11=Si. Kromatik için root = -1. */
data class Key(val root: Int, val minor: Boolean) {
    val chromatic get() = root < 0
    fun allows(note: Int): Boolean = chromatic || (if (minor) MINOR else MAJOR)[Math.floorMod(note - root, 12)]

    override fun toString() = if (chromatic) "Kromatik" else NAMES[root] + if (minor) " minör" else " majör"

    companion object {
        val CHROMATIC = Key(-1, false)
        val NAMES = arrayOf("Do", "Do#", "Re", "Mib", "Mi", "Fa", "Fa#", "Sol", "Sol#", "La", "Sib", "Si")
        private fun mask(vararg i: Int) = BooleanArray(12) { it in i }
        private val MAJOR = mask(0, 2, 4, 5, 7, 9, 11)
        private val MINOR = mask(0, 2, 3, 5, 7, 8, 10, 11) // doğal + armonik yedili
        private val PMAJ = doubleArrayOf(6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88)
        private val PMIN = doubleArrayOf(6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17)

        /** Krumhansl profilleriyle ton kestirimi. Belirsizse kromatik döner. */
        fun detect(hist: DoubleArray): Key {
            if (hist.sum() < 400 || hist.count { it > hist.sum() * 0.03 } < 4) return CHROMATIC // < 2 sn ya da çok az nota
            var best = -2.0; var key = CHROMATIC
            for (r in 0 until 12) for (m in 0..1) {
                val p = if (m == 1) PMIN else PMAJ
                val c = corr(DoubleArray(12) { hist[(it + r) % 12] }, p)
                if (c > best) { best = c; key = Key(r, m == 1) }
            }
            return if (best > 0.6) key else CHROMATIC
        }

        private fun corr(a: DoubleArray, b: DoubleArray): Double {
            val ma = a.average(); val mb = b.average()
            var ab = 0.0; var aa = 0.0; var bb = 0.0
            for (i in a.indices) { ab += (a[i] - ma) * (b[i] - mb); aa += (a[i] - ma).pow(2); bb += (b[i] - mb).pow(2) }
            return if (aa * bb > 0) ab / sqrt(aa * bb) else 0.0
        }
    }
}

class TuneResult(val key: Key, val meanErrorCents: Double, val correctedErrorCents: Double, val voicedRatio: Double)

/** Notaya oturtma: hedef nota yolu + vibratoyu koruyan düzeltme eğrisi + PSOLA. */
class Tuner(private val strength: Double, private val forcedKey: Key?) {
    fun process(x: FloatArray, progress: (Double) -> Unit): TuneResult {
        val f0 = PitchTracker.track(x) { progress(0.7 * it) }
        val frames = f0.size
        val midi = DoubleArray(frames) { if (f0[it] > 0) hzToMidi(f0[it].toDouble()) else Double.NaN }
        val voiced = midi.count { !it.isNaN() }
        if (voiced < 20) return TuneResult(forcedKey ?: Key.CHROMATIC, 0.0, 0.0, 0.0)

        // Kayıt topluca pes/tiz olabilir: hangi notanın kastedildiğine bu kayma çıkarılarak karar verilir.
        // Dağınık hatada (focus düşük) ortak kaymadan söz edilemez.
        var cs = 0.0; var sn = 0.0; var steadyN = 0
        val steady = BooleanArray(frames) { it >= 6 && it < frames - 6 && abs(midi[it + 6] - midi[it - 6]) < 0.35 }
        for (f in 0 until frames) if (steady[f] && !midi[f].isNaN()) {
            cs += cos(2 * PI * midi[f]); sn += sin(2 * PI * midi[f]); steadyN++
        }
        val focus = if (steadyN > 0) hypot(cs, sn) / steadyN else 0.0
        val offset = if (steadyN > 200 && focus > 0.6) atan2(sn, cs) / (2 * PI) else 0.0
        for (f in 0 until frames) midi[f] -= offset

        val hist = DoubleArray(12)
        for (f in 0 until frames) if (steady[f] && !midi[f].isNaN()) hist[Math.floorMod(midi[f].roundToInt(), 12)] += 1.0
        val key = forcedKey ?: Key.detect(hist)
        val notes = notePath(midi, key, if (forcedKey != null) 1.2 else 0.35)

        val amount = 1 - (1 - strength).pow(2)
        val sigma = (0.090 + (0.006 - 0.090) * strength * strength) * 200 // kare cinsinden
        val shift = smooth(DoubleArray(frames) { if (midi[it].isNaN()) Double.NaN else notes[it] - midi[it] - offset }, sigma)
        var before = 0.0; var after = 0.0
        for (f in 0 until frames) if (!shift[f].isNaN()) {
            shift[f] = (shift[f] * amount).coerceIn(-3.0, 3.0)
            val err = notes[f] - midi[f] - offset
            before += abs(err); after += abs(err - shift[f])
        }
        progress(0.8)
        if (strength > 0) Psola.shift(x, f0, shift)
        progress(1.0)
        return TuneResult(key, 100 * before / voiced, 100 * after / voiced, voiced.toDouble() / frames)
    }

    private fun notePath(midi: DoubleArray, key: Key, outPenalty: Double): IntArray {
        val lo = 30; val n = 62
        val back = Array(midi.size) { ByteArray(n) }
        var prev = DoubleArray(n)
        for (f in midi.indices) {
            val m = midi[f]
            val best = prev.indices.minByOrNull { prev[it] }!!
            val jump = prev[best] + if (m.isNaN()) 0.0 else 2.2
            val cur = DoubleArray(n)
            for (j in 0 until n) {
                val stay = prev[j] <= jump
                back[f][j] = (if (stay) j else best).toByte()
                cur[j] = (if (stay) prev[j] else jump) - prev[best]
                if (!m.isNaN()) {
                    val e = abs(m - (j + lo))
                    cur[j] += min(e * e, 4 * e) + if (key.allows(j + lo)) 0.0 else outPenalty * 0.5
                }
            }
            prev = cur
        }
        val out = IntArray(midi.size)
        var s = prev.indices.minByOrNull { prev[it] }!!
        for (f in midi.indices.reversed()) { out[f] = s + lo; s = back[f][s].toInt() }
        return out
    }

    private fun smooth(c: DoubleArray, sigma: Double): DoubleArray {
        val r = (3 * sigma).toInt()
        val k = DoubleArray(r + 1) { exp(-0.5 * (it / sigma).pow(2)) }
        return DoubleArray(c.size) { f ->
            if (c[f].isNaN()) Double.NaN else {
                var s = c[f]; var w = 1.0
                // Sessizliği aşma: komşu heceler birbirini etkilemesin.
                for (dir in intArrayOf(-1, 1)) for (j in 1..r) {
                    val i = f + dir * j
                    if (i < 0 || i >= c.size || c[i].isNaN()) break
                    s += k[j] * c[i]; w += k[j]
                }
                s / w
            }
        }
    }
}

/** Zaman-bölgesi perde kaydırma; formantları (ses rengini) korur. */
object Psola {
    fun shift(x: FloatArray, f0: FloatArray, semis: DoubleArray) {
        val src = x.copyOf()
        var f = 0
        while (f < f0.size) {
            if (f0[f] <= 0) { f++; continue }
            val a = f
            while (f < f0.size && f0[f] > 0) f++
            segment(src, x, a * PITCH_HOP, min(x.size, f * PITCH_HOP), f0, semis)
        }
    }

    private fun period(f0: FloatArray, pos: Int): Double {
        val p = pos.toDouble() / PITCH_HOP
        val i = p.toInt().coerceIn(0, f0.size - 1); val j = min(i + 1, f0.size - 1)
        if (f0[i] <= 0) return if (f0[max(0, i - 1)] > 0) SR / f0[max(0, i - 1)].toDouble() else SR / 200.0
        val b = if (f0[j] > 0) f0[j] else f0[i]
        return SR / (f0[i] + (b - f0[i]) * (p - i).coerceIn(0.0, 1.0))
    }

    private fun segment(src: FloatArray, dst: FloatArray, a: Int, b: Int, f0: FloatArray, semis: DoubleArray) {
        val t0 = period(f0, a).toInt()
        if (b - a < 4 * t0) return
        // İlk işaret: en güçlü tepe. Sonrakiler: önceki periyotla en iyi örtüşen yer.
        var first = a
        for (i in a until a + t0) if (abs(src[i]) > abs(src[first])) first = i
        // İşaretler kesirlidir: yuvarlama hatası periyotlar boyunca birikip tiz notaları pürüzlendirir.
        var m = first.toDouble()
        val marks = ArrayList<Double>()
        while (m < b) {
            marks.add(m)
            val t = period(f0, m.toInt())
            val h = (t / 2).toInt(); val r = max(2, (t / 10).toInt())
            val c0 = m.roundToInt(); val lag = t.roundToInt()
            val score = DoubleArray(2 * r + 1)
            var best = 0
            for (k in score.indices) {
                val c = c0 + lag + k - r
                if (c0 - h < 0 || c + h >= src.size) { score[k] = -1e30; continue }
                var xy = 0.0; var yy = 1e-9
                for (i in -h..h) { xy += src[c0 + i] * src[c + i]; yy += src[c + i] * src[c + i] }
                score[k] = xy / sqrt(yy)
                if (score[k] > score[best]) best = k
            }
            m += if (best == 0 || best == 2 * r || score[best - 1] < -1e29 || score[best + 1] < -1e29) t else {
                val den = score[best - 1] - 2 * score[best] + score[best + 1]
                lag + best - r + if (den < 0) 0.5 * (score[best - 1] - score[best + 1]) / den else 0.0
            }
        }
        if (marks.size < 4) return

        val len = b - a
        val acc = FloatArray(len); val norm = FloatArray(len)
        var ts = marks[0]
        var k = 0
        while (ts < b) {
            while (k + 1 < marks.size && abs(marks[k + 1] - ts) <= abs(marks[k] - ts)) k++
            val t = period(f0, marks[k].toInt())
            val w = t.toInt()
            val delta = marks[k] - ts
            val whole = floor(delta).toInt(); val u = (delta - whole).toFloat()
            val from = max(a, ceil(ts - w).toInt()); val to = min(b - 1, floor(ts + w).toInt())
            for (o in from..to) {
                val q = o + whole
                if (q < 1 || q + 2 >= src.size) continue
                val g = (0.5 + 0.5 * cos(PI * (o - ts) / (w + 1))).toFloat()
                val y0 = src[q - 1]; val y1 = src[q]; val y2 = src[q + 1]; val y3 = src[q + 2]
                val c1 = 0.5f * (y2 - y0)
                val c2 = y0 - 2.5f * y1 + 2 * y2 - 0.5f * y3
                val c3 = 0.5f * (y3 - y0) + 1.5f * (y1 - y2)
                acc[o - a] += g * (((c3 * u + c2) * u + c1) * u + y1); norm[o - a] += g
            }
            val sh = semis[(marks[k] / PITCH_HOP).toInt().coerceIn(0, semis.size - 1)]
            ts += t / 2.0.pow((if (sh.isNaN()) 0.0 else sh) / 12)
        }
        val fade = min(t0 * 2, len / 4)
        for (o in 0 until len) {
            if (norm[o] < 0.2f) continue
            val y = acc[o] / norm[o]
            val g = min(1f, min(o, len - 1 - o).toFloat() / fade)
            dst[a + o] = src[a + o] * (1 - g) + y * g
        }
    }
}
