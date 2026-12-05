package com.pumplivetracker.android.data.store

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.pumplivetracker.android.data.model.AppThemeMode
import com.pumplivetracker.android.data.model.DayModeOption
import com.pumplivetracker.android.data.model.NotificationSubtitleMode
import com.pumplivetracker.android.data.model.StatusBarIconMode
import com.pumplivetracker.android.data.model.StrategyOption
import com.pumplivetracker.android.data.model.TimezonePreset
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map

private val Context.pumpDataStore: DataStore<Preferences> by preferencesDataStore(name = "pumplive_prefs")

data class AppPreferences(
    val themeMode: AppThemeMode = AppThemeMode.OBSIDIAN_DARK,
    val timezonePreset: TimezonePreset = TimezonePreset.SYSTEM_LOCAL,
    val use24Hour: Boolean = false,
    val dayMode: DayModeOption = DayModeOption.ALL_DAYS,
    val strategy: StrategyOption = StrategyOption.BALANCED,
    val liveRadarEnabled: Boolean = false,
    val statusBarIconMode: StatusBarIconMode = StatusBarIconMode.SCORE_NUMBER,
    val subtitleMode: NotificationSubtitleMode = NotificationSubtitleMode.WINDOW_AND_SOL,
    val liveRadarPollSec: Int = 30,
    val pauseOnScreenOff: Boolean = true,
    val autoStartBeforeWindow: Boolean = false,
    val widgetRefreshMin: Int = 15,
    val scoreAlertEnabled: Boolean = false,
    val scoreAlertThreshold: Int = 65,
    val preWindowAlertEnabled: Boolean = true,
    val alertSoundEnabled: Boolean = true,
    val cachedJson: String? = null,
    val cachedEtag: String? = null,
    val lastSyncEpochMs: Long = 0L,
    val lastScoreAlertEpochMs: Long = 0L,
    val lastAlertedWindowStart: String? = null
)

class PreferencesStore(private val context: Context) {
    private object Keys {
        val THEME = stringPreferencesKey("theme_mode")
        val TIMEZONE = stringPreferencesKey("timezone_preset")
        val USE_24H = booleanPreferencesKey("use_24h")
        val DAY_MODE = stringPreferencesKey("day_mode")
        val STRATEGY = stringPreferencesKey("strategy")
        val LIVE_RADAR = booleanPreferencesKey("live_radar_enabled")
        val ICON_MODE = stringPreferencesKey("status_bar_icon_mode")
        val SUBTITLE_MODE = stringPreferencesKey("subtitle_mode")
        val LIVE_POLL_SEC = intPreferencesKey("live_poll_sec")
        val PAUSE_SCREEN_OFF = booleanPreferencesKey("pause_screen_off")
        val AUTO_START_WINDOW = booleanPreferencesKey("auto_start_window")
        val WIDGET_REFRESH_MIN = intPreferencesKey("widget_refresh_min")
        val SCORE_ALERT = booleanPreferencesKey("score_alert_enabled")
        val SCORE_THRESHOLD = intPreferencesKey("score_alert_threshold")
        val PRE_WINDOW_ALERT = booleanPreferencesKey("pre_window_alert_enabled")
        val ALERT_SOUND = booleanPreferencesKey("alert_sound_enabled")
        val CACHED_JSON = stringPreferencesKey("cached_json")
        val CACHED_ETAG = stringPreferencesKey("cached_etag")
        val LAST_SYNC_MS = longPreferencesKey("last_sync_epoch_ms")
        val LAST_SCORE_ALERT_MS = longPreferencesKey("last_score_alert_ms")
        val LAST_WINDOW_START = stringPreferencesKey("last_window_start")
    }

    val preferencesFlow: Flow<AppPreferences> = context.pumpDataStore.data.map { p ->
        AppPreferences(
            themeMode = AppThemeMode.fromRaw(p[Keys.THEME]),
            timezonePreset = TimezonePreset.fromRaw(p[Keys.TIMEZONE]),
            use24Hour = p[Keys.USE_24H] ?: false,
            dayMode = DayModeOption.fromRaw(p[Keys.DAY_MODE]),
            strategy = StrategyOption.fromRaw(p[Keys.STRATEGY]),
            liveRadarEnabled = p[Keys.LIVE_RADAR] ?: false,
            statusBarIconMode = StatusBarIconMode.fromRaw(p[Keys.ICON_MODE]),
            subtitleMode = NotificationSubtitleMode.fromRaw(p[Keys.SUBTITLE_MODE]),
            liveRadarPollSec = p[Keys.LIVE_POLL_SEC] ?: 30,
            pauseOnScreenOff = p[Keys.PAUSE_SCREEN_OFF] ?: true,
            autoStartBeforeWindow = p[Keys.AUTO_START_WINDOW] ?: false,
            widgetRefreshMin = p[Keys.WIDGET_REFRESH_MIN] ?: 15,
            scoreAlertEnabled = p[Keys.SCORE_ALERT] ?: false,
            scoreAlertThreshold = p[Keys.SCORE_THRESHOLD] ?: 65,
            preWindowAlertEnabled = p[Keys.PRE_WINDOW_ALERT] ?: true,
            alertSoundEnabled = p[Keys.ALERT_SOUND] ?: true,
            cachedJson = p[Keys.CACHED_JSON],
            cachedEtag = p[Keys.CACHED_ETAG],
            lastSyncEpochMs = p[Keys.LAST_SYNC_MS] ?: 0L,
            lastScoreAlertEpochMs = p[Keys.LAST_SCORE_ALERT_MS] ?: 0L,
            lastAlertedWindowStart = p[Keys.LAST_WINDOW_START]
        )
    }

