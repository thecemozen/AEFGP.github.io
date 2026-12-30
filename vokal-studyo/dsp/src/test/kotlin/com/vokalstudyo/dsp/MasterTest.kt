package com.vokalstudyo.dsp

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Random
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.log10
import kotlin.math.sin

class MasterTest {
    private val rnd = Random(7)

    /** Do majör ezgi: her nota yarım saniye, belirtilen sent kadar detone, aralarda kısa sus. */
    private fun melody(cents: (Int) -> Double): FloatArray {
        val notes = intArrayOf(60, 62, 64, 65, 67, 69, 67, 65, 64, 62, 60, 64, 67, 72, 71, 67, 60, 64, 62, 60)
        val out = FloatArray(notes.size * SR * 6 / 10)
        notes.forEachIndexed { k, n ->
            val v = voice(0.5) { midiToHz(n + cents(k) / 100) }
            for (i in v.indices) out[k * SR * 6 / 10 + i] = v[i] * minOf(1f, i / 960f, (v.size - i) / 960f)
        }
        return out
    }

    @Test fun findsKeyAndCorrectsDetunedNotes() {
        val r = Tuner(0.65, null).process(melody { if (it % 2 == 0) 35.0 else -30.0 }) {}
        assertEquals("Do majör", r.key.toString())
        assertTrue("önce ${r.meanErrorCents}", r.meanErrorCents > 28)
        assertTrue("sonra ${r.correctedErrorCents}", r.correctedErrorCents < 8)
    }

    @Test fun wholeTakeFlatIsMovedToConcertPitch() {
        val x = melody { -42.0 }
        Tuner(1.0, null).process(x) {}
        val f = PitchTracker.track(x) {}
        assertEquals(60.0, hzToMidi(f[50].toDouble()), 0.05)
        assertEquals(62.0, hzToMidi(f[170].toDouble()), 0.05)
    }

    @Test fun keepsVibrato() {
        val x = voice(3.0) { midiToHz(64.2 + 0.4 * sin(2 * PI * 5.5 * it)) }
        Tuner(0.65, Key(0, false)).process(x) {}
        val m = PitchTracker.track(x) {}.toList().subList(150, 450).map { hzToMidi(it.toDouble()) }
        assertTrue("genişlik ${m.max() - m.min()}", m.max() - m.min() > 0.6)
        assertEquals(64.0, m.average(), 0.08)
    }

    @Test fun cleanerRemovesNoiseButKeepsVoice() {
        val dry = melody { 0.0 }
        val x = FloatArray(dry.size) { dry[it] + (0.004 * rnd.nextGaussian()).toFloat() }
        val c = Cleaner(0.7)
        c.process(x) {}
        assertEquals("kestirilen gürültü", 20 * log10(0.004), c.noiseDb, 2.0)
        fun level(a: FloatArray, from: Int, n: Int) = db(rms(a.copyOfRange(from, from + n)))
        val gap = SR * 6 / 10 * 3 + SR * 53 / 100
        assertTrue("sus ${level(x, gap, 2400)}", level(x, gap, 2400) < -60)
        assertEquals(level(dry, SR * 2, 9600), level(x, SR * 2, 9600), 0.7)
    }

