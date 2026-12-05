package com.pumplivetracker.android.widget

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Shader
import com.pumplivetracker.android.data.model.Formatters
import com.pumplivetracker.android.data.model.HourlyShape

object HourlyShapeBitmapRenderer {
    fun render(shape: HourlyShape, widthPx: Int = 640, heightPx: Int = 96): Bitmap {
        val bmp = Bitmap.createBitmap(widthPx, heightPx, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        val scores = shape.scores
        val grades = shape.grades
        if (scores.size != 24 || grades.size != 24) return bmp

        val barCount = 24
        val gap = 5f
        val barWidth = (widthPx - gap * (barCount - 1)) / barCount
        val bottomPad = 14f
        val maxBarH = heightPx - bottomPad - 4f

        val barPaint = Paint(Paint.ANTI_ALIAS_FLAG)
        val outlinePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = 3f
            color = Color.parseColor("#FBBF24")
        }
        val dotPaint = Paint(Paint.ANTI_ALIAS_FLAG)

        for (i in 0 until barCount) {
            val sc = scores[i]
            val gr = grades[i]
            val isNow = i == shape.currentHourLocal
            val isPeak = i == shape.peakHourLocal
            val isNext = i == shape.nextHourLocal

            val left = i * (barWidth + gap)
            val right = left + barWidth
            val bottom = heightPx - bottomPad

            if (sc != null) {
                val frac = Formatters.scaleWaveBarFraction(sc, scores)
                val barH = (maxBarH * frac).coerceAtLeast(8f)
                val top = bottom - barH
                val topColor = when {
                    isPeak -> Color.parseColor("#34D399")
                    isNext -> Color.parseColor("#38BDF8")
                    gr.startsWith("A") -> Color.parseColor("#10B981")
                    gr == "B" -> Color.parseColor("#38BDF8")
                    gr == "C" -> Color.parseColor("#F59E0B")
                    else -> Color.parseColor("#EF4444")
                }
                val botColor = Color.argb(120, Color.red(topColor), Color.green(topColor), Color.blue(topColor))
                barPaint.shader = LinearGradient(left, top, left, bottom, topColor, botColor, Shader.TileMode.CLAMP)
                canvas.drawRoundRect(RectF(left, top, right, bottom), 4f, 4f, barPaint)
                if (isNow) {
                    canvas.drawRoundRect(RectF(left, top, right, bottom), 4f, 4f, outlinePaint)
                }
            } else {
                barPaint.shader = null
                barPaint.color = Color.argb(50, 148, 163, 184)
                canvas.drawRoundRect(RectF(left, bottom - 4f, right, bottom), 2f, 2f, barPaint)
            }

            if (isNow || isPeak || isNext) {
                dotPaint.color = when {
                    isNow -> Color.parseColor("#FBBF24")
                    isNext -> Color.parseColor("#38BDF8")
                    else -> Color.parseColor("#34D399")
                }
                canvas.drawCircle((left + right) / 2f, heightPx - 6f, 4f, dotPaint)
            }
        }
        return bmp
    }
}
