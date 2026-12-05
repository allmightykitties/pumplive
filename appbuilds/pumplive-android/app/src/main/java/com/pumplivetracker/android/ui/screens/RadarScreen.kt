package com.pumplivetracker.android.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.TrendingDown
import androidx.compose.material.icons.automirrored.filled.TrendingFlat
import androidx.compose.material.icons.automirrored.filled.TrendingUp
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.GraphicEq
import androidx.compose.material.icons.filled.PanTool
import androidx.compose.material.icons.filled.RadioButtonChecked
import androidx.compose.material.icons.filled.SwapHoriz
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.pumplivetracker.android.data.model.ConnectionState
import com.pumplivetracker.android.data.model.DayModeOption
import com.pumplivetracker.android.data.model.Formatters
import com.pumplivetracker.android.data.model.HourlyShape
import com.pumplivetracker.android.data.model.NextWindowInfo
import com.pumplivetracker.android.data.model.PeakWindowInfo
import com.pumplivetracker.android.data.model.ReadinessInfo
import com.pumplivetracker.android.data.model.SignalMetric
import com.pumplivetracker.android.data.repo.TrackerUiState
import com.pumplivetracker.android.ui.theme.LocalPumpPalette
import kotlin.math.max
import kotlin.math.min

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RadarScreen(
    state: TrackerUiState,
    nowEpochMs: Long,
    isRefreshing: Boolean,
    onRefresh: () -> Unit,
    onToggleLiveRadar: () -> Unit,
    onToggleDayMode: () -> Unit
) {
    val pal = LocalPumpPalette.current
    val summary = state.summary
    val prefs = state.prefs

    PullToRefreshBox(
        isRefreshing = isRefreshing,
        onRefresh = onRefresh,
        modifier = Modifier.fillMaxSize().background(pal.canvas)
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 14.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            // Header
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Box(
                    modifier = Modifier
                        .size(28.dp)
                        .clip(RoundedCornerShape(8.dp))
                        .background(Brush.linearGradient(listOf(pal.emerald, pal.cyan))),
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        imageVector = Icons.Default.GraphicEq,
                        contentDescription = null,
                        tint = Color.White,
                        modifier = Modifier.size(16.dp)
                    )
                }
                Spacer(Modifier.width(8.dp))
                Text(
                    text = "PumpLive",
                    color = pal.textPrimary,
                    fontSize = 18.sp,
                    fontWeight = FontWeight.ExtraBold
                )
                Spacer(Modifier.width(8.dp))
                SyncPill(state = state, nowEpochMs = nowEpochMs)
                Spacer(Modifier.weight(1f))

                // Live Radar quick toggle
                Surface(
                    shape = RoundedCornerShape(99.dp),
                    color = if (prefs.liveRadarEnabled) pal.emerald.copy(alpha = 0.16f) else pal.card,
                    border = BorderStroke(1.dp, if (prefs.liveRadarEnabled) pal.emerald else pal.border),
                    modifier = Modifier.clickable { onToggleLiveRadar() }
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 9.dp, vertical = 5.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Default.RadioButtonChecked,
                            contentDescription = null,
                            tint = if (prefs.liveRadarEnabled) pal.emerald else pal.textSecondary,
                            modifier = Modifier.size(12.dp)
                        )
                        Text(
                            text = "Live",
                            color = if (prefs.liveRadarEnabled) pal.emerald else pal.textSecondary,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold
                        )
                    }
                }
            }

            if (summary == null) {
                Card(
                    colors = CardDefaults.cardColors(containerColor = pal.card),
                    border = BorderStroke(1.dp, pal.border),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Row(
                        modifier = Modifier.padding(20.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp, color = pal.cyan)
                        Text(
                            text = state.errorMessage ?: "Connecting to PumpLiveTracker...",
                            color = pal.textSecondary,
                            fontSize = 13.sp
                        )
                    }
                }
            } else {
                ReadinessHeroCard(readiness = summary.readiness)

                DualWindowsRow(
                    nextUp = summary.windows.nextUp,
                    peakToday = summary.windows.peakToday,
                    readinessScore = summary.readiness.score,
                    tzId = prefs.timezonePreset.resolveIana(),
                    use24Hour = prefs.use24Hour,
                    dayMode = prefs.dayMode,
                    nowEpochMs = nowEpochMs,
                    onToggleDayMode = onToggleDayMode
                )

                val shape = summary.hourlyShape
                if (shape != null && shape.scores.size == 24 && shape.grades.size == 24) {
                    InteractiveHourlyShapeCard(
                        shape = shape,
                        use24Hour = prefs.use24Hour
                    )
                }

                // Macro Footer Strip
                val solPrice = Formatters.formatSolPrice(summary.macro.solPriceUsd)
                val solChg = Formatters.formatSolChange(summary.macro.solChange24hPct)
                val solColor = when {
                    summary.macro.solChange24hPct == null -> pal.textSecondary
                    summary.macro.solChange24hPct >= 0 -> pal.emerald
                    else -> pal.crimson
                }
                val fg = summary.macro.fearGreed?.let { "F&G $it" } ?: "F&G --"
                val streams = "${summary.macro.activeStreams ?: 0}/${summary.macro.liveStreams ?: 0} Live"
                val vol1h = summary.macro.live1hVolUsd?.let { "1H ${Formatters.shortUsd(it)}" } ?: "1H --"

                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp),
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Text(
                        text = if (solPrice != null) "SOL $solPrice${solChg?.let { " ($it)" } ?: ""}" else "SOL --",
                        color = solColor,
                        fontSize = 11.5.sp,
                        fontWeight = FontWeight.SemiBold,
                        style = TextStyle(fontFeatureSettings = "tnum")
                    )
                    Text(
                        text = "$fg  ·  $streams  ·  $vol1h",
                        color = pal.textSecondary,
                        fontSize = 11.5.sp,
                        style = TextStyle(fontFeatureSettings = "tnum")
                    )
                }
            }
        }
    }
}

