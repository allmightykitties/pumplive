package com.pumplivetracker.android.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.pumplivetracker.android.data.model.Formatters
import com.pumplivetracker.android.data.model.NotificationSubtitleMode
import com.pumplivetracker.android.data.model.StatusBarIconMode
import com.pumplivetracker.android.data.repo.TrackerUiState
import com.pumplivetracker.android.ui.theme.LocalPumpPalette
import com.pumplivetracker.android.widget.LaunchRadarWidgetReceiver
import com.pumplivetracker.android.widget.LivePulseWidgetReceiver
import com.pumplivetracker.android.widget.MacroTickerWidgetReceiver
import com.pumplivetracker.android.widget.MiniPillWidgetReceiver
import com.pumplivetracker.android.widget.WidgetPinHelper

@Composable
fun WidgetsStudioScreen(
    state: TrackerUiState,
    onToggleLiveRadar: (Boolean) -> Unit,
    onSelectIconMode: (StatusBarIconMode) -> Unit,
    onSelectSubtitleMode: (NotificationSubtitleMode) -> Unit,
    onTogglePauseScreenOff: (Boolean) -> Unit,
    onToggleAutoStart: (Boolean) -> Unit,
    onShowMessage: (String) -> Unit
) {
    val pal = LocalPumpPalette.current
    val context = LocalContext.current
    val prefs = state.prefs
    val summary = state.summary

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(pal.canvas)
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Text("Live Radar & Widgets", color = pal.textPrimary, fontSize = 18.sp, fontWeight = FontWeight.ExtraBold)

        // Section 1: Status Bar & Lock Screen Live Radar
        Card(
            colors = CardDefaults.cardColors(containerColor = pal.card),
            border = BorderStroke(1.dp, pal.border),
            shape = RoundedCornerShape(12.dp),
            modifier = Modifier.fillMaxWidth()
        ) {
            Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("Status Bar & Lock Screen Radar", color = pal.textPrimary, fontSize = 14.sp, fontWeight = FontWeight.Bold)
                        Text("Pins live readiness score in status bar + countdown card on lock screen", color = pal.textSecondary, fontSize = 11.5.sp)
                    }
                    Switch(checked = prefs.liveRadarEnabled, onCheckedChange = onToggleLiveRadar)
                }

                // Live Preview Strip
                val previewScore = summary?.readiness?.score?.toString() ?: "68"
                val previewVerdict = summary?.readiness?.verdict ?: "CAUTION"
                val previewWin = summary?.windows?.nextUp?.let { "${it.hourLabel} ${it.grade} ${it.score}" } ?: "7:00 PM A 71"
                val previewSol = Formatters.formatSolPrice(summary?.macro?.solPriceUsd)?.let { "SOL $it" } ?: "SOL --"
                Card(
                    colors = CardDefaults.cardColors(containerColor = pal.subtleCard),
                    border = BorderStroke(1.dp, pal.border),
                    shape = RoundedCornerShape(8.dp),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text("$previewVerdict $previewScore  ·  $previewWin", color = pal.textPrimary, fontSize = 12.5.sp, fontWeight = FontWeight.Bold)
                        Text("$previewSol  ·  Icon: ${prefs.statusBarIconMode.label}", color = pal.textSecondary, fontSize = 11.sp)
                    }
                }

                Text("Status Bar Icon", color = pal.textSecondary, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    StatusBarIconMode.entries.forEach { mode ->
                        FilterChip(
                            selected = prefs.statusBarIconMode == mode,
                            onClick = { onSelectIconMode(mode) },
                            label = { Text(mode.label, fontSize = 11.sp) }
                        )
                    }
                }

                Text("Notification Subtitle", color = pal.textSecondary, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    NotificationSubtitleMode.entries.forEach { mode ->
                        FilterChip(
                            selected = prefs.subtitleMode == mode,
                            onClick = { onSelectSubtitleMode(mode) },
                            label = { Text(mode.label, fontSize = 11.sp) }
                        )
                    }
                }

                Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text("Pause polling when screen off", color = pal.textPrimary, fontSize = 12.5.sp, modifier = Modifier.weight(1f))
                    Switch(checked = prefs.pauseOnScreenOff, onCheckedChange = onTogglePauseScreenOff)
                }

                Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text("Auto-start <60m before window", color = pal.textPrimary, fontSize = 12.5.sp, modifier = Modifier.weight(1f))
                    Switch(checked = prefs.autoStartBeforeWindow, onCheckedChange = onToggleAutoStart)
                }
            }
        }

        // Section 2: 4 Home-Screen Widgets
        Text("Home-Screen Widgets", color = pal.textPrimary, fontSize = 15.sp, fontWeight = FontWeight.Bold)

        WidgetPinCard(
            title = "Mini Pill (2×1)",
            description = "Compact Obsidian Island score pill, verdict, and next window.",
            onPin = {
                if (!WidgetPinHelper.requestPin(context, MiniPillWidgetReceiver::class.java)) {
                    onShowMessage("Long-press your Home Screen -> Widgets -> PumpLive to add.")
                }
            }
        )
        WidgetPinCard(
            title = "Macro Ticker (4×1)",
            description = "CoinMarketCap-style bar with score, next window, live SOL price, and refresh.",
            onPin = {
                if (!WidgetPinHelper.requestPin(context, MacroTickerWidgetReceiver::class.java)) {
                    onShowMessage("Long-press your Home Screen -> Widgets -> PumpLive to add.")
                }
            }
        )
        WidgetPinCard(
            title = "Launch Radar (4×2)",
            description = "Score badge, 4 signal scores, Next/Peak windows, and 24H Shape wave.",
            onPin = {
                if (!WidgetPinHelper.requestPin(context, LaunchRadarWidgetReceiver::class.java)) {
                    onShowMessage("Long-press your Home Screen -> Widgets -> PumpLive to add.")
                }
            }
        )
        WidgetPinCard(
            title = "Live Pulse Watchlist (4×3)",
            description = "Scrollable top 5 Breakouts / Rivals feed with 1-tap toggle & Pump.fun links.",
            onPin = {
                if (!WidgetPinHelper.requestPin(context, LivePulseWidgetReceiver::class.java)) {
                    onShowMessage("Long-press your Home Screen -> Widgets -> PumpLive to add.")
                }
            }
        )
    }
}

@Composable
private fun WidgetPinCard(title: String, description: String, onPin: () -> Unit) {
    val pal = LocalPumpPalette.current
    Card(
        colors = CardDefaults.cardColors(containerColor = pal.card),
        border = BorderStroke(1.dp, pal.border),
        shape = RoundedCornerShape(12.dp),
        modifier = Modifier.fillMaxWidth()
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(title, color = pal.textPrimary, fontSize = 13.5.sp, fontWeight = FontWeight.Bold)
                Text(description, color = pal.textSecondary, fontSize = 11.5.sp)
            }
            Button(
                onClick = onPin,
                colors = ButtonDefaults.buttonColors(containerColor = pal.emerald, contentColor = Color.White),
                shape = RoundedCornerShape(8.dp),
                modifier = Modifier.height(36.dp)
            ) {
                Text("+ Pin", fontSize = 12.sp, fontWeight = FontWeight.Bold)
            }
        }
    }
}
