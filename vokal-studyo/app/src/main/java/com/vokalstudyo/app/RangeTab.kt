package com.vokalstudyo.app

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import com.vokalstudyo.dsp.RangeMeter
import com.vokalstudyo.dsp.SR
import com.vokalstudyo.dsp.VoiceType
import com.vokalstudyo.dsp.midiToHz
import com.vokalstudyo.dsp.noteName
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** Üç adımda ses aralığını bulan sekme: en pes, en tiz ve seslenme. Ses kaydedilmez, yalnızca notası ölçülür. */
class RangeTab(private val a: UiActivity, private val allowed: () -> Boolean) {
    private class Step(val text: String, val sound: String)

    private val steps = listOf(
        Step("Çıkabildiğin en pes (kalın) sesle mırıldan", "Hımmmmm"),
        Step("Çıkabildiğin en tiz (ince) sesle neşeyle bağır", "Vuuu-huuu!"),
        Step("Issız bir adadasın, uzaktan bir gemi geçiyor. Ona seslen!", "Heeeeey!"))

    private val ui = Handler(Looper.getMainLooper())
    private val prefs = a.getSharedPreferences("aralik", 0)
    private val dots = ArrayList<TextView>()
    private lateinit var heading: TextView
    private lateinit var sound: TextView
    private lateinit var live: TextView
    private lateinit var info: TextView
    private lateinit var go: Button
    private val bar = RangeBar(a)

    /** Dinlenen adım; -1 iken test sürmüyor. */
    private var step = -1
    private var low = Double.NaN
    private var high = Double.NaN
    @Volatile private var mic: Mic? = null

