package com.vokalstudyo.app

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.view.MotionEvent
import android.view.View
import kotlin.math.abs
import kotlin.math.max

/** Dalga formu: kayıtta akan seviye, sonrasında dokunarak ileri/geri sarılan şerit. */
class WaveView(ctx: Context) : View(ctx) {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { strokeCap = Paint.Cap.ROUND }
    private var bars = FloatArray(0)
    private val live = ArrayDeque<Float>()
    private var recording = false
    var highlight = false; set(v) { field = v; invalidate() }
    var position = 0f; set(v) { field = v; invalidate() }
    /** Tekrar işareti (0..1); eksi ise çizilmez. */
    var marker = -1f; set(v) { field = v; invalidate() }
    var onSeek: ((Float) -> Unit)? = null

    fun show(peaks: FloatArray) { bars = peaks; recording = false; position = 0f; invalidate() }
    fun clear() { bars = FloatArray(0); invalidate() }
    fun startLive() { live.clear(); recording = true; highlight = false; invalidate() }
    fun stopLive() { recording = false; invalidate() }
    fun push(level: Float) { live.addLast(level); if (live.size > COUNT) live.removeFirst(); invalidate() }

    override fun onDraw(c: Canvas) {
        val step = width.toFloat() / COUNT
        val mid = height / 2f
        paint.strokeWidth = step * 0.6f
        val data = if (recording) live.toFloatArray() else bars
        if (data.isEmpty()) {
            paint.color = context.getColor(R.color.line)
            for (i in 0 until COUNT) c.drawPoint((i + 0.5f) * step, mid, paint)
            return
        }
        val offset = if (recording) COUNT - data.size else 0
        for (i in data.indices) {
            val x = (i + offset + 0.5f) * step
            val h = max(step * 0.3f, data[i] * (mid - step))
            paint.color = context.getColor(when {
                recording -> if (data[i] > 0.97f) R.color.red else R.color.amber
                onSeek != null && i.toFloat() / COUNT > position -> if (highlight) R.color.amber_dim else R.color.wave_dim
                highlight -> R.color.amber
                else -> R.color.text
            })
            c.drawLine(x, mid - h, x, mid + h, paint)
        }
        if (marker >= 0) {
            paint.color = context.getColor(R.color.green)
            val x = (marker * width).coerceIn(step, width - step)
            c.drawLine(x, step, x, height - step, paint); c.drawCircle(x, step * 1.5f, step * 1.2f, paint)
        }
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(e: MotionEvent): Boolean {
        val seek = onSeek ?: return false
        if (recording) return false
        parent.requestDisallowInterceptTouchEvent(true)
        if (e.action == MotionEvent.ACTION_DOWN || e.action == MotionEvent.ACTION_MOVE) {
            position = (e.x / width).coerceIn(0f, 1f); seek(position)
        }
        return true
    }

    companion object {
        const val COUNT = 90
        /** Dosya parça parça okunur; uzun şarkı belleğe alınmaz. */
        fun peaks(s: WavFile): FloatArray {
            val out = FloatArray(COUNT); val b = FloatArray(16384)
            var p = 0
            while (p < s.frames) {
                val n = minOf(8192, s.frames - p); s.read(p, n, b)
                for (i in 0 until n) { val k = ((p + i).toLong() * COUNT / s.frames).toInt(); out[k] = max(out[k], max(abs(b[2 * i]), abs(b[2 * i + 1]))) }
                p += n
            }
            val m = max(out.maxOrNull() ?: 0f, 1e-4f)
            for (i in out.indices) out[i] /= m
            return out
        }
    }
}
