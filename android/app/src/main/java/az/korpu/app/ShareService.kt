package az.korpu.app

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.content.res.Configuration
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat

/** What the screen shows about the running share. Read and written on the main thread only. */
object ShareState {
    var running = false; private set
    var code = ""; private set
    var password = ""; private set
    var status = "closed"; private set
    var viewers: List<Viewer> = emptyList(); private set
    var error: String? = null; private set

    private val main = Handler(Looper.getMainLooper())
    private val listeners = LinkedHashSet<() -> Unit>()

    fun listen(l: () -> Unit) { listeners += l }
    fun unlisten(l: () -> Unit) { listeners -= l }
    private fun changed() { for (l in listeners.toList()) l() }

    fun begin(code: String, password: String) {
        running = true; this.code = code; this.password = password
        status = "connecting"; viewers = emptyList(); error = null
        changed()
    }
    fun end(error: String? = null) {
        running = false; status = "closed"; viewers = emptyList(); this.error = error
        changed()
    }
    fun setStatus(s: String) = main.post { if (running) { status = s; changed() } }
    fun setViewers(v: List<Viewer>) = main.post { if (running) { viewers = v; changed() } }
    fun clearError() { error = null }
}

/**
 * Foreground service that owns the screen capture. Android requires one (type mediaProjection) for as long as
 * the screen is being recorded, and shows its notification the whole time, so sharing is never silent.
 */
class ShareService : Service(), HostCore.Listener {

    companion object {
        private const val ACTION_START = "az.korpu.app.START"
        private const val ACTION_STOP = "az.korpu.app.STOP"
        private const val EXTRA_DATA = "projection"
        private const val CH_ONGOING = "share"
        private const val CH_EVENTS = "events"
        private const val ID_ONGOING = 1

        @Volatile private var host: HostCore? = null

        fun start(ctx: Context, projectionData: Intent) {
            val i = Intent(ctx, ShareService::class.java).setAction(ACTION_START).putExtra(EXTRA_DATA, projectionData)
            ContextCompat.startForegroundService(ctx, i)
        }

        fun stop(ctx: Context) {
            ctx.startService(Intent(ctx, ShareService::class.java).setAction(ACTION_STOP))
        }

        fun kick(sid: String) { val h = host ?: return; Exec.post { h.kick(sid) } }
    }

    private val main = Handler(Looper.getMainLooper())
    private var wake: PowerManager.WakeLock? = null
    private var nextId = 100

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_START -> begin(intent)
            ACTION_STOP -> shutdown(null)
            else -> if (host == null) stopSelf()
        }
        return START_NOT_STICKY
    }

    private fun begin(intent: Intent) {
        val data = IntentCompat.getParcelableExtra(intent, EXTRA_DATA, Intent::class.java)
        if (data == null || host != null) { if (host == null) stopSelf(); return }
        channels()
        val h = HostCore(applicationContext, data, this)
        // Must be in the foreground with the mediaProjection type before the projection is used (Android 10+/14+).
        val type = if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION else 0
        try {
            ServiceCompat.startForeground(this, ID_ONGOING, ongoing(h.code), type)
        } catch (e: Exception) {
            Log.e(K.TAG, "startForeground", e)
            ShareState.end("Android paylaşımı başlatmağa icazə vermədi.")
            stopSelf()
            return
        }
        host = h
        ShareState.begin(h.code, h.password)
        val pm = getSystemService(PowerManager::class.java)
        wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "korpu:share").apply { setReferenceCounted(false); acquire(6 * 60 * 60_000L) }
        Exec.post {
            try { h.start() } catch (t: Throwable) {
                Log.e(K.TAG, "host start", t)
                main.post { shutdown("Ekran paylaşımı başlamadı: ${t.message ?: t.javaClass.simpleName}") }
            }
        }
    }

    private fun shutdown(error: String?) {
        val h = host
        host = null
        if (h != null) Exec.post { h.stop() }
        if (ShareState.running || error != null) ShareState.end(error)
        wake?.let { if (it.isHeld) it.release() }
        wake = null
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        if (host != null) shutdown(null)
        super.onDestroy()
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        val h = host ?: return
        Exec.post { h.onRotate() }
    }

    // ---- HostCore.Listener (called on the core thread) -------------------------------------------
    override fun onStatus(status: String) { ShareState.setStatus(status) }

    override fun onViewers(list: List<Viewer>) {
        ShareState.setViewers(list)
        main.post {
            val code = ShareState.code
            if (host != null && code.isNotEmpty()) notify(ID_ONGOING, ongoing(code, list.count { it.state == "active" }))
        }
    }

    override fun onNotice(title: String, text: String) {
        main.post {
            if (host == null) return@post
            val n = NotificationCompat.Builder(this, CH_EVENTS)
                .setSmallIcon(R.drawable.ic_stat)
                .setContentTitle(title)
                .setContentText(text)
                .setContentIntent(openApp())
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .build()
            notify(nextId++, n)
        }
    }

    override fun onProjectionStopped() { main.post { shutdown(null) } }

    // ---- notifications ----------------------------------------------------------------------------
    private fun channels() {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CH_ONGOING, "Ekran paylaşımı", NotificationManager.IMPORTANCE_LOW).apply {
            description = "Paylaşım davam etdikcə görünür."
            setShowBadge(false)
        })
        nm.createNotificationChannel(NotificationChannel(CH_EVENTS, "Qoşulmalar", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "Kimsə qoşulanda və ya ayrılanda xəbər verir."
        })
    }

    private fun openApp(): PendingIntent = PendingIntent.getActivity(
        this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    private fun ongoing(code: String, watching: Int = 0): Notification {
        val stop = PendingIntent.getService(
            this, 1, Intent(this, ShareService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val text = if (watching > 0) "$watching nəfər baxır · Kod ${Crypto.formatCode(code)}" else "Kod ${Crypto.formatCode(code)} · qoşulma gözlənilir"
        return NotificationCompat.Builder(this, CH_ONGOING)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle("Ekranınız paylaşılır")
            .setContentText(text)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setContentIntent(openApp())
            .addAction(0, "Dayandır", stop)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .build()
    }

    private fun notify(id: Int, n: Notification) {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return
        getSystemService(NotificationManager::class.java).notify(id, n)
    }
}
