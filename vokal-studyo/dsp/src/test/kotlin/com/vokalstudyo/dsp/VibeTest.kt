package com.vokalstudyo.dsp

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin

class VibeTest {
    private class Mem(val l: FloatArray, val r: FloatArray, override val rate: Int) : StereoSource {
        override val frames = l.size
        override fun read(from: Int, n: Int, out: FloatArray) { for (i in 0 until n) { out[2 * i] = l[from + i]; out[2 * i + 1] = r[from + i] } }
    }

    private fun tone(hz: Double, rate: Int, sec: Double, amp: Double = 0.4) = FloatArray((rate * sec).toInt()) { (amp * sin(2 * PI * hz * it / rate)).toFloat() }

    private fun all(e: VibeEngine, block: Int = 1024): Stereo {
        val l = ArrayList<Float>(); val r = ArrayList<Float>(); val b = FloatArray(block * 2)
        while (true) { val n = e.render(b, block); if (n == 0) break; for (i in 0 until n) { l.add(b[2 * i]); r.add(b[2 * i + 1]) } }
        return Stereo(l.toFloatArray(), r.toFloatArray())
    }

    @Test fun speedChangesLengthAndPitchAndKeepsStereo() {
        for (rate in intArrayOf(44100, 48000)) for (s in doubleArrayOf(0.5, 0.82, 1.0, 1.25, 2.0)) {
            val e = VibeEngine(Mem(tone(440.0, rate, 3.0), tone(660.0, rate, 3.0), rate)).apply { speed = s }
            val o = all(e)
            assertEquals("süre $rate $s", 3.0 / s, o.size.toDouble() / SR, 0.01)
            assertTrue("sol $rate $s ${residue(o.left, 440 * s, 20000)}", residue(o.left, 440 * s, 20000) < -55)
            assertTrue("sağ $rate $s", residue(o.right, 660 * s, 20000) < -55)
            assertEquals(db(0.4 / 1.4142), db(rms(o.left.copyOfRange(20000, 40000))), 0.1)
        }
    }

    @Test fun speedingUpDoesNotAlias() {
        val o = all(VibeEngine(Mem(tone(17000.0, 48000, 2.0), tone(17000.0, 48000, 2.0), 48000)).apply { speed = 2.0 })
        assertTrue("katlanma ${db(rms(o.left))}", db(rms(o.left.copyOfRange(5000, 40000))) < -65)
    }

    @Test fun reverbRingsOutAndNeverClips() {
        val src = Mem(tone(300.0, 48000, 2.0, 0.99), tone(300.0, 48000, 2.0, 0.99), 48000)
        val dry = all(VibeEngine(src)); val wet = all(VibeEngine(src).apply { reverb = 1.0 })
        assertTrue(wet.size > dry.size + SR * 2)
        assertTrue("kuyruk", db(rms(wet.left.copyOfRange(SR * 2 + 4800, SR * 2 + 14400))) > -30)
        assertTrue("sönüm", db(rms(wet.left.copyOfRange(wet.size - 4800, wet.size))) < -50)
        assertTrue(db(peak(wet.left)) <= -0.99 && db(peak(wet.right)) <= -0.99)
    }

    @Test fun reverbKeepsLoudness() {
        val v = voice(4.0) { 220.0 }
        val src = Mem(v, v, 48000)
        fun lufs(w: Double) = all(VibeEngine(src).apply { reverb = w }).let { Loudness.integrated(it.left.copyOf(SR * 4), it.right.copyOf(SR * 4)) }
        val dry = lufs(0.0)
        for (w in doubleArrayOf(0.2, 0.4, 0.7)) { println("reverb $w: ${lufs(w) - dry} dB"); assertEquals("$w", dry, lufs(w), 1.6) }
    }

    @Test fun movingSlidersWhilePlayingDoesNotClick() {
        val e = VibeEngine(Mem(tone(200.0, 48000, 6.0), tone(200.0, 48000, 6.0), 48000))
        val b = FloatArray(1024); val o = ArrayList<Float>()
        for (k in 0 until 200) { e.speed = 0.7 + 0.003 * k; e.reverb = 0.0; e.render(b, 512); for (i in 0 until 512) o.add(b[2 * i]) }
        val jump = (1 until o.size).maxOf { abs(o[it] - o[it - 1]) }
        assertTrue("sıçrama $jump", jump < 0.4 * 2 * PI * 200 * 1.35 / 48000 * 1.1)
    }

    @Test fun seekAndBlockSizeAreExact() {
        val m = Mem(tone(500.0, 44100, 2.0), tone(500.0, 44100, 2.0), 44100)
        val a = all(VibeEngine(m).apply { speed = 0.82; reverb = 0.4 }, 1024).left
        val b = all(VibeEngine(m).apply { speed = 0.82; reverb = 0.4 }, 333).left
        for (i in 0 until 90000) assertEquals(a[i], b[i], 1e-3f)
        val e = VibeEngine(m); e.seek(44100.0); assertEquals(1.0, all(e).size.toDouble() / SR, 0.01)
    }
}
