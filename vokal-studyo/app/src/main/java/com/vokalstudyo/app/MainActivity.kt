package com.vokalstudyo.app

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.media.MediaPlayer
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowInsets
import android.view.WindowManager
import android.widget.Button
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.SeekBar
import android.widget.TextView
import android.widget.Toast
import com.vokalstudyo.dsp.Key
import com.vokalstudyo.dsp.Preset
import com.vokalstudyo.dsp.Report
import com.vokalstudyo.dsp.SR
import com.vokalstudyo.dsp.SilentInputException
import com.vokalstudyo.dsp.VocalMaster
import com.vokalstudyo.dsp.Wav
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors
import kotlin.math.roundToInt

class MainActivity : Activity() {
    private val ui = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()
    private val source by lazy { File(filesDir, "kaynak.wav") }
    private val master by lazy { File(filesDir, "master.wav") }

    private lateinit var wave: WaveView
    private lateinit var status: TextView
    private lateinit var record: Button
    private lateinit var pick: Button
    private lateinit var hint: TextView
    private lateinit var keyButton: Button
    private lateinit var go: Button
    private lateinit var bar: ProgressBar
    private lateinit var scroll: ScrollView
    private lateinit var playRow: LinearLayout
    private lateinit var play: Button
    private lateinit var tabOriginal: Button
    private lateinit var tabMaster: Button
    private lateinit var result: LinearLayout
    private lateinit var report: TextView
    private val chips = ArrayList<Button>()
    private lateinit var clean: SeekBar
    private lateinit var tune: SeekBar
    private lateinit var space: SeekBar

