package com.vokalstudyo.dsp

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.log10
import kotlin.math.sin

/** Zengin harmonikli test sesi; f(t) Hz. */
fun voice(seconds: Double, f: (Double) -> Double): FloatArray {
    var ph = 0.0
    return FloatArray((seconds * SR).toInt()) { i ->
        val hz = f(i.toDouble() / SR)
        ph += hz / SR
        var v = 0.0; var h = 1
        while (h * hz < 9000) { v += sin(2 * PI * h * ph + h * h * 0.3) / h; h++ }
        (0.15 * v).toFloat()
    }
}

/** Harmonikler dışındaki enerji (dB, toplam enerjiye göre). */
fun residue(x: FloatArray, hz: Double, from: Int): Double {
    val n = 16384; val fft = Fft(n)
    val re = DoubleArray(n) { x[from + it] * (0.42 - 0.5 * cos(2 * PI * it / n) + 0.08 * cos(4 * PI * it / n)) }
    val im = DoubleArray(n); fft.forward(re, im)
    var tot = 0.0; var bad = 0.0
    for (k in 1 until n / 2) {
        val f = k.toDouble() * SR / n; val p = re[k] * re[k] + im[k] * im[k]
        tot += p
        if (abs(f - Math.rint(f / hz) * hz) > 20) bad += p
    }
    return 10 * log10(bad / tot)
}

class PsolaTest {
    @Test fun shiftsPitchWithoutRoughness() {
        for (hz in doubleArrayOf(110.0, 233.0, 415.0, 700.0)) for (semi in doubleArrayOf(-0.7, 0.3, 1.0)) {
            val x = voice(2.0) { hz }
            val f0 = PitchTracker.track(x) {}
            assertEquals("izleyici", hz, f0[200].toDouble(), hz * 0.002)
            Psola.shift(x, f0, DoubleArray(f0.size) { semi })
            val want = midiToHz(hzToMidi(hz) + semi)
            val r = residue(x, want, SR / 2)
            println("%.0f Hz %+.1f: artık %.1f dB".format(hz, semi, r))
            assertTrue("$hz Hz $semi: artık $r dB", r < -30)
        }
    }
}
