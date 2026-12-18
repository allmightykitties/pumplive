package com.pumplivetracker.android.data.model

import kotlinx.serialization.Serializable
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

@Serializable
data class WidgetSummary(
    val schemaVersion: Int = 1,
    val generatedAt: String = "",
    val dashboardUrl: String = "https://pumplive.dorkstargames.com/",
    val feed: FeedInfo = FeedInfo(),
    val readiness: ReadinessInfo = ReadinessInfo(),
    val macro: MacroInfo = MacroInfo(),
    val windows: WindowsInfo = WindowsInfo(),
    val hourlyShape: HourlyShape? = null,
    val hotBreakouts: List<HotBreakoutItem> = emptyList(),
    val activeRivals: List<ActiveRivalItem> = emptyList()
) {
    fun resolvedDashboardUrl(fallbackUrl: String = "https://pumplive.dorkstargames.com/"): String {
        val raw = dashboardUrl.trim()
        return if (raw.isEmpty() || raw.contains("pumplive.fly.dev") || raw.contains("140-245-219-123.sslip.io")) fallbackUrl else raw
    }
}

@Serializable
data class FeedInfo(
    val status: String = "healthy",
    val lastSyncAgoSec: Int? = null
)

@Serializable
data class ReadinessInfo(
    val score: Int = 0,
    val verdict: String = "WAIT",
    val trend: String = "flat",
    val takeaway: String = "",
    val signals: ReadinessSignals = ReadinessSignals()
)

@Serializable
data class ReadinessSignals(
    val freshSurvival: SignalMetric = SignalMetric(),
    val liveVol: SignalMetric = SignalMetric(),
    val macroSol: SignalMetric = SignalMetric(),
    val crowding: SignalMetric = SignalMetric()
)

@Serializable
data class SignalMetric(
    val status: String = "warn",
    val valueText: String = "--",
    val score: Int = 0,
    val max: Int = 25
)

@Serializable
data class MacroInfo(
    val solPriceUsd: Double? = null,
    val solChange24hPct: Double? = null,
    val fearGreed: Int? = null,
    val liveStreams: Int? = null,
    val activeStreams: Int? = null,
    val live1hVolUsd: Double? = null
)

@Serializable
data class WindowsInfo(
    val tz: String = "Asia/Dubai",
    val dayMode: String = "all-days",
    val nextUp: NextWindowInfo? = null,
    val peakToday: PeakWindowInfo? = null
)

@Serializable
data class NextWindowInfo(
    val hourLabel: String = "--",
    val grade: String = "D",
    val score: Int = 0,
    val state: String = "upcoming",
    val startsAt: String = "",
    val endsAt: String = "",
    val minutesUntilStart: Int? = null,
    val minutesRemaining: Int? = null,
    val leadInDeltaPct: Int? = null,
    val launchesLast60m: Int? = null
)

@Serializable
data class PeakWindowInfo(
    val hourLabel: String = "--",
    val grade: String = "D",
    val score: Int = 0,
    val startsAt: String = "",
    val minutesUntilStart: Int? = null
)

@Serializable
data class HourlyShape(
    val currentHourLocal: Int = 0,
    val peakHourLocal: Int? = null,
    val nextHourLocal: Int? = null,
    val scores: List<Int?> = emptyList(),
    val grades: List<String> = emptyList()
)

@Serializable
data class HotBreakoutItem(
    val mint: String,
    val ticker: String,
    val name: String = "",
    val ageMin: Int = 0,
    val mcapUsd: Double = 0.0,
    val volUsd: Double = 0.0,
    val estFeesUsd: Double = 0.0,
    val graduated: Boolean = false,
    val isLive: Boolean = false
)

@Serializable
data class ActiveRivalItem(
    val mint: String,
    val ticker: String,
    val name: String = "",
    val viewers: Int = 0,
    val volUsd: Double = 0.0,
    val ageMin: Int = 0,
    val category: String = "Meme"
)

enum class AppThemeMode(val raw: String, val label: String) {
    OBSIDIAN_DARK("dark", "Obsidian Dark"),
    SYSTEM("system", "System"),
    LIGHT("light", "Light");

    companion object {
        fun fromRaw(raw: String?) = entries.firstOrNull { it.raw == raw } ?: OBSIDIAN_DARK
    }
}

enum class DayModeOption(val raw: String, val label: String) {
    ALL_DAYS("all-days", "All-Days"),
    DAY_AWARE("day-aware", "Day-Aware");

    companion object {
        fun fromRaw(raw: String?) = entries.firstOrNull { it.raw == raw } ?: ALL_DAYS
    }
}

enum class StrategyOption(val raw: String, val label: String) {
    BALANCED("balanced", "Balanced"),
    VOLUME("volume", "Volume"),
    GRADUATION("graduation", "Graduation"),
    LOW_DILUTION("low-dilution", "Low Dilution");

