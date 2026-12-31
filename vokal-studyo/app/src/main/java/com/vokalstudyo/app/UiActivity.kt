package com.vokalstudyo.app

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.net.Uri
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.SeekBar
import android.widget.TextView
import kotlin.math.roundToInt

/** Koyu stüdyo temasının ortak görünüm parçaları. */
abstract class UiActivity : Activity() {
    fun dp(v: Int) = (v * resources.displayMetrics.density).roundToInt()

    fun shape(fill: Int, stroke: Int = fill, radius: Int = 14) = RippleDrawable(
        ColorStateList.valueOf(0x33FFFFFF),
        GradientDrawable().apply { setColor(getColor(fill)); setStroke(dp(1), getColor(stroke)); cornerRadius = dp(radius).toFloat() }, null)

    fun text(s: String, size: Float, color: Int = R.color.text) = TextView(this).apply {
        text = s; textSize = size; setTextColor(getColor(color))
    }

    fun button(s: String, onClick: () -> Unit) = Button(this).apply {
        text = s; isAllCaps = false; textSize = 16f; stateListAnimator = null
        minHeight = dp(52); setPadding(dp(16), 0, dp(16), 0)
        setTextColor(getColor(R.color.text)); background = shape(R.color.panel, R.color.line)
        setOnClickListener { onClick() }
    }

    fun LinearLayout.put(v: View, top: Int = 0, w: Int = MATCH_PARENT, h: Int = WRAP_CONTENT) =
        addView(v, LinearLayout.LayoutParams(w, h).apply { topMargin = dp(top) })

    fun row(vararg v: View) = LinearLayout(this).apply {
        v.forEachIndexed { i, b -> addView(b, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f).apply { if (i > 0) marginStart = dp(10) }) }
    }

    fun slider(name: String, into: LinearLayout, max: Int = 100, format: (Int) -> String = { if (it == 0) "Kapalı" else "%$it" },
               onChange: (Int, Boolean) -> Unit = { _, _ -> }): SeekBar {
        val value = text(format(0), 15f, R.color.amber)
        val bar = SeekBar(this)
        bar.max = max; bar.contentDescription = name; bar.minimumHeight = dp(40)
        bar.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(s: SeekBar, p: Int, user: Boolean) { value.text = format(p); onChange(p, user) }
            override fun onStartTrackingTouch(s: SeekBar) {}
            override fun onStopTrackingTouch(s: SeekBar) {}
        })
        into.put(LinearLayout(this).apply {
            addView(text(name, 15f), LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f)); addView(value)
        }, 14)
        into.put(bar)
        return bar
    }

    /** Yana kaydırılan düğme şeridi. */
    fun strip(buttons: List<Button>) = HorizontalScrollView(this).apply {
        isHorizontalScrollBarEnabled = false
        addView(LinearLayout(context).apply {
            for (b in buttons) addView(b, LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply { marginEnd = dp(8) })
        })
    }

    fun mark(b: Button, on: Boolean) {
        b.background = if (on) shape(R.color.amber) else shape(R.color.panel, R.color.line)
        b.setTextColor(getColor(if (on) R.color.bg else R.color.text))
        b.isSelected = on
    }

    fun primary(b: Button, on: Boolean) {
        b.isEnabled = on
        b.background = if (on) shape(R.color.amber) else shape(R.color.panel)
        b.setTextColor(getColor(if (on) R.color.bg else R.color.dim))
    }

    fun openPicker(code: Int) {
        @Suppress("DEPRECATION")
        startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
            .putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("audio/*", "video/*", "application/ogg")), code)
    }

    fun askFormat(title: String, onPick: (Boolean) -> Unit) {
        AlertDialog.Builder(this).setTitle(title)
            .setItems(arrayOf("M4A: küçük dosya, her yerde açılır", "WAV: kayıpsız, montaj için")) { _, i -> onPick(i == 0) }
            .show()
    }

    fun shareAudio(uri: Uri, m4a: Boolean) = startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND)
        .setType(if (m4a) "audio/mp4" else "audio/x-wav").putExtra(Intent.EXTRA_STREAM, uri)
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION), "Paylaş"))

    fun clock(s: Int) = "%d:%02d".format(s / 60, s % 60)
}