    /** Kullanıcı şikâyeti: kısık kayıt yükseltilirken suslardaki uğultu da geri geliyordu. */
    @Test fun quietNoisyTakeHasSilentPausesAfterMastering() {
        val sing = melody { 15.0 }
        val pause = SR * 3 / 2
        val x = FloatArray(pause + sing.size + pause)
        for (i in sing.indices) x[pause + i] = sing[i] * 0.12f
        val fan = Biquad.lowpass(900.0)
        for (i in x.indices) {
            val swell = 1 + 0.4 * sin(2 * PI * 0.4 * i / SR)
            x[i] += (fan.next(rnd.nextGaussian()) * 0.012 * swell + rnd.nextGaussian() * 0.0008 + 0.0015 * sin(2 * PI * 100 * i / SR)).toFloat()
        }
        fun pauseDb(a: FloatArray) = db(rms(a.copyOfRange(SR / 4, SR * 5 / 4)))
        fun voiceDb(a: FloatArray) = db(rms(a.copyOfRange(pause, pause + sing.size)))
        val before = pauseDb(x); val gapBefore = voiceDb(x) - before
        val (o, _) = VocalMaster(Preset.POP.settings).process(x, SR) { _, _ -> }
        println("sus: %.0f → %.0f dB, sözle fark %.0f → %.0f dB".format(before, pauseDb(o.left), gapBefore, voiceDb(o.left) - pauseDb(o.left)))
        assertTrue(pauseDb(o.left) < before - 15)
        assertTrue(voiceDb(o.left) - pauseDb(o.left) > 45)
        // Hiçbir nota yutulmamalı.
        for (k in 0 until 20) {
            val s = pause + k * SR * 6 / 10
            assertTrue("nota $k", db(rms(o.left.copyOfRange(s + SR / 10, s + SR * 4 / 10))) > voiceDb(o.left) - 10)
        }
    }

    @Test fun repairsClickAndClipping() {
        val x = voice(1.0) { 220.0 }
        val ref = x.copyOf()
        x[SR / 2] += 0.6f; x[SR / 2 + 1] -= 0.4f
        assertEquals(1, Repair.declick(x))
        var worst = 0f
        for (i in SR / 2 - 50..SR / 2 + 50) worst = maxOf(worst, abs(x[i] - ref[i]))
        assertTrue("kalan sıçrama $worst", worst < 0.04f)
        assertEquals("temiz seste yanlış alarm", 0, Repair.declick(voice(2.0) { 120.0 }))

        val s = FloatArray(SR) { (0.9 * sin(2 * PI * 200 * it / SR)).toFloat() }
        val c = FloatArray(SR) { s[it].coerceIn(-0.6f, 0.6f) }
        val err0 = rms(FloatArray(SR) { c[it] - s[it] })
        assertTrue(Repair.declip(c) > 100)
        assertTrue(rms(FloatArray(SR) { c[it] - s[it] }) < err0 * 0.35)
    }

    @Test fun everyPresetHitsLoudnessAndNeverClips() {
        val dry = melody { 20.0 }
        for (p in Preset.entries) {
            val x = resample(FloatArray(dry.size) { dry[it] * 0.1f + (0.0005 * rnd.nextGaussian()).toFloat() }, SR, 44100)
            val (o, r) = VocalMaster(p.settings).process(x, 44100) { _, _ -> }
            assertEquals("$p LUFS", p.settings.lufs, r.lufsAfter, 0.5)
            assertTrue("$p tepe", db(maxOf(Loudness.truePeak(o.left), Loudness.truePeak(o.right))) < -0.8)
            assertTrue("$p NaN", o.left.all { it.isFinite() } && o.right.all { it.isFinite() })
            assertEquals("$p süre", dry.size.toDouble(), o.size.toDouble(), 3.0)
        }
    }

    @Test fun loudnessMatchesStandard() {
        // BS.1770: tek kanalda -20 dBFS tepe 997 Hz sinüs = -23.0 LUFS
        val x = FloatArray(SR * 5) { (0.1 * sin(2 * PI * 997 * it / SR)).toFloat() }
        assertEquals(-23.0, Loudness.integrated(x), 0.1)
    }

    @Test fun limiterHoldsPeaks() {
        val l = FloatArray(SR) { (rnd.nextGaussian() * if (it % 9000 < 200) 0.8 else 0.1).toFloat() }
        val s = Stereo(l, l.copyOf())
        Loudness.limit(s, 3.0, -1.0)
        assertTrue(db(peak(s.left)) <= -0.99)
    }

    @Test fun edgeInputs() {
        for (n in intArrayOf(0, 1, 500, 9000)) {
            try { VocalMaster(Preset.POP.settings).process(FloatArray(n) { 0.1f * (it % 7) }, 44100) { _, _ -> } }
            catch (_: SilentInputException) {}
        }
        var silent = false
        try { VocalMaster(Preset.POP.settings).process(FloatArray(SR * 3), SR) { _, _ -> } } catch (_: SilentInputException) { silent = true }
        assertTrue(silent)
    }
}
