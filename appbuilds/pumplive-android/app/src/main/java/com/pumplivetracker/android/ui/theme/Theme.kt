package com.pumplivetracker.android.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import com.pumplivetracker.android.data.model.AppThemeMode

data class PumpPalette(
    val isDark: Boolean,
    val canvas: Color,
    val card: Color,
    val subtleCard: Color,
    val border: Color,
    val textPrimary: Color,
    val textSecondary: Color,
    val emerald: Color,
    val cyan: Color,
    val amber: Color,
    val crimson: Color,
    val violet: Color
) {
    fun verdictColor(verdict: String): Color = when (verdict.uppercase()) {
        "SAFE" -> emerald
        "CAUTION" -> amber
        else -> crimson
    }

    fun signalColor(status: String): Color = when (status.lowercase()) {
        "ok" -> emerald
        "warn" -> amber
        "bad" -> crimson
        else -> textSecondary
    }

    fun gradeColor(grade: String): Color = when {
        grade.startsWith("A") -> emerald
        grade == "B" -> cyan
        grade == "C" -> amber
        else -> crimson
    }
}

private val DarkPumpPalette = PumpPalette(
    isDark = true,
    canvas = Color(0xFF090D14),
    card = Color(0xFF111827),
    subtleCard = Color(0xFF161F30),
    border = Color(0x14FFFFFF),
    textPrimary = Color(0xFFF1F5F9),
    textSecondary = Color(0xFF94A3B8),
    emerald = Color(0xFF34D399),
    cyan = Color(0xFF38BDF8),
    amber = Color(0xFFFBBF24),
    crimson = Color(0xFFFF4D5A),
    violet = Color(0xFFC084FC)
)

private val LightPumpPalette = PumpPalette(
    isDark = false,
    canvas = Color(0xFFEAEDF3),
    card = Color(0xFFFFFFFF),
    subtleCard = Color(0xFFF8FAFC),
    border = Color(0xFFE2E8F0),
    textPrimary = Color(0xFF0F172A),
    textSecondary = Color(0xFF475569),
    emerald = Color(0xFF047857),
    cyan = Color(0xFF0369A1),
    amber = Color(0xFFB45309),
    crimson = Color(0xFFB91C1C),
    violet = Color(0xFF6D28D9)
)

val LocalPumpPalette = staticCompositionLocalOf { DarkPumpPalette }

@Composable
fun PumpLiveTheme(
    themeMode: AppThemeMode,
    content: @Composable () -> Unit
) {
    val isDark = when (themeMode) {
        AppThemeMode.OBSIDIAN_DARK -> true
        AppThemeMode.LIGHT -> false
        AppThemeMode.SYSTEM -> isSystemInDarkTheme()
    }
    val palette = if (isDark) DarkPumpPalette else LightPumpPalette
    val colorScheme = if (isDark) {
        darkColorScheme(
            background = palette.canvas,
            surface = palette.card,
            primary = palette.emerald,
            secondary = palette.cyan,
            onBackground = palette.textPrimary,
            onSurface = palette.textPrimary
        )
    } else {
        lightColorScheme(
            background = palette.canvas,
            surface = palette.card,
            primary = palette.emerald,
            secondary = palette.cyan,
            onBackground = palette.textPrimary,
            onSurface = palette.textPrimary
        )
    }

    CompositionLocalProvider(LocalPumpPalette provides palette) {
        MaterialTheme(
            colorScheme = colorScheme,
            content = content
        )
    }
}
