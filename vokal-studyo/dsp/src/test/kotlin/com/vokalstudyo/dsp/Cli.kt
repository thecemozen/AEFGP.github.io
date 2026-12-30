package com.vokalstudyo.dsp

import java.io.File
import javax.sound.sampled.AudioSystem

fun readWav(f: File): Pair<FloatArray, Int> = AudioSystem.getAudioInputStream(f).use { s ->
    val b = s.readAllBytes(); val ch = s.format.channels
    require(s.format.sampleSizeInBits == 16 && !s.format.isBigEndian) { "16 bit WAV gerekli" }
    FloatArray(b.size / 2 / ch) { i ->
        var v = 0f
        for (c in 0 until ch) { val o = 2 * (i * ch + c); v += ((b[o + 1].toInt() shl 8) or (b[o].toInt() and 255)) / 32768f }
        v / ch
    } to s.format.sampleRate.toInt()
}

fun main(a: Array<String>) {
    val (x, rate) = readWav(File(a[0]))
    val p = Preset.valueOf(a.getOrElse(2) { "POP" })
    val t = System.nanoTime()
    val (out, r) = VocalMaster(p.settings).process(x, rate) { _, _ -> }
    File(a[1]).outputStream().buffered().use { Wav.write(it, out.left, out.right, SR) }
    println("%s %s: %.1f sn ses, %.1f sn işlem | ton=%s hata %.0f→%.0f sent | gürültü %.0f dB oda %.2f sn | patlama %d tıkırtı %d | %.1f→%.1f LUFS".format(
        File(a[0]).name, p, x.size / rate.toDouble(), (System.nanoTime() - t) / 1e9, r.key, r.errorBefore, r.errorAfter,
        r.noiseDb, r.roomSeconds, r.clipsFixed, r.clicksFixed, r.lufsBefore, r.lufsAfter))
}
