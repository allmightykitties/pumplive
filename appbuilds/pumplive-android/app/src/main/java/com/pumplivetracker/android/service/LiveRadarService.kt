package com.pumplivetracker.android.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import androidx.core.graphics.drawable.IconCompat
import com.pumplivetracker.android.MainActivity
import com.pumplivetracker.android.data.model.Formatters
import com.pumplivetracker.android.data.model.NotificationSubtitleMode
import com.pumplivetracker.android.data.repo.TrackerRepository
import com.pumplivetracker.android.data.repo.TrackerUiState
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

class LiveRadarService : Service() {
    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var pollJob: Job? = null
    private var isScreenOff = false
    private lateinit var repo: TrackerRepository

    private val screenReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            when (intent?.action) {
                Intent.ACTION_SCREEN_OFF -> isScreenOff = true
                Intent.ACTION_SCREEN_ON -> {
                    isScreenOff = false
                    serviceScope.launch {
                        val state = repo.refresh(force = false)
                        notifyUpdate(state)
                    }
                }
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        repo = TrackerRepository.get(this)
        ensureChannel()
        val filter = IntentFilter().apply {
            addAction(Intent.ACTION_SCREEN_OFF)
            addAction(Intent.ACTION_SCREEN_ON)
        }
        ContextCompat.registerReceiver(this, screenReceiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                serviceScope.launch {
                    repo.prefsStore.setLiveRadarEnabled(false)
                    stopForeground(STOP_FOREGROUND_REMOVE)
                    stopSelf()
                }
                return START_NOT_STICKY
            }
            ACTION_REFRESH -> {
                serviceScope.launch {
                    val state = repo.refresh(force = true)
                    notifyUpdate(state)
                }
            }
        }

        val initial = buildNotification(repo.uiState.value)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, initial, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
            startForeground(NOTIFICATION_ID, initial)
        }
        startPollingLoop()
        return START_STICKY
    }

    override fun onDestroy() {
        runCatching { unregisterReceiver(screenReceiver) }
        pollJob?.cancel()
        serviceScope.cancel()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun startPollingLoop() {
        pollJob?.cancel()
        pollJob = serviceScope.launch {
            while (isActive) {
                val prefs = repo.prefsStore.current()
                if (!(prefs.pauseOnScreenOff && isScreenOff)) {
                    val state = repo.refresh(force = false)
                    notifyUpdate(state)
                }
                val intervalMs = (prefs.liveRadarPollSec.coerceIn(15, 300)) * 1000L
                delay(intervalMs)
            }
        }
    }

    private fun notifyUpdate(state: TrackerUiState) {
        val nm = getSystemService(NotificationManager::class.java)
        nm.notify(NOTIFICATION_ID, buildNotification(state))
    }

    private fun ensureChannel() {
        val nm = getSystemService(NotificationManager::class.java)
        val channel = NotificationChannel(
            CHANNEL_ID,
            "PumpLive Live Radar",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "Ongoing launch readiness score and window countdown"
            setShowBadge(false)
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        }
        nm.createNotificationChannel(channel)
    }

    private fun buildNotification(state: TrackerUiState): Notification {
        val summary = state.summary
        val prefs = state.prefs
        val score = summary?.readiness?.score
        val verdict = summary?.readiness?.verdict ?: "WAIT"
        val nextUp = summary?.windows?.nextUp

        val iconBmp = StatusBarIconFactory.createBitmap(score, verdict, prefs.statusBarIconMode)
        val smallIcon = IconCompat.createWithBitmap(iconBmp)

        val title = if (summary != null) {
            val winPart = if (nextUp != null) {
                if (nextUp.state == "active") "LIVE WINDOW" else "${nextUp.hourLabel} ${nextUp.grade} ${nextUp.score}"
            } else {
                "No Window"
            }
            "$verdict ${summary.readiness.score}  ·  $winPart"
        } else {
            "PumpLive Radar Connecting..."
        }

        val subtitle = if (summary != null) {
            when (prefs.subtitleMode) {
                NotificationSubtitleMode.WINDOW_AND_SOL -> {
                    val solPrice = Formatters.formatSolPrice(summary.macro.solPriceUsd)
                    val solChg = Formatters.formatSolChange(summary.macro.solChange24hPct)
                    val solPart = if (solPrice != null) "SOL $solPrice${solChg?.let { " ($it)" } ?: ""}" else "SOL --"
                    val syncPart = summary.feed.lastSyncAgoSec?.let { "Synced ${it}s ago" } ?: "Live"
                    "$solPart  ·  $syncPart"
                }
                NotificationSubtitleMode.WINDOW_AND_VOL -> {
                    val vol = Formatters.shortUsd(summary.macro.live1hVolUsd ?: 0.0)
                    val active = summary.macro.activeStreams ?: 0
                    val total = summary.macro.liveStreams ?: 0
                    "1H Vol $vol  ·  $active/$total Live"
                }
            }
        } else {
            state.errorMessage ?: "Fetching /api/v1/widget-summary"
        }

        val openIntent = PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val refreshIntent = PendingIntent.getService(
            this, 1,
            Intent(this, LiveRadarService::class.java).setAction(ACTION_REFRESH),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val stopIntent = PendingIntent.getService(
            this, 2,
            Intent(this, LiveRadarService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val builder = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(smallIcon)
            .setContentTitle(title)
            .setContentText(subtitle)
            .setContentIntent(openIntent)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .addAction(0, "Refresh", refreshIntent)
            .addAction(0, "Stop", stopIntent)

        // Native ticking countdown chronometer + progress when within 60m or active
        if (nextUp != null) {
            val nowMs = System.currentTimeMillis()
            val targetIso = if (nextUp.state == "active") nextUp.endsAt else nextUp.startsAt
            val targetMs = Formatters.parseIsoEpochMs(targetIso)
            if (targetMs != null && targetMs > nowMs && (targetMs - nowMs) <= 3600_000L) {
                builder.setUsesChronometer(true)
                builder.setChronometerCountDown(true)
                builder.setWhen(targetMs)
                val remMin = ((targetMs - nowMs) / 60_000L).toInt().coerceIn(0, 60)
                val elapsedMin = (60 - remMin).coerceIn(0, 60)
                builder.setProgress(60, elapsedMin, false)
            }
        }

        // Android 16 (API 36+) Live Updates promoted ongoing opt-in via safe reflection
        if (Build.VERSION.SDK_INT >= 36 && score != null) {
            runCatching {
                val critical = nextUp?.minutesUntilStart?.let { "$score · ${it}m" } ?: "$score"
                builder.javaClass.getMethod("setRequestPromotedOngoing", Boolean::class.javaPrimitiveType)
                    .invoke(builder, true)
                builder.javaClass.getMethod("setShortCriticalText", CharSequence::class.java)
                    .invoke(builder, critical)
            }
        }

        return builder.build()
    }

    companion object {
        const val CHANNEL_ID = "pumplive_live_radar"
        const val NOTIFICATION_ID = 1001
        const val ACTION_REFRESH = "com.pumplivetracker.android.ACTION_REFRESH_RADAR"
        const val ACTION_STOP = "com.pumplivetracker.android.ACTION_STOP_RADAR"

        fun start(context: Context) {
            val intent = Intent(context, LiveRadarService::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, LiveRadarService::class.java))
        }
    }
}
