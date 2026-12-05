package com.pumplivetracker.android.worker

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.core.graphics.drawable.IconCompat
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.pumplivetracker.android.MainActivity
import com.pumplivetracker.android.data.model.StatusBarIconMode
import com.pumplivetracker.android.data.repo.AlertEvaluator
import com.pumplivetracker.android.data.repo.TrackerRepository
import com.pumplivetracker.android.service.LiveRadarService
import com.pumplivetracker.android.service.StatusBarIconFactory
import java.util.concurrent.TimeUnit

class WidgetSyncWorker(
    appContext: Context,
    params: WorkerParameters
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        val repo = TrackerRepository.get(applicationContext)
        val state = repo.refresh(force = false)
        val summary = state.summary ?: return Result.success()
        val prefs = state.prefs

        // Auto-start Live Radar when <60m before an upcoming window if opted in
        val minsUntil = summary.windows.nextUp?.minutesUntilStart
        if (prefs.autoStartBeforeWindow && !prefs.liveRadarEnabled && minsUntil != null && minsUntil <= 60) {
            repo.prefsStore.setLiveRadarEnabled(true)
            LiveRadarService.start(applicationContext)
        }

        val (alerts, updates) = AlertEvaluator.evaluate(summary, prefs)
        if (updates.scoreAlertMs != null) {
            repo.prefsStore.markScoreAlertSent(updates.scoreAlertMs)
        }
        if (updates.windowStart != null) {
            repo.prefsStore.markWindowAlertSent(updates.windowStart)
        }

        if (alerts.isNotEmpty()) {
            val nm = applicationContext.getSystemService(NotificationManager::class.java)
            val channel = NotificationChannel(
                ALERT_CHANNEL_ID,
                "PumpLive Launch Alerts",
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = "Score threshold and A/A+ pre-window alerts"
            }
            nm.createNotificationChannel(channel)

            val openIntent = PendingIntent.getActivity(
                applicationContext, 0,
                Intent(applicationContext, MainActivity::class.java),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            val icon = IconCompat.createWithBitmap(
                StatusBarIconFactory.createBitmap(summary.readiness.score, summary.readiness.verdict, StatusBarIconMode.SCORE_NUMBER)
            )

            for (alert in alerts) {
                val n = NotificationCompat.Builder(applicationContext, ALERT_CHANNEL_ID)
                    .setSmallIcon(icon)
                    .setContentTitle(alert.title)
                    .setContentText(alert.body)
                    .setContentIntent(openIntent)
                    .setAutoCancel(true)
                    .setSilent(!prefs.alertSoundEnabled)
                    .build()
                nm.notify(alert.id, n)
            }
        }

        return Result.success()
    }

    companion object {
        private const val WORK_NAME = "pumplive_widget_sync"
        private const val ALERT_CHANNEL_ID = "pumplive_launch_alerts"

        fun schedule(context: Context, intervalMinutes: Int = 15) {
            val req = PeriodicWorkRequestBuilder<WidgetSyncWorker>(
                intervalMinutes.toLong().coerceAtLeast(15L),
                TimeUnit.MINUTES
            )
                .setConstraints(
                    Constraints.Builder()
                        .setRequiredNetworkType(NetworkType.CONNECTED)
                        .build()
                )
                .build()

            WorkManager.getInstance(context).enqueueUniquePeriodicWork(
                WORK_NAME,
                ExistingPeriodicWorkPolicy.UPDATE,
                req
            )
        }
    }
}