    private var preset = Preset.POP
    private var key: Key? = null
    private var recorder: Recorder? = null
    private var busy = false
    private var hasMaster = false
    private var hearMaster = false
    private var original: MediaPlayer? = null
    private var mastered: MediaPlayer? = null

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        build()
        choose(Preset.POP)
        master.delete()
        if (state != null || !openShared(intent)) if (source.exists()) loadSource("Son kaydın hazır") else refresh()
    }

    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); if (!busy && recorder == null) openShared(intent) }

    override fun onStop() {
        super.onStop()
        recorder?.stop()
        if (isPlaying()) togglePlay()
    }

    override fun onDestroy() {
        super.onDestroy()
        ui.removeCallbacksAndMessages(null)
        releasePlayers(); worker.shutdown()
    }

    // ---- Arayüz ----

    private fun dp(v: Int) = (v * resources.displayMetrics.density).roundToInt()

    private fun shape(fill: Int, stroke: Int = fill, radius: Int = 14) = RippleDrawable(
        ColorStateList.valueOf(0x33FFFFFF),
        GradientDrawable().apply { setColor(getColor(fill)); setStroke(dp(1), getColor(stroke)); cornerRadius = dp(radius).toFloat() }, null)

    private fun text(s: String, size: Float, color: Int = R.color.text) = TextView(this).apply {
        text = s; textSize = size; setTextColor(getColor(color))
    }

    private fun button(s: String, onClick: () -> Unit) = Button(this).apply {
        text = s; isAllCaps = false; textSize = 16f; stateListAnimator = null
        minHeight = dp(52); setPadding(dp(16), 0, dp(16), 0)
        setTextColor(getColor(R.color.text)); background = shape(R.color.panel, R.color.line)
        setOnClickListener { onClick() }
    }

    private fun LinearLayout.put(v: View, top: Int = 0, w: Int = MATCH_PARENT, h: Int = WRAP_CONTENT) =
        addView(v, LinearLayout.LayoutParams(w, h).apply { topMargin = dp(top) })

    private fun row(vararg v: View) = LinearLayout(this).apply {
        v.forEachIndexed { i, b -> addView(b, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f).apply { if (i > 0) marginStart = dp(10) }) }
    }

    private fun slider(name: String, into: LinearLayout): SeekBar {
        val value = text("", 15f, R.color.amber)
        val bar = SeekBar(this).apply {
            max = 100; contentDescription = name; minimumHeight = dp(40)
            setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
                override fun onProgressChanged(s: SeekBar, p: Int, user: Boolean) { value.text = if (p == 0) "Kapalı" else "%$p" }
                override fun onStartTrackingTouch(s: SeekBar) {}
                override fun onStopTrackingTouch(s: SeekBar) {}
            })
        }
        into.put(LinearLayout(this).apply {
            addView(text(name, 15f), LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f)); addView(value)
        }, 14)
        into.put(bar)
        return bar
    }

    private fun build() {
        val col = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(20), dp(16), dp(20), dp(16)) }
        col.put(text("Vokal Stüdyo", 26f).apply { typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL) })

        wave = WaveView(this)
        col.put(wave, 16, h = dp(132))
        status = text("", 15f, R.color.dim).apply { gravity = Gravity.CENTER; accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }
        col.put(status, 8)

        tabOriginal = button("Orijinal") { hear(false) }
        tabMaster = button("Stüdyo") { hear(true) }
        play = button("Dinle") { togglePlay() }
        playRow = row(play, tabOriginal, tabMaster)
        col.put(playRow, 12)

        record = button("Kayda başla") { toggleRecord() }
        pick = button("Dosya seç") {
            startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
                .putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("audio/*", "video/*", "application/ogg")), PICK)
        }
        col.put(row(record, pick), 12)

        result = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; background = shape(R.color.panel); setPadding(dp(16), dp(14), dp(16), dp(16)) }
        report = text("", 15f).apply { setLineSpacing(0f, 1.25f) }
        result.put(report)
        result.put(row(button("Kaydet") { export(false) }, button("Paylaş") { export(true) }), 14)
        col.put(result, 16)

        col.put(text("Tarz", 18f), 24)
        val strip = LinearLayout(this)
        for (p in Preset.entries) {
            val b = button(p.title) { choose(p) }
            chips.add(b)
            strip.addView(b, LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply { marginEnd = dp(8) })
        }
        col.put(HorizontalScrollView(this).apply { isHorizontalScrollBarEnabled = false; addView(strip) }, 8)
        hint = text("", 14f, R.color.dim)
        col.put(hint, 8)

        clean = slider("Gürültü ve yankı temizliği", col)
        tune = slider("Ton düzeltme", col)
        space = slider("Stüdyo atmosferi (reverb)", col)
        keyButton = button("") { chooseKey() }
        col.put(keyButton, 12)

        go = button("Stüdyo sesine çevir") { process() }.apply { textSize = 18f; minHeight = dp(60) }
        bar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply { max = 1000 }

        // Ana düğme her zaman görünür: kaydırılan içeriğin altında sabit.
        scroll = ScrollView(this).apply { addView(col); isFillViewport = true }
        val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        root.addView(scroll, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
        root.put(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL; setPadding(dp(20), dp(4), dp(20), dp(12))
            put(bar); put(go, 4)
        })
        root.setOnApplyWindowInsetsListener { v, i ->
            if (android.os.Build.VERSION.SDK_INT >= 30) {
                val s = i.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
                v.setPadding(s.left, s.top, s.right, s.bottom)
            } else @Suppress("DEPRECATION") v.setPadding(0, i.systemWindowInsetTop, 0, i.systemWindowInsetBottom)
            i
        }
        setContentView(root)
    }

    private fun mark(b: Button, on: Boolean) {
        b.background = if (on) shape(R.color.amber) else shape(R.color.panel, R.color.line)
        b.setTextColor(getColor(if (on) R.color.bg else R.color.text))
        b.isSelected = on
    }

    private fun refresh() {
        val rec = recorder != null
        val ready = source.exists() && !rec
        record.text = if (rec) "Kaydı bitir" else "Kayda başla"
        record.setTextColor(getColor(if (rec) R.color.bg else R.color.text))
        record.background = if (rec) shape(R.color.red) else shape(R.color.panel, R.color.line)
        record.isEnabled = !busy; pick.isEnabled = !busy && !rec
        playRow.visibility = if (ready) View.VISIBLE else View.GONE
        play.isEnabled = !busy
        play.text = if (isPlaying()) "Duraklat" else "Dinle"
        tabOriginal.visibility = if (hasMaster) View.VISIBLE else View.GONE
        tabMaster.visibility = tabOriginal.visibility
        mark(tabOriginal, !hearMaster); mark(tabMaster, hearMaster)
        result.visibility = if (hasMaster && ready && !busy) View.VISIBLE else View.GONE
        go.isEnabled = ready && !busy
        go.background = if (go.isEnabled) shape(R.color.amber) else shape(R.color.panel)
        go.setTextColor(getColor(if (go.isEnabled) R.color.bg else R.color.dim))
        go.text = if (busy) "Hazırlanıyor…" else if (hasMaster) "Yeni ayarlarla tekrar çevir" else "Stüdyo sesine çevir"
        bar.visibility = if (busy) View.VISIBLE else View.INVISIBLE
        keyButton.text = "Şarkının tonu: ${key ?: "Otomatik bul"}"
        if (!ready && !rec && !busy) status.text = "Şarkını müziksiz söyle ya da vokal dosyanı seç"
        if (rec || busy) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    private fun choose(p: Preset) {
        preset = p
        Preset.entries.forEachIndexed { i, q -> mark(chips[i], p == q) }
        hint.text = p.hint
        clean.progress = (p.settings.clean * 100).roundToInt()
        tune.progress = (p.settings.tune * 100).roundToInt()
        space.progress = (p.settings.space * 100).roundToInt()
    }

    private fun chooseKey() {
        val keys = listOf(null) + (0 until 12).flatMap { listOf(Key(it, false), Key(it, true)) } + Key.CHROMATIC
        AlertDialog.Builder(this).setTitle("Şarkının tonu")
            .setItems(keys.map { it?.toString() ?: "Otomatik bul" }.toTypedArray()) { _, i -> key = keys[i]; refresh() }
            .show()
    }

    private fun toast(s: String) = Toast.makeText(this, s, Toast.LENGTH_LONG).show()

    // ---- Kayıt ve dosya ----

    private fun toggleRecord() {
        recorder?.let { it.stop(); return }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), MIC); return
        }
        releasePlayers(); hasMaster = false; hearMaster = false
        wave.onSeek = null; wave.startLive()
        recorder = Recorder(source, { level, sec ->
            ui.post { if (recorder != null) { wave.push(level); status.text = if (level > 0.97f) "Çok yüksek! Mikrofondan biraz uzaklaş" else "Kaydediliyor  ${clock(sec)}" } }
        }, { ok -> ui.post { recorder = null; wave.stopLive(); if (ok) loadSource("Kayıt hazır") else { wave.clear(); refresh(); status.text = "Kayıt alınamadı. Mikrofonu başka uygulama kullanıyor olabilir." } } })
            .also { it.start() }
        refresh()
    }

    override fun onRequestPermissionsResult(code: Int, p: Array<out String>, r: IntArray) {
        if (code != MIC) return
        if (r.firstOrNull() == PackageManager.PERMISSION_GRANTED) toggleRecord()
        else toast("Kayıt için mikrofon izni gerekli. Ayarlar > Uygulamalar > Vokal Stüdyo'dan açabilirsin.")
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(code: Int, res: Int, data: Intent?) {
        if (code == PICK && res == RESULT_OK) data?.data?.let { import(it) }
    }

    private fun openShared(i: Intent?): Boolean {
        if (i?.action != Intent.ACTION_SEND) return false
        @Suppress("DEPRECATION") val uri = i.getParcelableExtra<Uri>(Intent.EXTRA_STREAM) ?: return false
        import(uri); return true
    }

    private fun import(uri: Uri) {
        if (busy) return
        releasePlayers(); hasMaster = false; hearMaster = false
        busy = true; bar.isIndeterminate = true; status.text = "Dosya okunuyor"; refresh()
        val tmp = File(filesDir, "gelen.wav")
        worker.execute {
            val r = runCatching { Decoder.decode(applicationContext, uri, tmp).also { tmp.renameTo(source) } }
            ui.post {
                busy = false
                r.onSuccess { loadSource(if (it) "Dosya uzundu, ilk ${MAX_SECONDS / 60} dakikası alındı" else "Dosya hazır") }
                    .onFailure {
                        val m = "Bu dosya okunamadı. MP3, M4A, WAV veya OGG dene."
                        if (source.exists()) loadSource("$m Önceki kaydın duruyor") else { refresh(); status.text = m }
                    }
            }
        }
    }

    private fun loadSource(message: String) {
        busy = true; refresh()
        worker.execute {
            val r = runCatching { val (x, rate) = readSource(source); WaveView.peaks(x) to x.size / rate }
            ui.post {
                busy = false
                r.onSuccess { (p, sec) ->
                    wave.show(p); wave.highlight = false
                    releasePlayers(); original = player(source); wave.onSeek = ::seek
                    refresh(); status.text = "$message  ${clock(sec)}"
                }.onFailure { source.delete(); refresh() }
            }
        }
    }

    // ---- İşleme ----

    private fun process() {
        if (isPlaying()) togglePlay()
        busy = true; bar.isIndeterminate = false; bar.progress = 0; refresh()
        val s = preset.settings.copy(clean = clean.progress / 100.0, tune = tune.progress / 100.0, space = space.progress / 100.0, key = key)
        worker.execute {
            try {
                val (x, rate) = readSource(source)
                val (out, rep) = VocalMaster(s).process(x, rate) { step, p -> ui.post { if (busy) { status.text = step; bar.progress = (p * 1000).toInt() } } }
                val tmp = File(filesDir, "yeni.wav")
                tmp.outputStream().buffered(1 shl 16).use { Wav.write(it, out.left, out.right, SR) }
                val peaks = WaveView.peaks(out.left)
                ui.post { done(tmp, peaks, rep) }
            } catch (_: SilentInputException) { fail("Kayıtta ses bulunamadı. Mikrofona daha yakın söyle.") }
            catch (_: OutOfMemoryError) { fail("Telefonun belleği bu uzunluğa yetmedi. Daha kısa bir kayıt dene.") }
            catch (_: Exception) { fail("İşlem tamamlanamadı. Depolamada yer olduğundan emin olup tekrar dene.") }
        }
    }

    private fun fail(m: String) = ui.post { busy = false; refresh(); status.text = m }.let { }

    private fun done(tmp: File, peaks: FloatArray, r: Report) {
        mastered?.release(); mastered = null
        tmp.renameTo(master)
        busy = false; hasMaster = true
        mastered = player(master); hearMaster = true; applyVolumes()
        seek(0f); wave.show(peaks); wave.highlight = true
        report.text = describe(r)
        refresh(); status.text = "Hazır! Orijinal ile karşılaştır"
        scroll.smoothScrollTo(0, 0)
    }

    private fun describe(r: Report) = buildList {
        r.key?.let {
            add("Ton: $it")
            add("Nota sapması: ${r.errorBefore.roundToInt()} sentten ${r.errorAfter.roundToInt()} sente")
        }
        if (r.roomSeconds > 0.3) add("Oda yankısı bulundu ve azaltıldı (${"%.1f".format(r.roomSeconds)} sn)")
        val fixed = r.clipsFixed + r.clicksFixed
        if (fixed > 0) add("$fixed patlama ve tıkırtı onarıldı")
        add("Ses yüksekliği: ${r.lufsBefore.roundToInt()} LUFS'tan ${r.lufsAfter.roundToInt()} LUFS'a")
    }.joinToString("\n")

    // ---- Dinleme: iki kayıt birlikte çalar, yalnızca biri duyulur ----

    private fun player(f: File) = runCatching {
        MediaPlayer().apply {
            setDataSource(f.path); prepare()
            setOnCompletionListener { if (it === active()) { pauseAll(); seek(0f); wave.position = 0f; refresh() } }
        }
    }.getOrNull()

    private fun active() = if (hearMaster) mastered else original
    private fun isPlaying() = active()?.isPlaying == true

    private fun applyVolumes() {
        original?.setVolume(if (hearMaster) 0f else 1f, if (hearMaster) 0f else 1f)
        mastered?.setVolume(if (hearMaster) 1f else 0f, if (hearMaster) 1f else 0f)
    }

    private fun pauseAll() { for (p in listOfNotNull(original, mastered)) if (p.isPlaying) p.pause() }

    private fun togglePlay() {
        val a = active() ?: return
        if (a.isPlaying) pauseAll() else {
            val other = if (hearMaster) original else mastered
            other?.seekTo(a.currentPosition.toLong(), MediaPlayer.SEEK_CLOSEST)
            applyVolumes(); a.start(); other?.start(); tick()
        }
        refresh()
    }

    private fun tick() {
        val a = active() ?: return
        if (!a.isPlaying) return
        wave.position = a.currentPosition.toFloat() / a.duration.coerceAtLeast(1)
        ui.postDelayed(::tick, 50)
    }

    private fun hear(m: Boolean) {
        if (m == hearMaster) return
        val from = active(); hearMaster = m
        // Çalmıyorken konumu taşı; çalarken ikisi zaten eşzamanlı.
        if (from?.isPlaying != true) from?.let { active()?.seekTo(it.currentPosition.toLong(), MediaPlayer.SEEK_CLOSEST) }
        applyVolumes(); wave.highlight = m; refresh()
    }

    private fun seek(p: Float) {
        for (m in listOfNotNull(original, mastered)) m.seekTo((p * m.duration).toLong(), MediaPlayer.SEEK_CLOSEST)
    }

    private fun releasePlayers() { original?.release(); original = null; mastered?.release(); mastered = null }

    // ---- Dışa aktarma ----

    private fun export(share: Boolean) {
        AlertDialog.Builder(this).setTitle(if (share) "Hangi biçimde paylaşılsın?" else "Hangi biçimde kaydedilsin?")
            .setItems(arrayOf("M4A: küçük dosya, her yerde açılır", "WAV: kayıpsız, montaj için")) { _, i -> export(share, i == 0) }
            .show()
    }

    private fun export(share: Boolean, m4a: Boolean) {
        if (isPlaying()) togglePlay()
        busy = true; bar.isIndeterminate = true; status.text = "Dosya hazırlanıyor"; refresh()
        val name = "Vokal " + SimpleDateFormat("yyyy-MM-dd HH.mm.ss", Locale.ROOT).format(Date())
        worker.execute {
            val r = runCatching { Exporter.save(applicationContext, master, m4a, name) }
            ui.post {
                busy = false; refresh()
                r.onSuccess { uri ->
                    status.text = "Müzik/Vokal Stüdyo klasörüne kaydedildi"
                    if (share) startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType(if (m4a) "audio/mp4" else "audio/x-wav")
                        .putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION), "Paylaş"))
                }.onFailure { status.text = "Dosya kaydedilemedi. Depolamada yer olduğundan emin ol." }
            }
        }
    }

    private fun clock(s: Int) = "%d:%02d".format(s / 60, s % 60)

    private companion object { const val PICK = 1; const val MIC = 2 }
}
