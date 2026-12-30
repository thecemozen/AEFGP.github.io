package com.vokalstudyo.dsp

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/** Patlama (clipping) ve tıkırtı onarımı. */
object Repair {
    /** Üst üste tavana dayanmış örnekleri komşu eğimlerden yeniden çizer. Onarılan bölge sayısını döndürür. */
    fun declip(x: FloatArray): Int {
        val pk = peak(x)
        if (pk < 0.1) return 0
        val limit = (pk * 0.985).toFloat()
        val runs = ArrayList<IntArray>()
        var i = 0
        while (i < x.size) {
            if (abs(x[i]) >= limit) {
                val s = i; val positive = x[i] > 0
                while (i < x.size && abs(x[i]) >= limit && (x[i] > 0) == positive) i++
                if (i - s >= 3) runs.add(intArrayOf(s, i))
            } else i++
        }
        // Tek tük geniş tepe doğal olabilir; gerçek patlama tekrar eder.
        if (runs.size < 5) return 0
        for ((s, e) in runs) {
            if (s < 3 || e + 3 > x.size) continue
            val a = s - 1; val b = e; val len = (b - a).toDouble()
            val ma = (x[a] - x[a - 1]) * len; val mb = (x[b + 1] - x[b]) * len
            val ceil = abs(x[s]) * 2.0
            for (n in s until e) {
                val t = (n - a) / len; val t2 = t * t; val t3 = t2 * t
                val v = (2 * t3 - 3 * t2 + 1) * x[a] + (t3 - 2 * t2 + t) * ma + (-2 * t3 + 3 * t2) * x[b] + (t3 - t2) * mb
                // Onarım yalnızca dışarı doğru olabilir: tavanın altına inmek veri kaybıdır.
                x[n] = if (x[n] > 0) v.coerceIn(x[n].toDouble(), ceil).toFloat() else v.coerceIn(-ceil, x[n].toDouble()).toFloat()
            }
        }
        return runs.size
    }

    /** Çevresine göre tek başına sıçrayan kısa darbeleri onarır; periyodik gırtlak darbelerine dokunmaz. */
    fun declick(x: FloatArray): Int {
        val n = x.size
        val block = SR / 1000
        val blocks = n / block
        if (blocks < 40) return 0
        val e = FloatArray(blocks)
        val at = IntArray(blocks)
        for (b in 0 until blocks) for (i in max(2, b * block) until (b + 1) * block) {
            val d = abs(x[i] - 2 * x[i - 1] + x[i - 2])
            if (d > e[b]) { e[b] = d; at[b] = i }
        }
        var count = 0
        var b = 16
        while (b < blocks - 16) {
            var around = 0f
            for (k in 2..15) around = max(around, max(e[b - k], e[b + k]))
            if (e[b] > 0.02f && e[b] > 6 * around && e[b] >= e[b - 1] && e[b] >= e[b + 1]) {
                // Darbenin gerçek sınırlarını bul, yalnızca orayı yeniden kestir.
                var s = at[b]; var t = at[b]
                for (i in max(2, at[b] - block)..min(n - 1, at[b] + block)) {
                    if (abs(x[i] - 2 * x[i - 1] + x[i - 2]) > 2 * around) { s = min(s, i - 2); t = max(t, i) }
                }
                rebuild(x, s - 1, t + 2)
                count++; b += 3
            } else b++
        }
        return count
    }

    /** [s, t) aralığını iki yandan otoregresif kestirimle doldurur. */
    private fun rebuild(x: FloatArray, s: Int, t: Int) {
        val order = 40; val ctx = SR / 50; val m = t - s
        if (s - ctx < 0 || t + ctx > x.size) return
        val fwd = predict(DoubleArray(ctx) { x[s - ctx + it].toDouble() }, order, m)
        val bwd = predict(DoubleArray(ctx) { x[t + ctx - 1 - it].toDouble() }, order, m)
        for (i in 0 until m) {
            val u = (i + 1.0) / (m + 1)
            x[s + i] = (fwd[i] * (1 - u) + bwd[m - 1 - i] * u).toFloat()
        }
    }

    /** Burg yöntemiyle AR katsayıları, ardından m örnek ileri kestirim. */
    private fun predict(h: DoubleArray, order: Int, m: Int): DoubleArray {
        val n = h.size
        var a = doubleArrayOf(1.0)
        val f = h.copyOf(); val b = h.copyOf()
        for (k in 1..order) {
            var num = 0.0; var den = 1e-12
            for (i in k until n) { num += f[i] * b[i - 1]; den += f[i] * f[i] + b[i - 1] * b[i - 1] }
            val mu = -2 * num / den
            a = DoubleArray(k + 1) { (if (it < k) a[it] else 0.0) + mu * (if (it > 0) a[k - it] else 0.0) }
            for (i in n - 1 downTo k) { val fi = f[i]; f[i] = fi + mu * b[i - 1]; b[i] = b[i - 1] + mu * fi }
        }
        val y = h.copyOf(n + m)
        for (i in n until n + m) { var v = 0.0; for (j in 1..order) v -= a[j] * y[i - j]; y[i] = v }
        return y.copyOfRange(n, n + m)
    }
}