@Composable
private fun SyncPill(state: TrackerUiState, nowEpochMs: Long) {
    val pal = LocalPumpPalette.current
    val (label, color) = when {
        state.connectionState == ConnectionState.OFFLINE -> "Offline" to pal.crimson
        state.connectionState == ConnectionState.RATE_LIMITED -> "Rate Limited" to pal.amber
        state.summary?.feed?.status == "stalled" -> "Delayed" to pal.amber
        state.summary?.feed?.lastSyncAgoSec != null -> "${state.summary.feed.lastSyncAgoSec}s ago" to pal.emerald
        state.lastSyncEpochMs > 0L -> "${max(0L, (nowEpochMs - state.lastSyncEpochMs) / 1000L)}s ago" to pal.emerald
        else -> "Syncing" to pal.textSecondary
    }

    Surface(
        shape = RoundedCornerShape(99.dp),
        color = color.copy(alpha = 0.14f)
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp)
        ) {
            Box(modifier = Modifier.size(6.dp).clip(CircleShape).background(color))
            Text(
                text = label,
                color = color,
                fontSize = 11.sp,
                fontWeight = FontWeight.Bold,
                style = TextStyle(fontFeatureSettings = "tnum")
            )
        }
    }
}

@Composable
private fun ReadinessHeroCard(readiness: ReadinessInfo) {
    val pal = LocalPumpPalette.current
    val verdictColor = pal.verdictColor(readiness.verdict)
    val progress = (readiness.score / 100f).coerceIn(0f, 1f)

    Card(
        colors = CardDefaults.cardColors(containerColor = pal.card),
        border = BorderStroke(1.dp, pal.border),
        shape = RoundedCornerShape(14.dp),
        modifier = Modifier.fillMaxWidth()
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .background(
                    Brush.radialGradient(
                        colors = listOf(verdictColor.copy(alpha = 0.09f), Color.Transparent),
                        center = Offset(0f, 0f),
                        radius = 450f
                    )
                )
        ) {
            Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                    Box(modifier = Modifier.size(66.dp), contentAlignment = Alignment.Center) {
                        val trackColor = pal.border
                        Canvas(modifier = Modifier.fillMaxSize()) {
                            drawArc(
                                color = trackColor,
                                startAngle = -90f,
                                sweepAngle = 360f,
                                useCenter = false,
                                style = Stroke(width = 6.dp.toPx(), cap = StrokeCap.Round)
                            )
                            drawArc(
                                brush = Brush.linearGradient(listOf(verdictColor.copy(alpha = 0.75f), verdictColor)),
                                startAngle = -90f,
                                sweepAngle = 360f * progress,
                                useCenter = false,
                                style = Stroke(width = 6.dp.toPx(), cap = StrokeCap.Round)
                            )
                        }
                        Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            Text(
                                text = "${readiness.score}",
                                color = pal.textPrimary,
                                fontSize = 20.sp,
                                fontWeight = FontWeight.ExtraBold,
                                style = TextStyle(fontFeatureSettings = "tnum")
                            )
                            Text(
                                text = "/100",
                                color = pal.textSecondary,
                                fontSize = 9.sp,
                                fontWeight = FontWeight.SemiBold
                            )
                        }
                    }

                    Column(verticalArrangement = Arrangement.spacedBy(5.dp), modifier = Modifier.weight(1f)) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            val verdictIcon = when (readiness.verdict.uppercase()) {
                                "SAFE" -> Icons.Default.CheckCircle
                                "CAUTION" -> Icons.Default.Warning
                                else -> Icons.Default.PanTool
                            }
                            Surface(
                                shape = RoundedCornerShape(99.dp),
                                color = verdictColor.copy(alpha = 0.16f)
                            ) {
                                Row(
                                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                                ) {
                                    Icon(verdictIcon, contentDescription = null, tint = verdictColor, modifier = Modifier.size(11.dp))
                                    Text(
                                        text = readiness.verdict.uppercase(),
                                        color = verdictColor,
                                        fontSize = 11.sp,
                                        fontWeight = FontWeight.ExtraBold
                                    )
                                }
                            }

                            val (trendIcon, trendLabel, trendCol) = when (readiness.trend.lowercase()) {
                                "warming", "up" -> Triple(Icons.AutoMirrored.Filled.TrendingUp, "Warming", pal.emerald)
                                "cooling", "down" -> Triple(Icons.AutoMirrored.Filled.TrendingDown, "Cooling", pal.crimson)
                                else -> Triple(Icons.AutoMirrored.Filled.TrendingFlat, "Flat", pal.cyan)
                            }
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                                Icon(trendIcon, contentDescription = null, tint = trendCol, modifier = Modifier.size(13.dp))
                                Text(trendLabel, color = trendCol, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                            }
                        }

                        Text(
                            text = readiness.takeaway,
                            color = pal.textPrimary,
                            fontSize = 12.5.sp,
                            lineHeight = 16.sp,
                            maxLines = 3,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                }

                // 2x2 Signal Grid
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    SignalTile("Fresh Survival", readiness.signals.freshSurvival, Modifier.weight(1f))
                    SignalTile("Live 1H Vol", readiness.signals.liveVol, Modifier.weight(1f))
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    SignalTile("Macro & SOL", readiness.signals.macroSol, Modifier.weight(1f))
                    SignalTile("Crowding", readiness.signals.crowding, Modifier.weight(1f))
                }
            }
        }
    }
}

