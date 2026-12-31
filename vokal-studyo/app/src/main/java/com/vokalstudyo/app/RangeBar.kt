package com.vokalstudyo.app

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.view.View
import com.vokalstudyo.dsp.VoiceType
import com.vokalstudyo.dsp.noteName
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** Dikey nota merdiveni: söylenen nota canlı yanar, ölçülen aralık dolu kalır. */
class RangeBar(ctx: Context) : View(ctx) {
    private val p = Paint(Paint.ANTI_ALIAS_FLAG)
    private val d = resources.displayMetrics.density
    private val sp = resources.displayMetrics.scaledDensity

    var now = Double.NaN; set(v) { field = v; invalidate() }
    private var low = Double.NaN
    private var high = Double.NaN
    private var type: VoiceType? = null

    fun show(low: Double, high: Double, type: VoiceType?) {
        this.low = low; this.high = high; this.type = type
        contentDescription = if (type != null) "${type.title}, ${noteName(low)} ile ${noteName(high)} arası" else null
        invalidate()
    }

    override fun onDraw(c: Canvas) {
        // Merdiven, alışılmadık derecede pes ya da tiz sesi de gösterecek kadar uzar.
        val from = min(BOTTOM, if (low.isNaN()) BOTTOM else low.roundToInt())
        val to = max(TOP, if (high.isNaN()) TOP else high.roundToInt())
        val pad = 10 * sp
        val step = (height - 2 * pad) / (to - from + 1)
        val w = 44 * d; val x = width / 2f - w / 2; val gap = 4 * d
        fun y(m: Double) = height - pad - (m - from + 0.5).toFloat() * step
        for (m in from..to) {
            p.color = context.getColor(when {
                !now.isNaN() && now.roundToInt() == m -> R.color.text
                !low.isNaN() && m >= low.roundToInt() && m <= high.roundToInt() -> R.color.amber
                else -> R.color.line
            })
            val cy = y(m.toDouble())
            c.drawRoundRect(x, cy - step * 0.36f, x + w, cy + step * 0.36f, 3 * d, 3 * d, p)
        }
        p.textSize = 14 * sp; p.textAlign = Paint.Align.RIGHT
        for (t in VoiceType.entries) {
            p.color = context.getColor(if (t == type) R.color.green else R.color.dim)
            p.isFakeBoldText = t == type
            c.drawText(t.title, x - gap * 3, y((t.low + t.high) / 2.0) + 5 * sp, p)
        }
        p.isFakeBoldText = false; p.textAlign = Paint.Align.LEFT; p.color = context.getColor(R.color.text)
        if (!low.isNaN()) {
            c.drawText(noteName(high), x + w + gap * 3, y(high) + 5 * sp, p)
            if (high - low > 4) c.drawText(noteName(low), x + w + gap * 3, y(low) + 5 * sp, p)
        }
    }

    private companion object { const val BOTTOM = 36; const val TOP = 88 }
}
