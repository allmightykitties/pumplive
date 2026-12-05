package com.pumplivetracker.android.service

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import com.pumplivetracker.android.data.model.StatusBarIconMode

object StatusBarIconFactory {
    fun createBitmap(
        score: Int?,
        verdict: String,
        mode: StatusBarIconMode
    ): Bitmap {
        val size = 96
        val bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
        }

        when (mode) {
            StatusBarIconMode.SCORE_NUMBER -> {
                val label = score?.toString() ?: "--"
                paint.textAlign = Paint.Align.CENTER
                paint.typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
                paint.fontFeatureSettings = "tnum"
                paint.textSize = if (label.length >= 3) 56f else 70f
                val fm = paint.fontMetrics
                val y = size / 2f - (fm.ascent + fm.descent) / 2f
                canvas.drawText(label, size / 2f, y, paint)
            }
            StatusBarIconMode.VERDICT_BADGE -> {
                paint.style = Paint.Style.STROKE
                paint.strokeWidth = 7f
                canvas.drawRoundRect(10f, 18f, 86f, 78f, 18f, 18f, paint)
                paint.style = Paint.Style.FILL
                paint.textAlign = Paint.Align.CENTER
                paint.typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
                paint.fontFeatureSettings = "tnum"
                paint.textSize = 40f
                val text = score?.toString() ?: verdict.take(2)
                val fm = paint.fontMetrics
                val y = size / 2f - (fm.ascent + fm.descent) / 2f
                canvas.drawText(text, size / 2f, y, paint)
            }
            StatusBarIconMode.PULSE_ICON -> {
                paint.style = Paint.Style.STROKE
                paint.strokeWidth = 8f
                canvas.drawCircle(48f, 48f, 32f, paint)
                paint.style = Paint.Style.FILL
                canvas.drawCircle(48f, 48f, 13f, paint)
            }
        }
        return bmp
    }
}