@Composable
private fun SignalTile(title: String, metric: SignalMetric, modifier: Modifier) {
    val pal = LocalPumpPalette.current
    val dotColor = pal.signalColor(metric.status)
    val frac = if (metric.max > 0) (metric.score.toFloat() / metric.max.toFloat()).coerceIn(0f, 1f) else 0f

    Surface(
        color = pal.subtleCard,
        shape = RoundedCornerShape(9.dp),
        border = BorderStroke(1.dp, pal.border),
        modifier = modifier
    ) {
        Column(modifier = Modifier.padding(9.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(modifier = Modifier.size(6.dp).clip(CircleShape).background(dotColor))
                Spacer(Modifier.width(5.dp))
                Text(title, color = pal.textSecondary, fontSize = 10.5.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f), maxLines = 1)
                Text(
                    text = "${metric.score}/${metric.max}",
                    color = dotColor,
                    fontSize = 10.5.sp,
                    fontWeight = FontWeight.Bold,
                    style = TextStyle(fontFeatureSettings = "tnum")
                )
            }
            Text(
                text = metric.valueText,
                color = pal.textPrimary,
                fontSize = 11.5.sp,
                fontWeight = FontWeight.Medium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                style = TextStyle(fontFeatureSettings = "tnum")
            )
            Box(modifier = Modifier.fillMaxWidth().height(3.5.dp).clip(RoundedCornerShape(2.dp)).background(pal.border)) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth(frac)
                        .height(3.5.dp)
                        .clip(RoundedCornerShape(2.dp))
                        .background(Brush.horizontalGradient(listOf(dotColor.copy(alpha = 0.7f), dotColor)))
                )
            }
        }
    }
}

