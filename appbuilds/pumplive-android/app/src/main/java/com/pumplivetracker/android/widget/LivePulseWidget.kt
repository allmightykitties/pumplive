package com.pumplivetracker.android.widget

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionParametersOf
import androidx.glance.action.actionStartActivity
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.lazy.LazyColumn
import androidx.glance.appwidget.lazy.itemsIndexed
import androidx.glance.appwidget.provideContent
import androidx.glance.appwidget.state.updateAppWidgetState
import androidx.glance.background
import androidx.glance.currentState
import androidx.glance.layout.Alignment
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.width
import androidx.glance.state.PreferencesGlanceStateDefinition
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import com.pumplivetracker.android.MainActivity
import com.pumplivetracker.android.data.model.Formatters
import com.pumplivetracker.android.data.model.WidgetSummary
import com.pumplivetracker.android.data.repo.TrackerRepository
import kotlinx.coroutines.flow.first

private val SHOW_RIVALS_KEY = booleanPreferencesKey("show_rivals")

class TogglePulseWidgetTabAction : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        updateAppWidgetState(context, PreferencesGlanceStateDefinition, glanceId) { prefs ->
            prefs.toMutablePreferences().apply {
                this[SHOW_RIVALS_KEY] = !(this[SHOW_RIVALS_KEY] ?: false)
            }
        }
        LivePulseWidget().update(context, glanceId)
    }
}

class LivePulseWidget : GlanceAppWidget() {
    override val stateDefinition = PreferencesGlanceStateDefinition

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val state = TrackerRepository.get(context).uiState.first()
        provideContent {
            val prefs = currentState<Preferences>()
            val showRivals = prefs[SHOW_RIVALS_KEY] ?: false
            LivePulseContent(state.summary, showRivals)
        }
    }
}

@Composable
private fun LivePulseContent(summary: WidgetSummary?, showRivals: Boolean) {
    val score = summary?.readiness?.score?.toString() ?: "--"
    val verdict = summary?.readiness?.verdict ?: "WAIT"
    val verdictCol = WidgetPalette.verdictColor(verdict)
    val nextUp = summary?.windows?.nextUp
    val headerWin = nextUp?.let { "${it.hourLabel} ${it.grade}" } ?: "--"

    Column(
        modifier = GlanceModifier
            .fillMaxSize()
            .background(WidgetPalette.CanvasBg)
            .cornerRadius(16.dp)
            .padding(12.dp)
    ) {
        Row(
            modifier = GlanceModifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = "$score $verdict · $headerWin",
                style = TextStyle(color = verdictCol, fontSize = 12.sp, fontWeight = FontWeight.Bold),
                modifier = GlanceModifier.clickable(actionStartActivity<MainActivity>())
            )
            Spacer(modifier = GlanceModifier.defaultWeight())
            Text(
                text = if (showRivals) "RIVALS" else "BREAKOUTS",
                style = TextStyle(color = WidgetPalette.Cyan, fontSize = 10.sp, fontWeight = FontWeight.Bold),
                modifier = GlanceModifier
                    .background(WidgetPalette.CardBg)
                    .cornerRadius(6.dp)
                    .padding(horizontal = 8.dp, vertical = 4.dp)
                    .clickable(actionRunCallback<TogglePulseWidgetTabAction>())
            )
        }

        Spacer(modifier = GlanceModifier.height(8.dp))

        if (!showRivals) {
            val items = (summary?.hotBreakouts ?: emptyList()).take(5)
            if (items.isEmpty()) {
                Text(
                    text = "No breakouts passing threshold",
                    style = TextStyle(color = WidgetPalette.TextSecondary, fontSize = 11.sp),
                    modifier = GlanceModifier.padding(vertical = 12.dp)
                )
            } else {
                LazyColumn(modifier = GlanceModifier.fillMaxSize()) {
                    itemsIndexed(items) { idx, item ->
                        Row(
                            modifier = GlanceModifier
                                .fillMaxWidth()
                                .padding(vertical = 4.dp)
                                .clickable(actionRunCallback<OpenCoinUrlAction>(actionParametersOf(COIN_MINT_KEY to item.mint))),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                text = if (item.isLive) "LIVE" else "${idx + 1}",
                                style = TextStyle(
                                    color = if (item.isLive) WidgetPalette.Emerald else WidgetPalette.TextSecondary,
                                    fontSize = 10.sp,
                                    fontWeight = FontWeight.Bold
                                ),
                                modifier = GlanceModifier.width(28.dp)
                            )
                            Column(modifier = GlanceModifier.defaultWeight()) {
                                Text(
                                    text = Formatters.sanitizeTicker(item.ticker),
                                    style = TextStyle(color = WidgetPalette.TextPrimary, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                                )
                                Text(
                                    text = "${item.ageMin}m · MC ${Formatters.shortUsd(item.mcapUsd)}",
                                    style = TextStyle(color = WidgetPalette.TextSecondary, fontSize = 10.sp)
                                )
                            }
                            Column(horizontalAlignment = Alignment.End) {
                                Text(
                                    text = Formatters.shortUsd(item.volUsd),
                                    style = TextStyle(color = WidgetPalette.Emerald, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                                )
                                Text(
                                    text = "~${Formatters.shortUsd(item.estFeesUsd)} fees",
                                    style = TextStyle(color = WidgetPalette.Violet, fontSize = 10.sp)
                                )
                            }
                        }
                    }
                }
            }
        } else {
            val items = (summary?.activeRivals ?: emptyList()).take(5)
            if (items.isEmpty()) {
                Text(
                    text = "No active rivals right now",
                    style = TextStyle(color = WidgetPalette.TextSecondary, fontSize = 11.sp),
                    modifier = GlanceModifier.padding(vertical = 12.dp)
                )
            } else {
                LazyColumn(modifier = GlanceModifier.fillMaxSize()) {
                    itemsIndexed(items) { idx, item ->
                        Row(
                            modifier = GlanceModifier
                                .fillMaxWidth()
                                .padding(vertical = 4.dp)
                                .clickable(actionRunCallback<OpenCoinUrlAction>(actionParametersOf(COIN_MINT_KEY to item.mint))),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                text = "${idx + 1}",
                                style = TextStyle(color = WidgetPalette.Cyan, fontSize = 10.sp, fontWeight = FontWeight.Bold),
                                modifier = GlanceModifier.width(22.dp)
                            )
                            Column(modifier = GlanceModifier.defaultWeight()) {
                                Text(
                                    text = "${Formatters.sanitizeTicker(item.ticker)} · ${item.category}",
                                    style = TextStyle(color = WidgetPalette.TextPrimary, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                                )
                                Text(
                                    text = "${item.viewers} viewers · ${item.ageMin}m",
                                    style = TextStyle(color = WidgetPalette.TextSecondary, fontSize = 10.sp)
                                )
                            }
                            Text(
                                text = Formatters.shortUsd(item.volUsd),
                                style = TextStyle(color = WidgetPalette.TextPrimary, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                            )
                        }
                    }
                }
            }
        }
    }
}

class LivePulseWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = LivePulseWidget()
}
