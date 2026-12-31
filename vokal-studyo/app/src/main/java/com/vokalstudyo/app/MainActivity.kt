package com.vokalstudyo.app

import android.Manifest
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.LayerDrawable
import android.provider.OpenableColumns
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
import android.widget.CheckBox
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
import com.vokalstudyo.dsp.Vibe
import com.vokalstudyo.dsp.VibeEngine
import com.vokalstudyo.dsp.VocalMaster
import com.vokalstudyo.dsp.Wav
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors
import kotlin.math.abs
import kotlin.math.roundToInt

class MainActivity : UiActivity(), PlaybackHost {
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
    private lateinit var abRow: LinearLayout
    private lateinit var markRow: LinearLayout
    private lateinit var loop: CheckBox
    private lateinit var play: Button
    private lateinit var speed: SeekBar
    private lateinit var reverb: SeekBar
    private lateinit var saveRow: LinearLayout
    private val vibes = ArrayList<Button>()
    private val speeds = ArrayList<Button>()
    private lateinit var tabOriginal: Button
    private lateinit var tabMaster: Button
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
    private var player: Player? = null
    private var name = "Vokal"
    private lateinit var range: RangeTab
    private lateinit var tabs: List<TextView>
    private lateinit var pages: List<View>
    /** Mikrofon izni verilince sürdürülecek iş. */
    private var afterPermission: () -> Unit = {}

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        PlaybackService.host = this
        build()
        choose(Preset.POP)
        setVibe(1.0, 0.0)
        name = getPreferences(MODE_PRIVATE).getString("ad", null) ?: name
        master.delete()
        if (state != null || !openShared(intent)) if (source.exists()) loadSource("Son kaydın hazır") else refresh()
    }

    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); if (!busy && recorder == null) openShared(intent) }

    override fun onStart() {
        super.onStart()
        visible = true
        if (!isPlaying()) PlaybackService.sync(this) // Durdurulmuş şarkının bildirimi artık gereksiz.
        refresh(); if (player != null && !busy) showTime()
        tick()
    }

    /** Çalan şarkı arka planda sürer; mikrofon ise kapanır. */
    override fun onStop() {
        super.onStop()
        visible = false
        recorder?.stop()
        range.cancel()
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        @Suppress("DEPRECATION")
        if (isPlaying()) moveTaskToBack(true) else super.onBackPressed()
    }

    override fun onDestroy() {
        super.onDestroy()
        ui.removeCallbacksAndMessages(null)
        releasePlayer(); worker.shutdown()
        if (PlaybackService.host === this) PlaybackService.host = null
    }

    // ---- Arayüz ----

    private fun build() {
        val col = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(20), dp(16), dp(20), dp(16)) }
        wave = WaveView(this)
        col.put(wave, 16, h = dp(132))
        status = text("", 15f, R.color.dim).apply { gravity = Gravity.CENTER; accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }
        col.put(status, 8)

        play = button("Dinle") { togglePlay() }
        playRow = row(button("−5 sn") { skip(-5) }, play, button("+5 sn") { skip(5) })
        col.put(playRow, 10)
        tabOriginal = button("Orijinal") { hear(false) }
        tabMaster = button("Stüdyo") { hear(true) }
        abRow = row(tabOriginal, tabMaster)
        col.put(abRow, 10)
        loop = CheckBox(this).apply {
            text = "İşaretten tekrar çal"; textSize = 15f; setTextColor(getColor(R.color.text)); minHeight = dp(48)
            setOnCheckedChangeListener { _, on -> player?.loop = on; showMarker() }
        }
        markRow = LinearLayout(this).apply { gravity = Gravity.CENTER_VERTICAL }
        markRow.addView(loop, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
        markRow.addView(button("İşareti buraya koy") { player?.let { it.marker = it.fraction }; loop.isChecked = true; showMarker() }.apply { textSize = 14f })
        col.put(markRow, 6)

        record = button("Kayda başla") { toggleRecord() }
        pick = button("Dosya seç") { openPicker(PICK) }
        col.put(row(record, pick), 12)

        report = text("", 15f).apply { setLineSpacing(0f, 1.25f); background = shape(R.color.panel); setPadding(dp(16), dp(14), dp(16), dp(14)) }
        col.put(report, 12)
        saveRow = row(button("Kaydet") { export(false) }, button("Paylaş") { export(true) })
        col.put(saveRow, 10)

        col.put(text("Hız ve reverb", 18f), 24)
        for (v in Vibe.entries) vibes.add(button(v.title) { setVibe(v.speed, v.reverb) })
        col.put(strip(vibes), 8)
        speed = slider("Hız", col, 150, { String.format(Locale.ROOT, "%.2f×", toSpeed(it)) }) { _, _ -> vibeChanged() }
        for (s in SPEEDS) speeds.add(button("${s.toString().removeSuffix(".0")}×") { setVibe(s, null) }.apply { textSize = 14f; minHeight = dp(44) })
        col.put(strip(speeds), 4)
        reverb = slider("Reverb", col) { _, _ -> vibeChanged() }

        col.put(text("Stüdyo vokal", 18f), 28)
        col.put(text("Yalnızca müziksiz vokal için. Müzikli şarkıda üstteki hız ve reverb'ü kullan.", 14f, R.color.dim), 4)
        for (p in Preset.entries) chips.add(button(p.title) { choose(p) })
        col.put(strip(chips), 10)
        hint = text("", 14f, R.color.dim)
        col.put(hint, 8)

        clean = slider("Gürültü ve yankı temizliği", col)
        tune = slider("Ton düzeltme", col)
        space = slider("Vokal atmosferi", col)
        keyButton = button("") { chooseKey() }
        col.put(keyButton, 12)

        go = button("Stüdyo sesine çevir") { process() }.apply { textSize = 18f; minHeight = dp(60) }
        bar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply { max = 1000 }

        // Ana düğme her zaman görünür: kaydırılan içeriğin altında sabit.
        scroll = ScrollView(this).apply { addView(col); isFillViewport = true }
        val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        root.put(text("Vokal Stüdyo", 26f).apply {
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL); setPadding(dp(20), dp(12), dp(20), dp(4))
        })
        range = RangeTab(this) { (recorder == null).also { if (!it) toast("Önce kaydı bitir") } && micAllowed { range.start() }.also { if (it) pausePlayer() } }
        tabs = listOf("Vokal", "Ses aralığı").mapIndexed { i, t ->
            text(t, 16f).apply { gravity = Gravity.CENTER; minHeight = dp(48); setOnClickListener { showPage(i) } }
        }
        root.put(row(*tabs.toTypedArray()))
        val studio = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        studio.addView(scroll, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
        pages = listOf(studio, range.view)
        for (p in pages) root.addView(p, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
        studio.put(LinearLayout(this).apply {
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
        showPage(0)
    }

    private fun showPage(i: Int) {
        if (i == 0) range.cancel()
        pages.forEachIndexed { k, p -> p.visibility = if (k == i) View.VISIBLE else View.GONE }
        tabs.forEachIndexed { k, t ->
            t.isSelected = k == i
            t.setTextColor(getColor(if (k == i) R.color.amber else R.color.dim))
            t.background = LayerDrawable(arrayOf(ColorDrawable(getColor(if (k == i) R.color.amber else R.color.line)), ColorDrawable(getColor(R.color.bg))))
                .apply { setLayerInset(1, 0, 0, 0, dp(if (k == i) 3 else 1)) }
        }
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
        markRow.visibility = playRow.visibility
        abRow.visibility = if (hasMaster && ready) View.VISIBLE else View.GONE
        mark(tabOriginal, !hearMaster); mark(tabMaster, hearMaster)
        report.visibility = if (hasMaster && ready && !busy) View.VISIBLE else View.GONE
        saveRow.visibility = if (ready && !busy) View.VISIBLE else View.GONE
        primary(go, ready && !busy)
        go.text = if (busy) "Hazırlanıyor…" else if (hasMaster) "Yeni ayarlarla tekrar çevir" else "Stüdyo sesine çevir"
        bar.visibility = if (busy) View.VISIBLE else View.INVISIBLE
        keyButton.text = "Şarkının tonu: ${key ?: "Otomatik bul"}"
        if (!ready && !rec && !busy) status.text = "Şarkını söyle ya da bir dosya seç"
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
        if (!micAllowed(::toggleRecord)) return
        releasePlayer(); hasMaster = false; hearMaster = false
        wave.onSeek = null; wave.startLive()
        recorder = Recorder(source, { level, sec ->
            ui.post { if (recorder != null) { wave.push(level); status.text = if (level > 0.97f) "Çok yüksek! Mikrofondan biraz uzaklaş" else "Kaydediliyor  ${clock(sec)}" } }
        }, { ok -> ui.post { recorder = null; wave.stopLive(); if (ok) { remember("Vokal"); loadSource("Kayıt hazır") } else { wave.clear(); refresh(); status.text = "Kayıt alınamadı. Mikrofonu başka uygulama kullanıyor olabilir." } } })
            .also { it.start() }
        refresh()
    }

    private fun micAllowed(then: () -> Unit): Boolean {
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) return true
        afterPermission = then
        requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), MIC)
        return false
    }

    override fun onRequestPermissionsResult(code: Int, p: Array<out String>, r: IntArray) {
        if (code != MIC) return
        if (r.firstOrNull() == PackageManager.PERMISSION_GRANTED) afterPermission()
        else toast("Bunun için mikrofon izni gerekli. Ayarlar > Uygulamalar > Vokal Stüdyo'dan açabilirsin.")
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(code: Int, res: Int, data: Intent?) {
        if (code == PICK && res == RESULT_OK) data?.data?.let { import(it) }
    }

    private fun openShared(i: Intent?): Boolean {
        if (i?.action != Intent.ACTION_SEND) return false
        @Suppress("DEPRECATION") val uri = i.getParcelableExtra<Uri>(Intent.EXTRA_STREAM) ?: return false
        showPage(0); import(uri); return true
    }

    private fun import(uri: Uri) {
        if (busy) return
        releasePlayer(); hasMaster = false; hearMaster = false
        busy = true; bar.isIndeterminate = true; status.text = "Dosya okunuyor"; refresh()
        val label = runCatching {
            contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null }
        }.getOrNull()?.substringBeforeLast('.') ?: "Şarkı"
        val tmp = File(filesDir, "gelen.wav")
        worker.execute {
            val r = runCatching { Decoder.decode(applicationContext, uri, tmp) { p -> ui.post { if (busy) status.text = "Dosya okunuyor %${(p * 100).toInt().coerceIn(0, 100)}" } }.also { tmp.renameTo(source) } }
            ui.post {
                busy = false
                r.onSuccess { remember(label); loadSource(if (it) "Dosya uzundu, ilk ${MAX_SECONDS / 60} dakikası alındı" else "Dosya hazır") }
                    .onFailure {
                        val m = "Bu dosya okunamadı. MP3, M4A, WAV veya OGG dene."
                        if (source.exists()) loadSource("$m Önceki kaydın duruyor") else { refresh(); status.text = m }
                    }
            }
        }
    }

    private fun remember(n: String) { name = n; getPreferences(MODE_PRIVATE).edit().putString("ad", n).apply() }

    private fun loadSource(message: String) {
        busy = true; refresh()
        worker.execute {
            val r = runCatching { WavFile(source).use { WaveView.peaks(it) } }
            ui.post {
                busy = false
                r.onSuccess { p ->
                    releasePlayer(); player = Player(source).also { p -> p.onLoop = { ui.post { if (player === p) PlaybackService.sync(this) } } }; loop.isChecked = false
                    wave.show(p); wave.highlight = false; wave.onSeek = { player?.seek(it); seeked() }
                    note = message; vibeChanged(); refresh(); showTime()
                }.onFailure { source.delete(); refresh() }
            }
        }
    }

    // ---- İşleme ----

    private fun process() {
        if ((player?.seconds ?: 0.0) > MAX_STUDIO_SECONDS + 1) { toast("Stüdyo dönüşümü en fazla ${MAX_STUDIO_SECONDS / 60} dakikalık kayıtta çalışır"); return }
        pausePlayer()
        busy = true; bar.isIndeterminate = false; bar.progress = 0; refresh()
        val s = preset.settings.copy(clean = clean.progress / 100.0, tune = tune.progress / 100.0, space = space.progress / 100.0, key = key)
        worker.execute {
            try {
                val (x, rate) = readMono(source)
                val (out, rep) = VocalMaster(s).process(x, rate) { step, p -> ui.post { if (busy) { status.text = step; bar.progress = (p * 1000).toInt() } } }
                val tmp = File(filesDir, "yeni.wav")
                tmp.outputStream().buffered(1 shl 16).use { Wav.write(it, out.left, out.right, SR) }
                val peaks = WavFile(tmp).use { WaveView.peaks(it) }
                ui.post { done(tmp, peaks, rep) }
            } catch (_: SilentInputException) { fail("Kayıtta ses bulunamadı. Mikrofona daha yakın söyle.") }
            catch (_: OutOfMemoryError) { fail("Telefonun belleği bu uzunluğa yetmedi. Daha kısa bir kayıt dene.") }
            catch (_: Exception) { fail("İşlem tamamlanamadı. Depolamada yer olduğundan emin olup tekrar dene.") }
        }
    }

    private fun fail(m: String) = ui.post { busy = false; refresh(); status.text = m }.let { }

    private fun done(tmp: File, peaks: FloatArray, r: Report) {
        val p = player ?: return
        p.setMaster(null); tmp.renameTo(master); p.setMaster(master)
        busy = false; hasMaster = true; hearMaster = true
        p.choose(true); p.seek(0f)
        wave.show(peaks); wave.highlight = true
        report.text = describe(r)
        note = "Hazır! Orijinal ile karşılaştır"; refresh(); showTime()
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

    // ---- Dinleme ----

    /** Süre satırının önünde duran kısa bilgi. */
    private var note = ""

    private fun toSpeed(p: Int) = 0.5 + p / 100.0
    private fun isPlaying() = player?.playing == true

    private fun setVibe(s: Double, r: Double?) {
        speed.progress = ((s - 0.5) * 100).roundToInt()
        if (r != null) reverb.progress = (r * 100).roundToInt()
        vibeChanged()
    }

    private fun currentVibe() = Vibe.entries.firstOrNull { abs(it.speed - toSpeed(speed.progress)) < 0.001 && abs(it.reverb - reverb.progress / 100.0) < 0.001 }

    private fun vibeChanged() {
        if (!::reverb.isInitialized) return
        val s = toSpeed(speed.progress)
        player?.let { it.speed = s; it.reverb = reverb.progress / 100.0 }
        val v = currentVibe()
        Vibe.entries.forEachIndexed { i, e -> mark(vibes[i], e == v) }
        SPEEDS.forEachIndexed { i, e -> mark(speeds[i], abs(e - s) < 0.001) }
        if (player != null && !busy) showTime()
    }

    private fun showTime() {
        val p = player ?: return
        val total = p.seconds / toSpeed(speed.progress)
        wave.position = p.fraction
        val t = "${clock((total * p.fraction).toInt())} / ${clock(total.toInt())}"
        status.text = if (note.isEmpty()) t else "$note\n$t"
    }

    private fun showMarker() { wave.marker = if (loop.isChecked) player?.marker ?: 0f else -1f }

    private fun togglePlay() = setPlaying(!isPlaying())

    private fun pausePlayer() = setPlaying(false)

    private fun tick() { if (visible && isPlaying()) { showTime(); ui.removeCallbacks(ticker); ui.postDelayed(ticker, 60) } }
    private val ticker = Runnable { tick() }

    // ---- Bildirim ve kulaklık denetimi ----

    override var visible = false; private set
    override val playing get() = isPlaying()
    override val songTitle get() = name
    override val durationMs get() = ((player?.seconds ?: 0.0) / toSpeed(speed.progress) * 1000).toLong()
    override val positionMs get() = (durationMs * (player?.fraction ?: 0f)).toLong()

    override fun setPlaying(on: Boolean) {
        val p = player ?: return
        if (on == p.playing || (on && (busy || recorder != null))) return
        if (on) {
            range.cancel()
            note = ""; p.play { ui.post { if (player === p) { refresh(); showTime(); PlaybackService.sync(this) } } }; tick()
        } else p.pause()
        refresh(); showTime()
        PlaybackService.sync(this)
    }

    override fun seekToMs(ms: Long) { player?.seek(ms.toFloat() / durationMs.coerceAtLeast(1)); seeked() }

    private fun seeked() { showTime(); PlaybackService.sync(this) }

    private fun skip(sec: Int) {
        val p = player ?: return
        p.seek(p.fraction + (sec * toSpeed(speed.progress) / p.seconds).toFloat()); seeked()
    }

    private fun hear(m: Boolean) {
        if (m == hearMaster) return
        hearMaster = m; player?.choose(m)
        wave.highlight = m; refresh()
    }

    private fun releasePlayer() { pausePlayer(); player?.close(); player = null; loop.isChecked = false; wave.marker = -1f }

    // ---- Dışa aktarma ----

    private fun export(share: Boolean) {
        val s = toSpeed(speed.progress); val r = reverb.progress / 100.0
        val v = currentVibe()
        val tag = listOfNotNull(
            if (hearMaster) "Stüdyo" else null,
            if (v == Vibe.ORIGINAL) null else v?.title ?: (String.format(Locale.ROOT, "%.2fx", s) + if (r > 0) " Reverb" else ""),
        ).joinToString(", ").ifEmpty { "Orijinal" }
        askFormat((if (share) "Paylaş: " else "Kaydet: ") + tag) { export(share, it, s, r, tag) }
    }

    private fun export(share: Boolean, m4a: Boolean, s: Double, r: Double, tag: String) {
        if (busy) return
        pausePlayer()
        busy = true; bar.isIndeterminate = false; bar.progress = 0; status.text = "Dosya hazırlanıyor"; refresh()
        val from = if (hearMaster) master else source
        val stamp = SimpleDateFormat("yyyy-MM-dd HH.mm.ss", Locale.ROOT).format(Date())
        val label = "$name ($tag) $stamp".replace(Regex("[\\\\/:*?\"<>|\\p{Cntrl}]"), "_")
        worker.execute {
            val out = File(cacheDir, "cikis.wav")
            val res = runCatching {
                render(from, out, s, r) { p -> ui.post { if (busy) bar.progress = (p * 1000).toInt() } }
                ui.post { bar.isIndeterminate = true }
                Exporter.save(applicationContext, out, m4a, label)
            }
            out.delete()
            ui.post {
                busy = false
                note = if (res.isSuccess) "Müzik/Vokal Stüdyo klasörüne kaydedildi" else "Dosya kaydedilemedi. Depolamada yer olduğundan emin ol."
                refresh(); showTime()
                if (share) res.onSuccess { shareAudio(it, m4a) }
            }
        }
    }

    /** Dinlenen sesin aynısını, aynı motorla dosyaya yazar. */
    private fun render(from: File, out: File, s: Double, r: Double, progress: (Double) -> Unit) {
        if (from == master && s == 1.0 && r == 0.0) { from.copyTo(out, true); return }
        WavFile(from).use { src ->
            val e = VibeEngine(src).apply { speed = s; reverb = r }
            val w = SourceWriter(out, 2)
            var ok = false
            try {
                val b = FloatArray(16384); var k = 0
                while (true) {
                    val n = e.render(b, 8192); if (n == 0) break
                    for (i in 0 until 2 * n) w.add(b[i])
                    if (k++ % 16 == 0) progress(e.position / src.frames)
                }
                w.finish(SR); ok = true
            } finally { if (!ok) w.abort() }
        }
    }

    private companion object { val SPEEDS = doubleArrayOf(0.5, 0.75, 1.0, 1.25, 1.5, 2.0); const val PICK = 1; const val MIC = 2 }
}