@Composable
private fun DualWindowsRow(
    nextUp: NextWindowInfo?,
    peakToday: PeakWindowInfo?,
    readinessScore: Int,
    tzId: String,
    use24Hour: Boolean,
    dayMode: DayModeOption,
    nowEpochMs: Long,
    onToggleDayMode: () -> Unit
) {
    val pal = LocalPumpPalette.current
    val isGreenActive = nextUp?.state == "active" && readinessScore >= 65

    Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
        // Left: NEXT WINDOW UP
        Card(
            colors = CardDefaults.cardColors(containerColor = pal.card),
            border = BorderStroke(if (isGreenActive) 1.5.dp else 1.dp, if (isGreenActive) pal.emerald else pal.border),
            shape = RoundedCornerShape(12.dp),
            modifier = Modifier.weight(1f)
        ) {
            Column(modifier = Modifier.padding(11.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                Text(
                    text = "NEXT WINDOW UP",
                    color = if (isGreenActive) pal.emerald else pal.cyan,
                    fontSize = 10.sp,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = 0.5.sp
                )
                if (nextUp != null) {
                    val hourLabel = Formatters.formatWindowHour(nextUp.startsAt, nextUp.hourLabel, tzId, use24Hour)
                    val gCol = pal.gradeColor(nextUp.grade)
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(hourLabel, color = pal.textPrimary, fontSize = 15.sp, fontWeight = FontWeight.Bold, style = TextStyle(fontFeatureSettings = "tnum"))
                        GradePill("${nextUp.grade} ${nextUp.score}", gCol)
                    }

                    val isActive = nextUp.state == "active"
                    val targetMs = Formatters.parseIsoEpochMs(if (isActive) nextUp.endsAt else nextUp.startsAt)
                    val secsLeft = if (targetMs != null) {
                        max(0, ((targetMs - nowEpochMs) / 1000L).toInt())
                    } else {
                        max(0, ((if (isActive) nextUp.minutesRemaining else nextUp.minutesUntilStart) ?: 0) * 60)
                    }

                    if (isActive) {
                        Text(
                            text = "LIVE · ${secsLeft / 60}m left",
                            color = pal.emerald,
                            fontSize = 12.5.sp,
                            fontWeight = FontWeight.Bold,
                            style = TextStyle(fontFeatureSettings = "tnum")
                        )
                    } else {
                        Text(
                            text = "in ${Formatters.formatCountdown(secsLeft)}",
                            color = pal.textPrimary,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                            style = TextStyle(fontFeatureSettings = "tnum")
                        )
                    }

                    val launches = nextUp.launchesLast60m ?: 0
                    val delta = nextUp.leadInDeltaPct ?: 0
                    val (leadText, leadColor) = when {
                        launches == 0 && delta == 0 -> "Quiet lead-in (0 fresh/1h)" to pal.amber
                        delta > 0 -> "+$delta% lead-in · $launches fresh/1h" to pal.emerald
                        delta < 0 -> "$delta% lead-in · $launches fresh/1h" to (if (delta <= -20) pal.crimson else pal.amber)
                        else -> "0% lead-in · $launches fresh/1h" to pal.textSecondary
                    }
                    Text(
                        text = leadText,
                        color = leadColor,
                        fontSize = 10.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        style = TextStyle(fontFeatureSettings = "tnum")
                    )

                    if (isActive || secsLeft < 3600) {
                        val ratio = if (isActive) (secsLeft / 3600f).coerceIn(0.05f, 1f) else (1f - secsLeft / 3600f).coerceIn(0.05f, 1f)
                        Box(modifier = Modifier.fillMaxWidth().height(3.dp).clip(RoundedCornerShape(2.dp)).background(pal.border)) {
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth(ratio)
                                    .height(3.dp)
                                    .clip(RoundedCornerShape(2.dp))
                                    .background(Brush.horizontalGradient(listOf(pal.cyan, pal.emerald)))
                            )
                        }
                    }
                } else {
                    Text("No window data", color = pal.textSecondary, fontSize = 12.sp)
                }
            }
        }

        // Right: PEAK TODAY
        val isAPlus = peakToday?.grade == "A+"
        Card(
            colors = CardDefaults.cardColors(containerColor = pal.card),
            border = BorderStroke(1.dp, if (isAPlus) pal.emerald.copy(alpha = 0.4f) else pal.border),
            shape = RoundedCornerShape(12.dp),
            modifier = Modifier.weight(1f)
        ) {
            Column(modifier = Modifier.padding(11.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                Text(
                    text = "PEAK TODAY",
                    color = if (isAPlus) pal.emerald else pal.textSecondary,
                    fontSize = 10.sp,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = 0.5.sp
                )
                if (peakToday != null) {
                    val hourLabel = Formatters.formatWindowHour(peakToday.startsAt, peakToday.hourLabel, tzId, use24Hour)
                    val gCol = pal.gradeColor(peakToday.grade)
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(hourLabel, color = pal.textPrimary, fontSize = 15.sp, fontWeight = FontWeight.Bold, style = TextStyle(fontFeatureSettings = "tnum"))
                        GradePill("${peakToday.grade} ${peakToday.score}", gCol)
                    }

                    val targetMs = Formatters.parseIsoEpochMs(peakToday.startsAt)
                    val secs = if (targetMs != null) max(0, ((targetMs - nowEpochMs) / 1000L).toInt()) else (peakToday.minutesUntilStart ?: 0) * 60
                    Text(
                        text = if (secs <= 0) "Active right now" else "Opens in ${Formatters.formatCountdown(secs)}",
                        color = if (secs <= 0) pal.emerald else pal.textSecondary,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                        style = TextStyle(fontFeatureSettings = "tnum")
                    )

                    Surface(
                        color = pal.subtleCard,
                        shape = RoundedCornerShape(99.dp),
                        border = BorderStroke(1.dp, pal.border),
                        modifier = Modifier.clickable { onToggleDayMode() }
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp)
                        ) {
                            Icon(Icons.Default.SwapHoriz, contentDescription = null, tint = pal.cyan, modifier = Modifier.size(12.dp))
                            Text(dayMode.label, color = pal.textSecondary, fontSize = 10.5.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }
                } else {
                    Text("No peak data", color = pal.textSecondary, fontSize = 12.sp)
                }
            }
        }
    }
}