    suspend fun current(): AppPreferences = preferencesFlow.first()

    suspend fun saveCachedResponse(rawJson: String, etag: String?, syncEpochMs: Long) {
        context.pumpDataStore.edit {
            it[Keys.CACHED_JSON] = rawJson
            if (etag != null) it[Keys.CACHED_ETAG] = etag else it.remove(Keys.CACHED_ETAG)
            it[Keys.LAST_SYNC_MS] = syncEpochMs
        }
    }

    suspend fun updateLastSyncTime(syncEpochMs: Long) {
        context.pumpDataStore.edit { it[Keys.LAST_SYNC_MS] = syncEpochMs }
    }

    suspend fun setThemeMode(mode: AppThemeMode) {
        context.pumpDataStore.edit { it[Keys.THEME] = mode.raw }
    }

    suspend fun setTimezonePreset(preset: TimezonePreset) {
        context.pumpDataStore.edit {
            it[Keys.TIMEZONE] = preset.raw
            it.remove(Keys.CACHED_ETAG)
        }
    }

    suspend fun setUse24Hour(use24h: Boolean) {
        context.pumpDataStore.edit { it[Keys.USE_24H] = use24h }
    }

    suspend fun setDayMode(mode: DayModeOption) {
        context.pumpDataStore.edit {
            it[Keys.DAY_MODE] = mode.raw
            it.remove(Keys.CACHED_ETAG)
        }
    }

    suspend fun setStrategy(strategy: StrategyOption) {
        context.pumpDataStore.edit {
            it[Keys.STRATEGY] = strategy.raw
            it.remove(Keys.CACHED_ETAG)
        }
    }

    suspend fun setLiveRadarEnabled(enabled: Boolean) {
        context.pumpDataStore.edit { it[Keys.LIVE_RADAR] = enabled }
    }

    suspend fun setStatusBarIconMode(mode: StatusBarIconMode) {
        context.pumpDataStore.edit { it[Keys.ICON_MODE] = mode.raw }
    }

    suspend fun setSubtitleMode(mode: NotificationSubtitleMode) {
        context.pumpDataStore.edit { it[Keys.SUBTITLE_MODE] = mode.raw }
    }

    suspend fun setLiveRadarPollSec(sec: Int) {
        context.pumpDataStore.edit { it[Keys.LIVE_POLL_SEC] = sec }
    }

    suspend fun setPauseOnScreenOff(pause: Boolean) {
        context.pumpDataStore.edit { it[Keys.PAUSE_SCREEN_OFF] = pause }
    }

    suspend fun setAutoStartBeforeWindow(autoStart: Boolean) {
        context.pumpDataStore.edit { it[Keys.AUTO_START_WINDOW] = autoStart }
    }

    suspend fun setWidgetRefreshMin(min: Int) {
        context.pumpDataStore.edit { it[Keys.WIDGET_REFRESH_MIN] = min }
    }

    suspend fun setScoreAlertEnabled(enabled: Boolean) {
        context.pumpDataStore.edit { it[Keys.SCORE_ALERT] = enabled }
    }

    suspend fun setScoreAlertThreshold(threshold: Int) {
        context.pumpDataStore.edit { it[Keys.SCORE_THRESHOLD] = threshold }
    }

    suspend fun setPreWindowAlertEnabled(enabled: Boolean) {
        context.pumpDataStore.edit { it[Keys.PRE_WINDOW_ALERT] = enabled }
    }

    suspend fun setAlertSoundEnabled(enabled: Boolean) {
        context.pumpDataStore.edit { it[Keys.ALERT_SOUND] = enabled }
    }

    suspend fun markScoreAlertSent(epochMs: Long) {
        context.pumpDataStore.edit { it[Keys.LAST_SCORE_ALERT_MS] = epochMs }
    }

    suspend fun markWindowAlertSent(startsAt: String) {
        context.pumpDataStore.edit { it[Keys.LAST_WINDOW_START] = startsAt }
    }
}
