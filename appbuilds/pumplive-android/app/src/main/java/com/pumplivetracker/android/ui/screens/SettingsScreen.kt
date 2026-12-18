package com.pumplivetracker.android.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.OpenInNew
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.Slider
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.pumplivetracker.android.data.model.AppThemeMode
import com.pumplivetracker.android.data.model.DayModeOption
import com.pumplivetracker.android.data.model.StrategyOption
import com.pumplivetracker.android.data.model.TimezonePreset
import com.pumplivetracker.android.data.repo.TrackerUiState
import com.pumplivetracker.android.ui.theme.LocalPumpPalette
import kotlin.math.roundToInt

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun SettingsScreen(
    state: TrackerUiState,
    onThemeChange: (AppThemeMode) -> Unit,
    onTimezoneChange: (TimezonePreset) -> Unit,
    onUse24HourChange: (Boolean) -> Unit,
    onDayModeChange: (DayModeOption) -> Unit,
    onStrategyChange: (StrategyOption) -> Unit,
    onScoreAlertChange: (Boolean) -> Unit,
    onScoreThresholdChange: (Int) -> Unit,
    onPreWindowAlertChange: (Boolean) -> Unit,
    onAlertSoundChange: (Boolean) -> Unit,
    onLivePollSecChange: (Int) -> Unit,
    onWidgetRefreshMinChange: (Int) -> Unit,
    onOpenWebTerminal: (String) -> Unit
) {
    val pal = LocalPumpPalette.current
    val prefs = state.prefs
    val dashboardUrl = state.summary?.resolvedDashboardUrl() ?: "https://pumplive.dorkstargames.com/"

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(pal.canvas)
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Text("Settings", color = pal.textPrimary, fontSize = 18.sp, fontWeight = FontWeight.ExtraBold)

        SettingsCard("APPEARANCE") {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                AppThemeMode.entries.forEach { mode ->
                    FilterChip(
                        selected = prefs.themeMode == mode,
                        onClick = { onThemeChange(mode) },
                        label = { Text(mode.label, fontSize = 11.5.sp) }
                    )
                }
            }
        }

        SettingsCard("TIME & WINDOWS") {
            Text("Timezone", color = pal.textSecondary, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                TimezonePreset.entries.forEach { tz ->
                    FilterChip(
                        selected = prefs.timezonePreset == tz,
                        onClick = { onTimezoneChange(tz) },
                        label = { Text(tz.label, fontSize = 11.sp) }
                    )
                }
            }

            Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("24-Hour Clock", color = pal.textPrimary, fontSize = 13.sp, modifier = Modifier.weight(1f))
                Switch(checked = prefs.use24Hour, onCheckedChange = onUse24HourChange)
            }

            Text("Window Profile", color = pal.textSecondary, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                DayModeOption.entries.forEach { dm ->
                    FilterChip(
                        selected = prefs.dayMode == dm,
                        onClick = { onDayModeChange(dm) },
                        label = { Text(dm.label, fontSize = 11.5.sp) }
                    )
                }
            }

            Text("Strategy", color = pal.textSecondary, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                StrategyOption.entries.forEach { st ->
                    FilterChip(
                        selected = prefs.strategy == st,
                        onClick = { onStrategyChange(st) },
                        label = { Text(st.label, fontSize = 11.sp) }
                    )
                }
            }
        }

        SettingsCard("BACKGROUND ALERTS") {
            Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("Score Threshold Alert", color = pal.textPrimary, fontSize = 13.sp, modifier = Modifier.weight(1f))
                Switch(checked = prefs.scoreAlertEnabled, onCheckedChange = onScoreAlertChange)
            }

            if (prefs.scoreAlertEnabled) {
                Text("Threshold: ${prefs.scoreAlertThreshold}/100 (60m cooldown)", color = pal.textSecondary, fontSize = 11.5.sp)
                Slider(
                    value = prefs.scoreAlertThreshold.toFloat(),
                    onValueChange = { onScoreThresholdChange((it / 5f).roundToInt() * 5) },
                    valueRange = 50f..90f,
                    steps = 7
                )
            }

            Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("15m Pre-Window Alert (A / A+)", color = pal.textPrimary, fontSize = 13.sp, modifier = Modifier.weight(1f))
                Switch(checked = prefs.preWindowAlertEnabled, onCheckedChange = onPreWindowAlertChange)
            }

            Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("Alert Sound", color = pal.textPrimary, fontSize = 13.sp, modifier = Modifier.weight(1f))
                Switch(checked = prefs.alertSoundEnabled, onCheckedChange = onAlertSoundChange)
            }
        }

        SettingsCard("SYNC & BATTERY") {
            Text("Live Radar Poll Interval", color = pal.textSecondary, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf(30, 60).forEach { sec ->
                    FilterChip(
                        selected = prefs.liveRadarPollSec == sec,
                        onClick = { onLivePollSecChange(sec) },
                        label = { Text("${sec}s", fontSize = 11.5.sp) }
                    )
                }
            }

            Text("Widget Background Refresh", color = pal.textSecondary, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf(15, 30).forEach { min ->
                    FilterChip(
                        selected = prefs.widgetRefreshMin == min,
                        onClick = { onWidgetRefreshMinChange(min) },
                        label = { Text("${min}m", fontSize = 11.5.sp) }
                    )
                }
            }
        }

        Button(
            onClick = { onOpenWebTerminal(dashboardUrl) },
            colors = ButtonDefaults.buttonColors(containerColor = pal.emerald, contentColor = Color.White),
            shape = RoundedCornerShape(10.dp),
            modifier = Modifier.fillMaxWidth().height(44.dp)
        ) {
            Icon(Icons.AutoMirrored.Filled.OpenInNew, contentDescription = null, modifier = Modifier.size(16.dp))
            Spacer(Modifier.width(8.dp))
            Text("Open Full Web Terminal", fontWeight = FontWeight.Bold, fontSize = 13.5.sp)
        }
    }
}

@Composable
private fun SettingsCard(title: String, content: @Composable () -> Unit) {
    val pal = LocalPumpPalette.current
    Card(
        colors = CardDefaults.cardColors(containerColor = pal.card),
        border = BorderStroke(1.dp, pal.border),
        shape = RoundedCornerShape(12.dp),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(title, color = pal.textSecondary, fontSize = 10.sp, fontWeight = FontWeight.Bold, letterSpacing = 0.6.sp)
            content()
        }
    }
}
