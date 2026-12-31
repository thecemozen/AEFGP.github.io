package com.vokalstudyo.dsp

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

enum class Vibe(val title: String, val speed: Double, val reverb: Double) {
    SLOWED_REVERB("Slowed + Reverb", 0.82, 0.4),
    NIGHTCORE("Nightcore", 1.25, 0.0),
    SLOWED("Slowed", 0.82, 0.0),
    SPED_UP("Sped Up", 1.15, 0.0),
    ORIGINAL("Orijinal", 1.0, 0.0),
}

/** Stereo kaynak; şarkının tamamı belleğe alınmasın diye parça parça okunur. */
interface StereoSource {
    val frames: Int
    val rate: Int
    /** [from, from+n) aralığını iç içe L,R olarak doldurur. Aralık her zaman dosyanın içindedir. */
    fun read(from: Int, n: Int, out: FloatArray)
}

/**
 * Plak gibi hız değiştirme (perde de hızla birlikte kayar) + reverb + sınırlayıcı.
 * Aynı motor hem canlı dinlemede hem dışa aktarmada kullanılır; speed ve reverb çalarken değişebilir.
 */
class VibeEngine(private val src: StereoSource) {
    @Volatile var speed = 1.0
    @Volatile var reverb = 0.0
    /** Kaynaktaki konum, kare. */
    @Volatile var position = 0.0; private set

    private var space = Reverb(3.2)
    private var limiter = StereoLimiter(-1.0)
    private var wet = 0.0
    private var tail = 0
    private var builtFor = -1.0
    private val table = Array(PHASES + 1) { FloatArray(TAPS) }
    private var buf = FloatArray(0)

    fun seek(frame: Double) {
        position = frame.coerceIn(0.0, src.frames.toDouble())
        space = Reverb(3.2); limiter = StereoLimiter(-1.0); tail = 0
    }

    /** n kareyi out'a (iç içe L,R) yazar; üretilen kare sayısını döndürür, 0 = bitti. */
    fun render(out: FloatArray, n: Int): Int {
        val step = src.rate.toDouble() / SR * speed.coerceIn(0.25, 4.0)
        if (step != builtFor) build(step)
        val target = reverb.coerceIn(0.0, 1.0)
        var made = 0
        if (position < src.frames) {
            made = min(n, max(1, ceil((src.frames - position) / step).toInt()))
            val first = floor(position).toInt() - HALF + 1
            val need = (made * step).toInt() + TAPS + 2
            if (buf.size < need * 2) buf = FloatArray(need * 2)
            fill(first, need)
            for (i in 0 until made) {
                val p = position + i * step
                val b = floor(p).toInt()
                val f = (p - b) * PHASES; val q = f.toInt(); val u = (f - q).toFloat()
                val a = table[q]; val c = table[q + 1]
                var o = (b - HALF + 1 - first) * 2
                var l = 0f; var r = 0f
                for (k in 0 until TAPS) { val w = a[k] + u * (c[k] - a[k]); l += buf[o] * w; r += buf[o + 1] * w; o += 2 }
                out[2 * i] = l; out[2 * i + 1] = r
            }
            position = min(src.frames.toDouble(), position + made * step)
        }
        // Şarkı bitince reverb kuyruğunun sönmesine izin ver.
        val tailMax = if (wet > 0.01) SR * 3 else LOOK
        val extra = min(n - made, tailMax - tail)
        if (extra > 0 && position >= src.frames) { out.fill(0f, 2 * made, 2 * (made + extra)); made += extra; tail += extra }

        for (i in 0 until made) {
            wet += (target - wet) * 0.0005 // sürgü oynarken cızırdamasın
            var l = out[2 * i].toDouble(); var r = out[2 * i + 1].toDouble()
            space.next((l + r) * 0.5)
            // Reverb enerji ekler; ses yüksekliği aynı kalsın diye toplam kısılır.
            val trim = 1 / (1 + 0.85 * wet)
            val dry = (1 - 0.35 * wet) * trim; val send = 1.6 * wet * trim
            l = l * dry + send * space.left; r = r * dry + send * space.right
            limiter.next(l, r)
            out[2 * i] = limiter.left.toFloat(); out[2 * i + 1] = limiter.right.toFloat()
        }
        return made
    }

    private fun fill(first: Int, need: Int) {
        val a = max(first, 0); val b = min(first + need, src.frames)
        buf.fill(0f, 0, need * 2)
        if (b <= a) return
        if (a == first) src.read(a, b - a, buf) else {
            val t = FloatArray((b - a) * 2); src.read(a, b - a, t); t.copyInto(buf, (a - first) * 2)
        }
    }

    /** Hızlandırırken bandı daraltır; yoksa tizler cızırtıya dönüşür. */
    private fun build(step: Double) {
        val cut = min(1.0, 1 / step) * 0.94
        for (p in 0..PHASES) {
            val frac = p.toDouble() / PHASES
            var sum = 0.0
            for (k in 0 until TAPS) {
                val t = k - HALF + 1 - frac
                val s = if (abs(t) < 1e-9) 1.0 else sin(PI * cut * t) / (PI * cut * t)
                val u = t / HALF
                val v = s * (0.42 + 0.5 * cos(PI * u) + 0.08 * cos(2 * PI * u)).coerceAtLeast(0.0)
                table[p][k] = v.toFloat(); sum += v
            }
            for (k in 0 until TAPS) table[p][k] = (table[p][k] / sum).toFloat()
        }
        builtFor = step
    }

    private companion object { const val HALF = 24; const val TAPS = 48; const val PHASES = 256; const val LOOK = SR / 250 }
}

/** Akışta çalışan 4 ms ileri bakışlı sınırlayıcı. */
class StereoLimiter(ceilingDb: Double) {
    private val ceil = undb(ceilingDb)
    private val look = SR / 250
    private val dl = DoubleArray(look); private val dr = DoubleArray(look)
    private val held = DoubleArray(look) { 1.0 }
    private val need = DoubleArray(look + 1); private val at = LongArray(look + 1)
    private var head = 0L; private var tail = 0L; private var n = 0L
    private var env = 1.0; private var sum = look.toDouble()
    private val rel = coef(0.12)
    var left = 0.0; private set
    var right = 0.0; private set

    fun next(l: Double, r: Double) {
        val size = need.size
        val p = max(abs(l), abs(r))
        val g = if (p > ceil) ceil / p else 1.0
        while (tail > head && need[((tail - 1) % size).toInt()] >= g) tail--
        need[(tail % size).toInt()] = g; at[(tail % size).toInt()] = n; tail++
        while (at[(head % size).toInt()] <= n - look) head++
        val t = need[(head % size).toInt()]
        env = if (t < env) t else rel * env + (1 - rel) * t
        val i = (n % look).toInt()
        left = dl[i]; right = dr[i]
        dl[i] = l; dr[i] = r
        sum += env - held[i]; held[i] = env
        val k = sum / look
        left = (left * k).coerceIn(-ceil, ceil); right = (right * k).coerceIn(-ceil, ceil)
        n++
    }
}
