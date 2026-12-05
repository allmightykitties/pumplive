package com.pumplivetracker.android.widget

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.action.actionStartActivity
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.padding
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import com.pumplivetracker.android.MainActivity
import com.pumplivetracker.android.data.model.Formatters
import com.pumplivetracker.android.data.model.WidgetSummary
import com.pumplivetracker.android.data.repo.TrackerRepository
import kotlinx.coroutines.flow.first

class MacroTickerWidget : GlanceAppWidget() {
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val state = TrackerRepository.get(context).uiState.first()
        provideContent {
            MacroTickerContent(state.summary)
        }
    }
}

@Composable
private fun MacroTickerContent(summary: WidgetSummary?) {
    val score = summary?.readiness?.score?.toString() ?: "--"
    val verdict = summary?.readiness?.verdict ?: "WAIT"
    val verdictCol = WidgetPalette.verdictColor(verdict)
    val nextUp = summary?.windows?.nextUp
    val winStr = if (nextUp != null) "${nextUp.hourLabel} · ${nextUp.grade} ${nextUp.score}" else "--"
    val solPrice = Formatters.formatSolPrice(summary?.macro?.solPriceUsd)
    val solChg = summary?.macro?.solChange24hPct
    val solCol = when {
        solChg == null -> WidgetPalette.TextPrimary
        solChg >= 0 -> WidgetPalette.Emerald
        else -> WidgetPalette.Crimson
    }

    Row(
        modifier = GlanceModifier
            .fillMaxSize()
            .background(WidgetPalette.CanvasBg)
            .cornerRadius(16.dp)
            .padding(horizontal = 12.dp, vertical = 8.dp)
            .clickable(actionStartActivity<MainActivity>()),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            text = score,
            style = TextStyle(color = verdictCol, fontSize = 15.sp, fontWeight = FontWeight.Bold),
            modifier = GlanceModifier
                .background(WidgetPalette.CardBg)
                .cornerRadius(6.dp)
                .padding(horizontal = 8.dp, vertical = 3.dp)
        )
        Spacer(modifier = GlanceModifier.width(10.dp))
        Text(
            text = winStr,
            style = TextStyle(color = WidgetPalette.TextPrimary, fontSize = 12.sp, fontWeight = FontWeight.Medium)
        )
        Spacer(modifier = GlanceModifier.defaultWeight())
        if (solPrice != null) {
            Text(
                text = "SOL $solPrice",
                style = TextStyle(color = solCol, fontSize = 12.sp, fontWeight = FontWeight.Bold)
            )
            Spacer(modifier = GlanceModifier.width(10.dp))
        }
        Text(
            text = "SYNC",
            style = TextStyle(color = WidgetPalette.Cyan, fontSize = 10.sp, fontWeight = FontWeight.Bold),
            modifier = GlanceModifier
                .background(WidgetPalette.CardBg)
                .cornerRadius(6.dp)
                .padding(horizontal = 7.dp, vertical = 4.dp)
                .clickable(actionRunCallback<RefreshWidgetsAction>())
        )
    }
}

class MacroTickerWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = MacroTickerWidget()
}
