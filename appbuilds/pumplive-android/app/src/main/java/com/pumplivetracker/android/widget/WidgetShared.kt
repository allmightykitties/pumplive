package com.pumplivetracker.android.widget

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.ui.graphics.Color
import androidx.glance.GlanceId
import androidx.glance.action.ActionParameters
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.updateAll
import androidx.glance.unit.ColorProvider
import com.pumplivetracker.android.data.repo.TrackerRepository

object WidgetPalette {
    val CanvasBg = ColorProvider(Color(0xFF090D14))
    val CardBg = ColorProvider(Color(0xFF111827))
    val TextPrimary = ColorProvider(Color(0xFFF1F5F9))
    val TextSecondary = ColorProvider(Color(0xFF94A3B8))
    val Emerald = ColorProvider(Color(0xFF34D399))
    val Cyan = ColorProvider(Color(0xFF38BDF8))
    val Amber = ColorProvider(Color(0xFFFBBF24))
    val Crimson = ColorProvider(Color(0xFFFF4D5A))
    val Violet = ColorProvider(Color(0xFFC084FC))

    fun verdictColor(verdict: String): ColorProvider = when (verdict.uppercase()) {
        "SAFE" -> Emerald
        "CAUTION" -> Amber
        else -> Crimson
    }
}

val COIN_MINT_KEY = ActionParameters.Key<String>("coin_mint")

class RefreshWidgetsAction : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        TrackerRepository.get(context).refresh(force = true)
        updateAllPumpLiveWidgets(context)
    }
}

class OpenCoinUrlAction : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        val mint = parameters[COIN_MINT_KEY] ?: return
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse("https://pump.fun/coin/$mint"))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
    }
}

suspend fun updateAllPumpLiveWidgets(context: Context) {
    runCatching { MiniPillWidget().updateAll(context) }
    runCatching { MacroTickerWidget().updateAll(context) }
    runCatching { LaunchRadarWidget().updateAll(context) }
    runCatching { LivePulseWidget().updateAll(context) }
}