    val view: View = with(a) {
        val col = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(20), dp(16), dp(20), dp(12)) }
        val top = LinearLayout(this).apply { gravity = Gravity.CENTER }
        for (i in 1..3) {
            if (i > 1) top.addView(View(this).apply { setBackgroundColor(getColor(R.color.line)) }, LinearLayout.LayoutParams(dp(28), dp(1)))
            val t = text("$i", 16f).apply { gravity = Gravity.CENTER }
            dots.add(t); top.addView(t, LinearLayout.LayoutParams(dp(42), dp(42)))
        }
        col.put(top)
        heading = text("", 20f).apply { gravity = Gravity.CENTER; accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }
        col.put(heading, 16)
        sound = text("", 17f, R.color.amber).apply { gravity = Gravity.CENTER }
        col.put(sound, 6)
        col.addView(bar, LinearLayout.LayoutParams(-1, 0, 1f).apply { topMargin = dp(10) })
        live = text("", 22f).apply { gravity = Gravity.CENTER }
        col.put(live, 8)
        info = text("", 14f, R.color.dim).apply { gravity = Gravity.CENTER }
        col.put(info, 4)
        go = button("") { press() }.apply { textSize = 18f; minHeight = dp(60) }
        primary(go, true)
        col.put(go, 12)
        col
    }

    init { idle() }

    private fun dot(i: Int, done: Boolean, active: Boolean) = with(a) {
        dots[i].text = if (done) "✓" else "${i + 1}"
        dots[i].background = shape(if (done) R.color.green else if (active) R.color.amber else R.color.bg,
            if (done) R.color.green else if (active) R.color.amber else R.color.line, 21)
        dots[i].setTextColor(getColor(if (done || active) R.color.bg else R.color.dim))
    }

    /** Test sürmüyorken: varsa son sonuç, yoksa davet. */
    private fun idle(message: String? = null) {
        step = -1
        a.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        bar.now = Double.NaN
        low = prefs.getFloat("pes", Float.NaN).toDouble(); high = prefs.getFloat("tiz", Float.NaN).toDouble()
        val has = !low.isNaN() && !high.isNaN()
        for (i in 0..2) dot(i, has, false)
        if (has) {
            val t = VoiceType.of(low, high); val n = high.roundToInt() - low.roundToInt()
            bar.show(low, high, t)
            heading.text = "Ses türün: ${t.title}"
            sound.text = "En pes ${noteName(low)}, en tiz ${noteName(high)}"
            live.text = if (n < 12) "$n yarım ses" else "${n / 12} oktav" + if (n % 12 > 0) " ${n % 12} yarım ses" else ""
            info.text = message ?: "Yaklaşık bir sonuçtur. Sesin ısınmışken sessiz odada tekrar dene."
            go.text = "Tekrar dene"
        } else {
            bar.show(Double.NaN, Double.NaN, null)
            heading.text = "Ses aralığını bul"
            sound.text = "Üç kısa adımda en pes ve en tiz notanı ölç"
            live.text = ""
            info.text = message ?: "Sessiz bir yerde, telefonu ağzından bir karış uzakta tut. Sesin kaydedilmez."
            go.text = "Başla"
        }
    }

    private fun press() {
        if (step >= 0) { mic?.skip = true; return }
        start()
    }

    /** İzin verildiğinde de çağrılır. */
    fun start() {
        if (step >= 0 || !allowed()) return
        low = Double.NaN; high = Double.NaN
        bar.show(low, high, null)
        a.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        ask(0)
        val m = Mic(); mic = m; m.start()
    }

    private fun ask(i: Int) {
        step = i
        for (k in 0..2) dot(k, k < i, k == i)
        heading.text = steps[i].text; sound.text = steps[i].sound
        live.text = "Dinliyorum"; info.text = "Sesi en az yarım saniye uzat, sonra sus"
        go.text = if (i < 2) "Sonraki adım" else "Bitir"
    }

    /** Sekmeden ya da uygulamadan çıkılınca. */
    fun cancel() { if (step >= 0) { mic?.stop(); mic = null; idle() } }

    private fun onLevel(midi: Double, l: Double, h: Double) {
        bar.now = midi
        if (!midi.isNaN()) live.text = "${noteName(midi)}  ${midiToHz(midi).roundToInt()} Hz"
        if (!l.isNaN()) bar.show(if (low.isNaN()) l else min(low, l), if (high.isNaN()) h else max(high, h), null)
    }

    private fun onStep(l: Double, h: Double) {
        low = if (low.isNaN()) l else min(low, l); high = if (high.isNaN()) h else max(high, h)
        if (step < 2) { ask(step + 1); return }
        mic = null
        prefs.edit().putFloat("pes", low.toFloat()).putFloat("tiz", high.toFloat()).apply()
        idle()
    }

    private fun onFail(message: String) { mic = null; idle(message) }

    /** Üç adım boyunca tek açık mikrofon; adım, nota duyulup susulunca biter. */
    private inner class Mic {
        @Volatile private var running = true
        @Volatile var skip = false

        private fun post(f: () -> Unit) { ui.post { if (mic === this) f() } }
        fun stop() { running = false }

        @SuppressLint("MissingPermission") // İzin start() içinde denetlenir.
        fun start() = Thread {
            var rec: AudioRecord? = null
            try {
                val size = max(AudioRecord.getMinBufferSize(SR, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT), SR / 2)
                val r = AudioRecord(MediaRecorder.AudioSource.MIC, SR, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, size)
                rec = r
                r.startRecording()
                val meter = RangeMeter()
                val s = ShortArray(SR / 25); val b = FloatArray(s.size)
                var done = 0; var waited = 0
                while (running && done < 3) {
                    val n = r.read(s, 0, s.size)
                    if (n < 0) throw IllegalStateException()
                    for (i in 0 until n) b[i] = s[i] / 32768f
                    meter.feed(b, n); waited += n
                    val m = meter.midi; val l = meter.low; val h = meter.high
                    post { onLevel(m, l, h) }
                    val late = waited > 15 * SR
                    if (meter.heard && (skip || meter.silence > 1.2 || late)) {
                        post { onStep(l, h) }
                        meter.next(); done++; waited = 0
                    } else if (done == 2 && (skip || late)) { // Aralık ilk iki adımda belli oldu; seslenme isteğe bağlı.
                        post { onStep(low, high) }
                        done++
                    } else if (skip) {
                        post { live.text = "Önce sesini duymam gerek" }
                    } else if (late) {
                        running = false
                        post { onFail("Sesini duyamadım. Telefona yaklaşıp sesi biraz uzatarak tekrar dene.") }
                    }
                    skip = false
                }
            } catch (_: IllegalStateException) {
                post { onFail("Mikrofon açılamadı. Başka bir uygulama kullanıyor olabilir.") }
            } finally { rec?.release() }
        }.start()
    }
}
