package com.vokalstudyo.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager

/** Servisin denetlediği oynatıcı; ekranla aynı iş parçacığında çağrılır. */
interface PlaybackHost {
    val playing: Boolean
    val songTitle: String
    val durationMs: Long
    val positionMs: Long
    val visible: Boolean
    fun setPlaying(on: Boolean)
    fun seekToMs(ms: Long)
}

/**
 * Uygulama arka plandayken ya da ekran kilitliyken çalmayı sürdürür; bildirimde ve kulaklıkta
 * durdur/devam denetimi verir. Arama gelince ya da kulaklık çıkınca durdurur.
 */
class PlaybackService : Service() {
    private val ui = Handler(Looper.getMainLooper())
    private val audio by lazy { getSystemService(AudioManager::class.java) }
    private val expire = Runnable { stopSelf() }
    private lateinit var session: MediaSession
    private lateinit var wake: PowerManager.WakeLock
    private lateinit var focus: AudioFocusRequest
    private var focused = false
    private var resume = false

    private val noisy = object : BroadcastReceiver() {
        override fun onReceive(c: Context, i: Intent) { resume = false; host?.setPlaying(false) }
    }

    override fun onCreate() {
        super.onCreate()
        service = this
        getSystemService(NotificationManager::class.java)
            .createNotificationChannel(NotificationChannel(CHANNEL, "Çalan şarkı", NotificationManager.IMPORTANCE_LOW))
        wake = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "vokalstudyo:cal").apply { setReferenceCounted(false) }
        session = MediaSession(this, "Vokal Stüdyo").apply {
            setCallback(object : MediaSession.Callback() {
                override fun onPlay() { host?.setPlaying(true) }
                override fun onPause() { host?.setPlaying(false) }
                override fun onStop() = close()
                override fun onSeekTo(pos: Long) { host?.seekToMs(pos) }
            })
            isActive = true
        }
        focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build())
            .setOnAudioFocusChangeListener({ change ->
                when (change) {
                    AudioManager.AUDIOFOCUS_GAIN -> if (resume) { resume = false; host?.setPlaying(true) }
                    AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> if (host?.playing == true) { resume = true; host?.setPlaying(false) }
                    AudioManager.AUDIOFOCUS_LOSS -> { focused = false; resume = false; host?.setPlaying(false) }
                }
            }, ui).build()
        registerReceiver(noisy, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY))
    }

    override fun onStartCommand(i: Intent?, flags: Int, id: Int): Int {
        when (i?.action) {
            TOGGLE -> host?.let { it.setPlaying(!it.playing) }
            CLOSE -> { close(); return START_NOT_STICKY }
        }
        update()
        return START_NOT_STICKY
    }

    private fun close() { resume = false; host?.setPlaying(false); stopSelf() }

    private fun update() {
        val h = host ?: return stopSelf()
        ui.removeCallbacks(expire)
        if (h.playing) {
            resume = false
            if (!focused) focused = audio.requestAudioFocus(focus) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
            if (!focused) { h.setPlaying(false); return } // Telefon görüşmesi sürüyor.
            wake.acquire(MAX_SECONDS * 4000L)
        } else {
            if (wake.isHeld) wake.release()
            if (focused && !resume) { audio.abandonAudioFocusRequest(focus); focused = false }
            // Ekrandayken durdurulduysa bildirime gerek yok; arka planda ise devam edilebilsin diye bir süre kalır.
            if (h.visible && !resume) return stopSelf()
            ui.postDelayed(expire, 10 * 60_000L)
        }
        session.setMetadata(MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, h.songTitle).putString(MediaMetadata.METADATA_KEY_ARTIST, "Vokal Stüdyo")
            .putLong(MediaMetadata.METADATA_KEY_DURATION, h.durationMs).build())
        session.setPlaybackState(PlaybackState.Builder()
            .setActions(PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE or
                PlaybackState.ACTION_SEEK_TO or PlaybackState.ACTION_STOP)
            .setState(if (h.playing) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED, h.positionMs, if (h.playing) 1f else 0f).build())
        try { startForeground(1, notification(h)) } catch (_: IllegalStateException) { close() } // Sistem arka planda başlatmaya izin vermedi.
    }

    private fun notification(h: PlaybackHost): Notification {
        fun command(a: String) = PendingIntent.getService(this, 0, Intent(this, PlaybackService::class.java).setAction(a), PendingIntent.FLAG_IMMUTABLE)
        fun action(icon: Int, title: String, a: String) =
            Notification.Action.Builder(android.graphics.drawable.Icon.createWithResource(this, icon), title, command(a)).build()
        val open = PendingIntent.getActivity(this, 0,
            Intent(this, MainActivity::class.java).setAction(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_note).setContentTitle(h.songTitle).setContentText("Vokal Stüdyo")
            .setContentIntent(open).setDeleteIntent(command(CLOSE)).setOngoing(h.playing).setShowWhen(false)
            .setVisibility(Notification.VISIBILITY_PUBLIC).setCategory(Notification.CATEGORY_TRANSPORT)
            .addAction(if (h.playing) action(android.R.drawable.ic_media_pause, "Duraklat", TOGGLE) else action(android.R.drawable.ic_media_play, "Devam et", TOGGLE))
            .addAction(action(android.R.drawable.ic_menu_close_clear_cancel, "Kapat", CLOSE))
            .setStyle(Notification.MediaStyle().setMediaSession(session.sessionToken).setShowActionsInCompactView(0, 1))
            .build()
    }

    /** Uygulama son kullanılanlardan atıldı. */
    override fun onTaskRemoved(i: Intent?) = close()

    override fun onDestroy() {
        service = null
        ui.removeCallbacks(expire); unregisterReceiver(noisy)
        audio.abandonAudioFocusRequest(focus)
        if (wake.isHeld) wake.release()
        session.release()
        super.onDestroy()
    }

    override fun onBind(i: Intent?): IBinder? = null

    companion object {
        private const val CHANNEL = "cal"
        private const val TOGGLE = "toggle"
        private const val CLOSE = "close"
        var host: PlaybackHost? = null
        private var service: PlaybackService? = null

        /** Çalma durumu her değiştiğinde çağrılır; servis gerekiyorsa başlar, gerekmiyorsa kapanır. */
        fun sync(ctx: Context) {
            val s = service
            if (s != null) s.update()
            // Çalma ekran açıkken başlar; o anda normal servis başlatmaya izin vardır.
            else if (host?.playing == true) try { ctx.startService(Intent(ctx, PlaybackService::class.java)) } catch (_: IllegalStateException) { }
        }
    }
}
