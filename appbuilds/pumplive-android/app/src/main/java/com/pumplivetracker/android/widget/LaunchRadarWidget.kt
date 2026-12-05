package com.pumplivetracker.android.widget

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.action.actionStartActivity
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import com.pumplivetracker.android.MainActivity
import com.pumplivetracker.android.data.model.WidgetSummary
import com.pumplivetracker.android.data.repo.TrackerRepository
import kotlinx.coroutines.flow.first

class LaunchRadarWidget : GlanceAppWidget() {
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val state = TrackerRepository.get(context).uiState.first()
        provideContent {
            LaunchRadarContent(state.summary)
        }
    }
}

@Composable
private fun LaunchRadarContent(summary: WidgetSummary?) {
    val score = summary?.readiness?.score?.toString() ?: "--"
    val verdict = summary?.readiness?.verdict ?: "WAIT"
    val verdictCol = WidgetPalette.verdictColor(verdict)
    val syncAgo = summary?.feed?.lastSyncAgoSec?.let { "${it}s ago" } ?: "--"
    val signals = summary?.readiness?.signals
    val nextUp = summary?.windows?.nextUp
    val peak = summary?.windows?.peakToday
    val shape = summary?.hourlyShape

    Column(
        modifier = GlanceModifier
            .fillMaxSize()
            .background(WidgetPalette.CanvasBg)
            .cornerRadius(16.dp)
            .padding(12.dp)
            .clickable(actionStartActivity<MainActivity>())
    ) {
        Row(
            modifier = GlanceModifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = "$score $verdict",
                style = TextStyle(color = verdictCol, fontSize = 14.sp, fontWeight = FontWeight.Bold),
                modifier = GlanceModifier
                    .background(WidgetPalette.CardBg)
                    .cornerRadius(6.dp)
                    .padding(horizontal = 8.dp, vertical = 3.dp)
            )
            Spacer(modifier = GlanceModifier.width(8.dp))
            Text(
                text = syncAgo,
                style = TextStyle(color = WidgetPalette.TextSecondary, fontSize = 11.sp)
            )
            Spacer(modifier = GlanceModifier.defaultWeight())
            Text(
                text = "REFRESH",
                style = TextStyle(color = WidgetPalette.Cyan, fontSize = 10.sp, fontWeight = FontWeight.Bold),
                modifier = GlanceModifier
                    .background(WidgetPalette.CardBg)
                    .cornerRadius(6.dp)
                    .padding(horizontal = 7.dp, vertical = 3.dp)
                    .clickable(actionRunCallback<RefreshWidgetsAction>())
            )
        }

        Spacer(modifier = GlanceModifier.height(8.dp))

        if (signals != null) {
            Row(modifier = GlanceModifier.fillMaxWidth()) {
                Text(
                    text = "Survival ${signals.freshSurvival.score}/${signals.freshSurvival.max}",
                    style = TextStyle(color = WidgetPalette.TextPrimary, fontSize = 11.sp),
                    modifier = GlanceModifier.defaultWeight()
                )
                Text(
                    text = "1H Vol ${signals.liveVol.score}/${signals.liveVol.max}",
                    style = TextStyle(color = WidgetPalette.TextPrimary, fontSize = 11.sp),
                    modifier = GlanceModifier.defaultWeight()
                )
            }
            Row(modifier = GlanceModifier.fillMaxWidth()) {
                Text(
                    text = "SOL/Macro ${signals.macroSol.score}/${signals.macroSol.max}",
                    style = TextStyle(color = WidgetPalette.TextSecondary, fontSize = 11.sp),
                    modifier = GlanceModifier.defaultWeight()
                )
                Text(
                    text = "Crowding ${signals.crowding.score}/${signals.crowding.max}",
                    style = TextStyle(color = WidgetPalette.TextSecondary, fontSize = 11.sp),
                    modifier = GlanceModifier.defaultWeight()
                )
            }
        }

        Spacer(modifier = GlanceModifier.height(6.dp))

        Row(modifier = GlanceModifier.fillMaxWidth()) {
            val nextStr = nextUp?.let { "Next: ${it.hourLabel} (${it.grade})" } ?: "Next: --"
            val peakStr = peak?.let { "Peak: ${it.hourLabel} (${it.grade})" } ?: "Peak: --"
            Text(
                text = nextStr,
                style = TextStyle(color = WidgetPalette.Cyan, fontSize = 11.sp, fontWeight = FontWeight.Medium),
                modifier = GlanceModifier.defaultWeight()
            )
            Text(
                text = peakStr,
                style = TextStyle(color = WidgetPalette.Emerald, fontSize = 11.sp, fontWeight = FontWeight.Medium)
            )
        }

        if (shape != null && shape.scores.size == 24 && shape.grades.size == 24) {
            Spacer(modifier = GlanceModifier.height(6.dp))
            val bmp = HourlyShapeBitmapRenderer.render(shape)
            Image(
                provider = ImageProvider(bmp),
                contentDescription = "24-hour launch opportunity wave",
                modifier = GlanceModifier.fillMaxWidth().height(28.dp)
            )
        }
    }
}

class LaunchRadarWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = LaunchRadarWidget()
}
