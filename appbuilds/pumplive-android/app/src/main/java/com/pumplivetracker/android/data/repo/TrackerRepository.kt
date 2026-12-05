package com.pumplivetracker.android.data.repo

import android.content.Context
import com.pumplivetracker.android.data.model.ConnectionState
import com.pumplivetracker.android.data.model.Formatters
import com.pumplivetracker.android.data.model.WidgetSummary
import com.pumplivetracker.android.data.network.ApiFetchResult
import com.pumplivetracker.android.data.network.PumpLiveApiClient
import com.pumplivetracker.android.data.store.AppPreferences
import com.pumplivetracker.android.data.store.PreferencesStore
import com.pumplivetracker.android.widget.updateAllPumpLiveWidgets
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

data class AlertEvent(
    val id: Int,
    val title: String,
    val body: String
)

object AlertEvaluator {
    private const val SCORE_COOLDOWN_MS = 60L * 60L * 1000L

    fun evaluate(
        summary: WidgetSummary,
        prefs: AppPreferences,
        nowMs: Long = System.currentTimeMillis()
    ): Pair<List<AlertEvent>, AlertUpdates> {
        val alerts = mutableListOf<AlertEvent>()
        var newScoreAlertMs: Long? = null
        var newWindowStart: String? = null

        if (prefs.scoreAlertEnabled && summary.readiness.score >= prefs.scoreAlertThreshold) {
            val elapsed = nowMs - prefs.lastScoreAlertEpochMs
            if (prefs.lastScoreAlertEpochMs == 0L || elapsed >= SCORE_COOLDOWN_MS) {
                newScoreAlertMs = nowMs
                alerts += AlertEvent(
                    id = 2001,
                    title = "PumpLive Readiness ${summary.readiness.score}/100 (${summary.readiness.verdict})",
                    body = summary.readiness.takeaway
                )
            }
        }

        val nextUp = summary.windows.nextUp
        if (prefs.preWindowAlertEnabled &&
            nextUp != null &&
            nextUp.state == "upcoming" &&
            (nextUp.grade == "A" || nextUp.grade == "A+") &&
            nextUp.startsAt.isNotBlank() &&
            nextUp.startsAt != prefs.lastAlertedWindowStart
        ) {
            val startMs = Formatters.parseIsoEpochMs(nextUp.startsAt)
            val minsUntil = if (startMs != null) {
                ((startMs - nowMs + 59_999L) / 60_000L).toInt().coerceAtLeast(0)
            } else {
                nextUp.minutesUntilStart
            }
            if (minsUntil != null && minsUntil <= 15) {
                newWindowStart = nextUp.startsAt
                alerts += AlertEvent(
                    id = 2002,
                    title = "${nextUp.grade} Launch Window in ${minsUntil}m (${nextUp.hourLabel})",
                    body = "Score ${nextUp.score}/100 · Readiness ${summary.readiness.score}/100"
                )
            }
        }

        return alerts to AlertUpdates(newScoreAlertMs, newWindowStart)
    }

    data class AlertUpdates(
        val scoreAlertMs: Long?,
        val windowStart: String?
    )
}

data class TrackerUiState(
    val summary: WidgetSummary? = null,
    val connectionState: ConnectionState = ConnectionState.IDLE,
    val lastSyncEpochMs: Long = 0L,
    val errorMessage: String? = null,
    val prefs: AppPreferences = AppPreferences()
)

class TrackerRepository(private val context: Context) {
    val prefsStore = PreferencesStore(context)
    private val apiClient = PumpLiveApiClient()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val fetchMutex = Mutex()

    private val _uiState = MutableStateFlow(TrackerUiState())
    val uiState: StateFlow<TrackerUiState> = _uiState.asStateFlow()

    init {
        scope.launch {
            prefsStore.preferencesFlow.collect { prefs ->
                val cachedSummary = prefs.cachedJson?.let { raw ->
                    runCatching { apiClient.decodeSummary(raw) }.getOrNull()
                }
                _uiState.update { cur ->
                    cur.copy(
                        summary = cur.summary ?: cachedSummary,
                        lastSyncEpochMs = if (cur.lastSyncEpochMs == 0L) prefs.lastSyncEpochMs else cur.lastSyncEpochMs,
                        prefs = prefs
                    )
                }
            }
        }
    }

    suspend fun refresh(force: Boolean = false): TrackerUiState = fetchMutex.withLock {
        val prefs = prefsStore.current()
        if (_uiState.value.summary == null) {
            _uiState.update { it.copy(connectionState = ConnectionState.LOADING, errorMessage = null) }
        }

        val result = apiClient.fetchWidgetSummary(
            tz = prefs.timezonePreset.resolveIana(),
            dayMode = prefs.dayMode,
            strategy = prefs.strategy,
            etag = if (force) null else prefs.cachedEtag
        )

        val nowMs = System.currentTimeMillis()
        when (result) {
            is ApiFetchResult.Success -> {
                prefsStore.saveCachedResponse(result.rawJson, result.etag, nowMs)
                _uiState.update {
                    it.copy(
                        summary = result.summary,
                        connectionState = ConnectionState.CONNECTED,
                        lastSyncEpochMs = nowMs,
                        errorMessage = null
                    )
                }
                updateAllPumpLiveWidgets(context)
            }
            is ApiFetchResult.NotModified -> {
                prefsStore.updateLastSyncTime(nowMs)
                _uiState.update {
                    it.copy(
                        connectionState = ConnectionState.CONNECTED,
                        lastSyncEpochMs = nowMs,
                        errorMessage = null
                    )
                }
            }
            is ApiFetchResult.RateLimited -> {
                _uiState.update {
                    it.copy(
                        connectionState = ConnectionState.RATE_LIMITED,
                        errorMessage = "Rate limited${result.retryAfterSec?.let { s -> " (${s}s)" } ?: ""}"
                    )
                }
            }
            is ApiFetchResult.Offline -> {
                _uiState.update {
                    it.copy(
                        connectionState = ConnectionState.OFFLINE,
                        errorMessage = result.reason
                    )
                }
            }
        }
        return _uiState.value
    }

    companion object {
        @Volatile
        private var INSTANCE: TrackerRepository? = null

        fun get(context: Context): TrackerRepository {
            return INSTANCE ?: synchronized(this) {
                INSTANCE ?: TrackerRepository(context.applicationContext).also { INSTANCE = it }
            }
        }
    }
}