@Composable
private fun GradePill(text: String, color: Color) {
    Surface(
        shape = RoundedCornerShape(99.dp),
        color = color.copy(alpha = 0.16f)
    ) {
        Text(
            text = text,
            color = color,
            fontSize = 10.5.sp,
            fontWeight = FontWeight.Bold,
            modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
            style = TextStyle(fontFeatureSettings = "tnum")
        )
    }
}

@Composable
private fun InteractiveHourlyShapeCard(
    shape: HourlyShape,
    use24Hour: Boolean
) {
    val pal = LocalPumpPalette.current
    var scrubbedHour by remember { mutableStateOf<Int?>(null) }

    Card(
        colors = CardDefaults.cardColors(containerColor = pal.card),
        border = BorderStroke(1.dp, pal.border),
        shape = RoundedCornerShape(12.dp),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = "24H SHAPE",
                    color = pal.textSecondary,
                    fontSize = 10.sp,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = 0.5.sp
                )
                Spacer(Modifier.weight(1f))
                val h = scrubbedHour
                if (h != null && h in 0..23) {
                    val sc = shape.scores[h]
                    val gr = shape.grades[h]
                    val tag = when (h) {
                        shape.peakHourLocal -> "PEAK"
                        shape.nextHourLocal -> "NEXT"
                        shape.currentHourLocal -> "NOW"
                        else -> null
                    }
                    val txt = listOfNotNull(Formatters.formatHourIndex(h, use24Hour), sc?.let { "$gr $it" } ?: "No data", tag).joinToString(" · ")
                    val col = sc?.let { pal.gradeColor(gr) } ?: pal.textSecondary
                    Surface(shape = RoundedCornerShape(99.dp), color = col.copy(alpha = 0.16f)) {
                        Text(
                            text = txt,
                            color = col,
                            fontSize = 10.5.sp,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
                            style = TextStyle(fontFeatureSettings = "tnum")
                        )
                    }
                } else {
                    val nowLbl = Formatters.formatHourIndex(shape.currentHourLocal, use24Hour)
                    val peakLbl = shape.peakHourLocal?.let { Formatters.formatHourIndex(it, use24Hour) } ?: "--"
                    Text(
                        text = "Now $nowLbl  ·  Peak $peakLbl",
                        color = pal.textSecondary,
                        fontSize = 10.5.sp,
                        fontWeight = FontWeight.Medium,
                        style = TextStyle(fontFeatureSettings = "tnum")
                    )
                }
            }

            // Touch-scrubbing 24-bar Canvas
            Canvas(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(44.dp)
                    .pointerInput(shape) {
                        detectTapGestures { offset ->
                            val idx = ((offset.x / size.width) * 24f).toInt().coerceIn(0, 23)
                            scrubbedHour = if (scrubbedHour == idx) null else idx
                        }
                    }
                    .pointerInput(shape) {
                        detectHorizontalDragGestures(
                            onDragEnd = { scrubbedHour = null },
                            onDragCancel = { scrubbedHour = null },
                            onHorizontalDrag = { change, _ ->
                                val idx = ((change.position.x / size.width) * 24f).toInt().coerceIn(0, 23)
                                scrubbedHour = idx
                            }
                        )
                    }
            ) {
                val gap = 3.dp.toPx()
                val barW = (size.width - gap * 23f) / 24f
                val bottomPad = 7.dp.toPx()
                val maxH = size.height - bottomPad - 2.dp.toPx()

                for (i in 0 until 24) {
                    val sc = shape.scores[i]
                    val gr = shape.grades[i]
                    val isNow = i == shape.currentHourLocal
                    val isPeak = i == shape.peakHourLocal
                    val isNext = i == shape.nextHourLocal
                    val isScrubbed = i == scrubbedHour

                    val x = i * (barW + gap)
                    val bottom = size.height - bottomPad
                    val frac = Formatters.scaleWaveBarFraction(sc, shape.scores)
                    val barH = max(4.dp.toPx(), maxH * frac)
                    val top = bottom - barH

                    val baseColor = when {
                        sc == null -> pal.border
                        isPeak -> pal.emerald
                        isNext -> pal.cyan
                        else -> pal.gradeColor(gr)
                    }
                    val alpha = when {
                        isScrubbed -> 1f
                        scrubbedHour != null -> 0.42f
                        isNow || isPeak || isNext -> 1f
                        else -> 0.78f
                    }

                    drawRoundRect(
                        brush = Brush.verticalGradient(listOf(baseColor.copy(alpha = alpha), baseColor.copy(alpha = alpha * 0.52f))),
                        topLeft = Offset(x, top),
                        size = Size(barW, barH),
                        cornerRadius = CornerRadius(2.dp.toPx(), 2.dp.toPx())
                    )

                    if (isNow) {
                        drawRoundRect(
                            color = pal.amber,
                            topLeft = Offset(x, top),
                            size = Size(barW, barH),
                            cornerRadius = CornerRadius(2.dp.toPx(), 2.dp.toPx()),
                            style = Stroke(width = 1.5.dp.toPx())
                        )
                    }

                    if (isNow || isPeak || isNext) {
                        drawCircle(
                            color = if (isNow) pal.amber else if (isNext) pal.cyan else pal.emerald,
                            radius = 2.dp.toPx(),
                            center = Offset(x + barW / 2f, size.height - 2.5.dp.toPx())
                        )
                    }
                }
            }

            // 5-anchor axis
            val labels = if (use24Hour) listOf("00", "06", "12", "18", "23") else listOf("12a", "6a", "12p", "6p", "11p")
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                labels.forEach { lbl ->
                    Text(
                        text = lbl,
                        color = pal.textSecondary,
                        fontSize = 9.5.sp,
                        style = TextStyle(fontFeatureSettings = "tnum")
                    )
                }
            }
        }
    }
}
