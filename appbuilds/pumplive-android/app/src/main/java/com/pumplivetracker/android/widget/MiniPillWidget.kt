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
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.padding
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import com.pumplivetracker.android.MainActivity
import com.pumplivetracker.android.data.model.WidgetSummary
import com.pumplivetracker.android.data.repo.TrackerRepository
import kotlinx.coroutines.flow.first

class MiniPillWidget : GlanceAppWidget() {
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val repo = TrackerRepository.get(context)
        val state = repo.uiState.first()
        provideContent {
            MiniPillContent(state.summary)
        }
    }
}

@Composable
private fun MiniPillContent(summary: WidgetSummary?) {
    val score = summary?.readiness?.score?.toString() ?: "--"
    val verdict = summary?.readiness?.verdict ?: "WAIT"
    val verdictCol = WidgetPalette.verdictColor(verdict)
    val nextUp = summary?.windows?.nextUp
    val winLabel = if (nextUp != null) "${nextUp.hourLabel} · ${nextUp.grade}" else "--"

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
            style = TextStyle(color = verdictCol, fontSize = 18.sp, fontWeight = FontWeight.Bold),
            modifier = GlanceModifier
                .background(WidgetPalette.CardBg)
                .cornerRadius(8.dp)
                .padding(horizontal = 8.dp, vertical = 4.dp)
        )
        Spacer(modifier = GlanceModifier.width(10.dp))
        Column {
            Text(
                text = verdict,
                style = TextStyle(color = verdictCol, fontSize = 10.sp, fontWeight = FontWeight.Bold)
            )
            Text(
                text = winLabel,
                style = TextStyle(color = WidgetPalette.TextPrimary, fontSize = 12.sp, fontWeight = FontWeight.Medium)
            )
        }
    }
}

class MiniPillWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = MiniPillWidget()
}