    companion object {
        fun fromRaw(raw: String?) = entries.firstOrNull { it.raw == raw } ?: BALANCED
    }
}

enum class StatusBarIconMode(val raw: String, val label: String) {
    SCORE_NUMBER("score", "Score Number"),
    VERDICT_BADGE("verdict", "Verdict Badge"),
    PULSE_ICON("pulse", "Pulse Icon");

    companion object {
        fun fromRaw(raw: String?) = entries.firstOrNull { it.raw == raw } ?: SCORE_NUMBER
    }
}

enum class NotificationSubtitleMode(val raw: String, val label: String) {
    WINDOW_AND_SOL("sol", "Window + SOL Price"),
    WINDOW_AND_VOL("vol", "Window + 1H Vol");

    companion object {
        fun fromRaw(raw: String?) = entries.firstOrNull { it.raw == raw } ?: WINDOW_AND_SOL
    }
}

enum class TimezonePreset(val raw: String, val label: String) {
    SYSTEM_LOCAL("SYSTEM_LOCAL", "System Local"),
    DUBAI("Asia/Dubai", "Dubai (UTC+4)"),
    UTC("UTC", "UTC"),
    NEW_YORK("America/New_York", "New York"),
    LONDON("Europe/London", "London"),
    SINGAPORE("Asia/Singapore", "Singapore");

    fun resolveIana(): String = if (this == SYSTEM_LOCAL) ZoneId.systemDefault().id else raw

    companion object {
        fun fromRaw(raw: String?) = entries.firstOrNull { it.raw == raw } ?: SYSTEM_LOCAL
    }
}

enum class ConnectionState {
    IDLE,
    LOADING,
    CONNECTED,
    RATE_LIMITED,
    OFFLINE
}

object Formatters {
    fun sanitizeTicker(raw: String): String {
        val core = raw.trim().trimStart('$').trim()
        return if (core.isEmpty()) "\$TOKEN" else "\$$core"
    }

    fun shortUsd(value: Double): String {
        return when {
            value >= 1_000_000.0 -> String.format(Locale.US, "$%.2fM", value / 1_000_000.0)
            value >= 1_000.0 -> String.format(Locale.US, "$%.1fK", value / 1_000.0)
            else -> "$${value.roundToInt()}"
        }
    }

    fun formatSolPrice(price: Double?): String? {
        if (price == null || price <= 0.0) return null
        return String.format(Locale.US, "$%.2f", price)
    }

    fun formatSolChange(changePct: Double?): String? {
        if (changePct == null) return null
        val sign = if (changePct >= 0.0) "+" else ""
        return String.format(Locale.US, "%s%.1f%%", sign, changePct)
    }

    fun parseIsoEpochMs(iso: String): Long? {
        if (iso.isBlank()) return null
        return runCatching { Instant.parse(iso).toEpochMilli() }.getOrNull()
    }

    fun formatWindowHour(iso: String, fallback: String, tzId: String, use24Hour: Boolean): String {
        val epoch = parseIsoEpochMs(iso) ?: return fallback
        val zone = runCatching { ZoneId.of(tzId) }.getOrElse { ZoneId.of("Asia/Dubai") }
        val pattern = if (use24Hour) "HH:00" else "h:00 a"
        return DateTimeFormatter.ofPattern(pattern, Locale.US)
            .withZone(zone)
            .format(Instant.ofEpochMilli(epoch))
    }

    fun formatHourIndex(hour24: Int, use24Hour: Boolean): String {
        val h = ((hour24 % 24) + 24) % 24
        if (use24Hour) return String.format(Locale.US, "%02d:00", h)
        val suffix = if (h >= 12) "PM" else "AM"
        val h12 = if (h % 12 == 0) 12 else h % 12
        return "$h12:00 $suffix"
    }

    fun formatCountdown(secondsRemaining: Int): String {
        val clamped = max(0, secondsRemaining)
        if (clamped < 3600) {
            val m = clamped / 60
            val s = clamped % 60
            return String.format(Locale.US, "%d:%02d", m, s)
        }
        val h = clamped / 3600
        val m = (clamped % 3600) / 60
        return "${h}h ${m}m"
    }

    fun scaleWaveBarFraction(score: Int?, allScores: List<Int?>): Float {
        if (score == null) return 0.08f
        val valid = allScores.filterNotNull()
        val minScore = valid.minOrNull() ?: 40
        val maxScore = valid.maxOrNull() ?: 80
        val floor = min(40, minScore - 5).toFloat()
        val ceil = max(80, maxScore).toFloat()
        val span = max(1f, ceil - floor)
        val t = ((score.toFloat() - floor) / span).coerceIn(0f, 1f)
        return 0.18f + t * 0.82f
    }
}
