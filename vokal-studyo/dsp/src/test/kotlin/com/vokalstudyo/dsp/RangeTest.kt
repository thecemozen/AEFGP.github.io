package com.vokalstudyo.dsp

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Random
import kotlin.math.PI
import kotlin.math.sin

class RangeTest {
    private val rnd = Random(3)
    private fun hiss(sec: Double, dbfs: Double) = FloatArray((sec * SR).toInt()) { (rnd.nextGaussian() * undb(dbfs)).toFloat() }
    private fun meter(x: FloatArray, m: RangeMeter = RangeMeter()): RangeMeter {
        val b = FloatArray(960); var p = 0
        while (p + 960 <= x.size) { x.copyInto(b, 0, p, p + 960); m.feed(b, 960); p += 960 }
        return m
    }

    @Test fun findsEveryNoteFromLowBassToHighSoprano() {
        for (note in 34..88) for (gain in floatArrayOf(1f, 0.05f)) {
            val v = voice(0.8) { midiToHz(note.toDouble()) }
            val bg = hiss(1.4, -65.0)
            for (i in v.indices) bg[SR * 6 / 10 + i] += v[i] * gain
            val m = meter(bg)
            assertEquals("nota $note $gain", note.toDouble(), m.low, 0.3); assertEquals(note.toDouble(), m.high, 0.3)
        }
    }

    @Test fun wooHooReachesTheHeldTopNote() {
        val m = meter(FloatArray(SR) + voice(1.0) { t -> if (t < 0.6) 350 + 900 * t else 890.0 } + FloatArray(SR))
        assertEquals(hzToMidi(890.0), m.high, 0.4)
        assertEquals(1.0, m.silence, 0.15)
    }

    @Test fun ignoresNoiseAndSteadyHum() {
        assertFalse(meter(hiss(4.0, -35.0)).heard)
        assertFalse(meter(FloatArray(4 * SR) { (0.004 * sin(2 * PI * 100 * it / SR)).toFloat() }).heard)
        // Kısa çatlama nota sayılmaz.
        val crack = voice(1.6) { t -> if (t in 0.8..0.9) 880.0 else 220.0 }
        assertEquals(57.0, meter(FloatArray(SR) + crack).high, 0.3)
    }

    @Test fun survivesShortDropouts() {
        for (hz in doubleArrayOf(82.0, 98.0, 400.0)) {
            val v = voice(1.5) { hz }
            for (i in v.indices) if (i % (SR / 5) < SR / 100) v[i] = 0f // her 200 ms'de 10 ms kopma
            val m = meter(FloatArray(SR) + v)
            assertEquals(hzToMidi(hz), m.low, 0.3); assertEquals(hzToMidi(hz), m.high, 0.3)
        }
    }

    @Test fun startingToSingAtOnceStillCounts() = assertEquals(45.0, meter(voice(1.5) { 110.0 }).low, 0.2)

    @Test fun nextForgetsNotesButKeepsListening() {
        val m = meter(FloatArray(SR) + voice(0.6) { 110.0 }); m.next()
        assertFalse(m.heard)
        meter(voice(0.6) { 440.0 }, m)
        assertEquals(69.0, m.low, 0.3)
    }

    @Test fun typesAndNames() {
        // Her türün kendi rahat aralığından biraz pese inen kişi o türe düşmeli.
        for (t in VoiceType.entries) assertEquals(t, VoiceType.of(t.low - 3.0, t.high.toDouble()))
        assertEquals(VoiceType.BARITONE, VoiceType.of(42.0, 74.0)) // falsetto ile
        assertEquals("La4", noteName(69.0)); assertEquals("Do4", noteName(59.8)); assertEquals("Mi2", noteName(40.0))
        assertTrue(VoiceType.of(36.0, 60.0) == VoiceType.BASS)
    }
}
