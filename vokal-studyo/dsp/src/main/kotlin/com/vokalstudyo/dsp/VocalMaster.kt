package com.vokalstudyo.dsp

import kotlin.math.max
import kotlin.math.min

/** Tüm oranlar 0..1. key = null ise ton otomatik bulunur. */
data class Settings(
    val clean: Double,
    val tune: Double,
    val space: Double,
    val punch: Double,
    val air: Double,
    val warmth: Double,
    val roomSeconds: Double,
    val lufs: Double,
    val key: Key? = null,
)

enum class Preset(val title: String, val hint: String, val settings: Settings) {
    POP("Pop", "Parlak, önde ve notaya oturmuş", Settings(0.7, 0.65, 0.35, 0.65, 0.6, 0.3, 1.4, -14.0)),
    DOGAL("Doğal", "Hafif dokunuş, akustik kayıtlar için", Settings(0.6, 0.4, 0.2, 0.4, 0.3, 0.3, 0.9, -16.0)),
    RAP("Rap", "Sert, kuru ve yüksek", Settings(0.75, 0.3, 0.1, 0.9, 0.55, 0.5, 0.6, -13.0)),
    AUTOTUNE("Auto-Tune", "Robotik, belirgin nota kilidi", Settings(0.75, 1.0, 0.4, 0.75, 0.7, 0.2, 1.6, -13.0)),
    TURKU("Türkü / Arabesk", "Koma seslerine dokunmaz, geniş salon", Settings(0.65, 0.0, 0.5, 0.5, 0.4, 0.5, 2.0, -15.0)),
    KONUSMA("Konuşma", "Podcast ve seslendirme", Settings(0.8, 0.0, 0.0, 0.6, 0.35, 0.5, 0.5, -16.0)),
}

class Report(
    val key: Key?,
    val errorBefore: Double,
    val errorAfter: Double,
    val noiseDb: Double,
    val roomSeconds: Double,
    val clipsFixed: Int,
    val clicksFixed: Int,
    val lufsBefore: Double,
    val lufsAfter: Double,
)

class SilentInputException : Exception()

class VocalMaster(private val s: Settings) {
    /** input değişebilir; bellek için yerinde işlenir. */
    fun process(input: FloatArray, rate: Int, progress: (String, Double) -> Unit): Pair<Stereo, Report> {
        progress("Patlamalar onarılıyor", 0.0)
        val clips = Repair.declip(input)
        val x = resample(input, rate, SR)
        val lufsIn = Loudness.integrated(x)
        if (lufsIn < -65) throw SilentInputException()
        gain(x, undb(-20 - lufsIn))
        val clicks = Repair.declick(x)
        Biquad.highpass(75.0, 0.54).run(x)
        Biquad.highpass(75.0, 1.31).run(x)

        val cleaner = Cleaner(s.clean)
        cleaner.process(x) { progress("Gürültü ve yankı temizleniyor", 0.05 + 0.25 * it) }
        expander(x, s.clean)

        var tune: TuneResult? = null
        if (s.tune > 0) tune = Tuner(s.tune, s.key).process(x) { progress("Tonlama düzeltiliyor", 0.30 + 0.35 * it) }

        progress("Ses rengi dengeleniyor", 0.66)
        AutoEq.process(x, 0.6, s.warmth, s.air)
        gain(x, undb(-20 - Loudness.integrated(x)))
        progress("Kompresör ve de-esser", 0.74)
        Dynamics.deess(x, 0.7)
        Dynamics.compress(x, s.punch)
        gain(x, undb(-18 - Loudness.integrated(x)))
        Dynamics.color(x, 0.4 * s.punch, s.air)

        progress("Stüdyo atmosferi ekleniyor", 0.84)
        val out = Space.process(x, s.space, s.roomSeconds)
        progress("Mastering", 0.90)
        // Sınırlayıcı biraz kıstığı için ikinci küçük düzeltme gerekir.
        var lufs = Loudness.integrated(out.left, out.right)
        for (pass in 0..1) {
            Loudness.limit(out, undb(if (pass == 0) s.lufs - lufs else (s.lufs - lufs).coerceIn(-3.0, 3.0)), -1.0)
            lufs = Loudness.integrated(out.left, out.right)
        }
        progress("Mastering", 1.0)
        return out to Report(tune?.key, tune?.meanErrorCents ?: 0.0, tune?.correctedErrorCents ?: 0.0,
            cleaner.noiseDb, cleaner.roomSeconds, clips, clicks, lufsIn, lufs)
    }

    private fun gain(x: FloatArray, g: Double) { val f = g.toFloat(); for (i in x.indices) x[i] *= f }
}
