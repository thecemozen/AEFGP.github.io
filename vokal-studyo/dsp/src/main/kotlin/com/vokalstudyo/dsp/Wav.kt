package com.vokalstudyo.dsp

import java.io.OutputStream
import java.util.Random
import kotlin.math.roundToInt

object Wav {
    /** 44 baytlık 16 bit PCM başlığı. */
    fun header(frames: Int, ch: Int, rate: Int): ByteArray {
        val data = frames * 2 * ch
        val h = ArrayList<Byte>(44)
        fun i32(v: Int) { for (k in 0..3) h.add((v shr (8 * k)).toByte()) }
        fun i16(v: Int) { for (k in 0..1) h.add((v shr (8 * k)).toByte()) }
        fun tag(s: String) { s.forEach { h.add(it.code.toByte()) } }
        tag("RIFF"); i32(36 + data); tag("WAVEfmt "); i32(16); i16(1); i16(ch)
        i32(rate); i32(rate * 2 * ch); i16(2 * ch); i16(16); tag("data"); i32(data)
        return h.toByteArray()
    }

    /** 16 bit PCM, TPDF dither ile. right = null ise tek kanal. */
    fun write(out: OutputStream, left: FloatArray, right: FloatArray?, rate: Int) {
        val ch = if (right == null) 1 else 2
        out.write(header(left.size, ch, rate))
        val rnd = Random(1)
        val buf = ByteArray(8192 * 2 * ch)
        var p = 0
        for (i in left.indices) for (c in 0 until ch) {
            val v = (if (c == 0) left else right!!)[i]
            val q = (v * 32767f + rnd.nextFloat() - rnd.nextFloat()).roundToInt().coerceIn(-32768, 32767)
            buf[p++] = q.toByte(); buf[p++] = (q shr 8).toByte()
            if (p == buf.size) { out.write(buf); p = 0 }
        }
        out.write(buf, 0, p)
    }
}
