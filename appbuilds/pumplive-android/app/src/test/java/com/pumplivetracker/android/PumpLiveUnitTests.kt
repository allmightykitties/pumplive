package com.pumplivetracker.android

import com.pumplivetracker.android.data.model.Formatters
import com.pumplivetracker.android.data.model.WidgetSummary
import com.pumplivetracker.android.data.repo.AlertEvaluator
import com.pumplivetracker.android.data.store.AppPreferences
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PumpLiveUnitTests {
    private val json = Json {
        ignoreUnknownKeys = true
        coerceInputValues = true
    }

    private fun samplePayload(
        score: Int = 68,
        verdict: String = "CAUTION",
        solPrice: String = "57.82",
        state: String = "upcoming",
        includeShape: Boolean = true,
        breakoutsJson: String = """
            [{"mint":"m1","ticker":"$$SANTA","name":"Santa","ageMin":12,"mcapUsd":14000,"volUsd":52000,"estFeesUsd":156,"graduated":false,"isLive":true}]
        """.trimIndent(),
        rivalsJson: String = "[]"
    ): String {
        val shapeBlock = if (includeShape) {
            val scores = (0 until 24).joinToString(",") { "${20 + it * 3}" }
            val grades = (0 until 24).joinToString(",") { "\"B\"" }
            """
            ,"hourlyShape": {
              "currentHourLocal": 10,
              "peakHourLocal": 22,
              "nextHourLocal": 11,
              "scores": [$scores],
              "grades": [$grades]
            }
            """.trimIndent()
        } else {
            ""
        }
        return """
        {
          "schemaVersion": 1,
          "generatedAt": "2026-12-05T06:50:00.000Z",
          "dashboardUrl": "https://pumplive.dorkstargames.com/",
          "feed": { "status": "healthy", "lastSyncAgoSec": 8 },
          "readiness": {
            "score": $score,
            "verdict": "$verdict",
            "trend": "warming",
            "takeaway": "Volume rising into window.",
            "signals": {
              "freshSurvival": { "status": "warn", "valueText": "3/12 >$5K", "score": 16, "max": 30 },
              "liveVol": { "status": "ok", "valueText": "$59.3K vs $38.3K (+55%)", "score": 22, "max": 25 },
              "macroSol": { "status": "bad", "valueText": "SOL -13.5% · F&G 9", "score": 1, "max": 25 },
              "crowding": { "status": "ok", "valueText": "11 active / 24 live", "score": 20, "max": 20 }
            }
          },
          "macro": {
            "solPriceUsd": $solPrice,
            "solChange24hPct": -13.5,
            "fearGreed": 9,
            "liveStreams": 24,
            "activeStreams": 11,
            "live1hVolUsd": 59300
          },
          "windows": {
            "tz": "Asia/Dubai",
            "dayMode": "all-days",
            "nextUp": {
              "hourLabel": "11:00 AM",
              "grade": "A",
              "score": 72,
              "state": "$state",
              "startsAt": "2026-12-05T07:00:00.000Z",
              "endsAt": "2026-12-05T08:00:00.000Z",
              "minutesUntilStart": 10,
              "minutesRemaining": ${if (state == "active") "40" else "null"},
              "leadInDeltaPct": 18,
              "launchesLast60m": 5
            },
            "peakToday": {
              "hourLabel": "10:00 PM",
              "grade": "A+",
              "score": 95,
              "startsAt": "2026-12-05T18:00:00.000Z",
              "minutesUntilStart": 670
            }
          }
          $shapeBlock
          ,"hotBreakouts": $breakoutsJson
          ,"activeRivals": $rivalsJson
        }
        """.trimIndent()
    }

    @Test
    fun decodeFullAndNullablePayloads() {
        val full = json.decodeFromString(WidgetSummary.serializer(), samplePayload())
        assertEquals(68, full.readiness.score)
        assertEquals(24, full.hourlyShape?.scores?.size)
        assertEquals(1, full.hotBreakouts.size)
        assertTrue(full.activeRivals.isEmpty())

        val partial = json.decodeFromString(
            WidgetSummary.serializer(),
            samplePayload(solPrice = "null", state = "active", includeShape = false, breakoutsJson = "[]")
        )
        assertNull(partial.macro.solPriceUsd)
        assertNull(partial.hourlyShape)
        assertEquals("active", partial.windows.nextUp?.state)
        assertEquals(40, partial.windows.nextUp?.minutesRemaining)
        assertTrue(partial.hotBreakouts.isEmpty())
    }

    @Test
    fun formattingAndWaveScaling() {
        assertEquals("\$SANTA", Formatters.sanitizeTicker("$$SANTA"))
        assertEquals("\$DEGEN", Formatters.sanitizeTicker("DEGEN"))
        assertEquals("\$57.82", Formatters.formatSolPrice(57.82))
        assertNull(Formatters.formatSolPrice(null))
        assertEquals("-13.5%", Formatters.formatSolChange(-13.5))
        assertEquals("+2.9%", Formatters.formatSolChange(2.9))

        assertEquals("11:00 AM", Formatters.formatWindowHour("2026-12-05T07:00:00.000Z", "11:00 AM", "Asia/Dubai", use24Hour = false))
        assertEquals("11:00", Formatters.formatWindowHour("2026-12-05T07:00:00.000Z", "11:00 AM", "Asia/Dubai", use24Hour = true))

        val scores = listOf(45, 80, 60)
        val low = Formatters.scaleWaveBarFraction(45, scores)
        val high = Formatters.scaleWaveBarFraction(80, scores)
        assertTrue(high > low)
        assertEquals(1.0f, high, 0.001f)
    }

    @Test
    fun alertCooldownAndWindowDeduplication() {
        val summary = json.decodeFromString(WidgetSummary.serializer(), samplePayload(score = 72))
        val t0 = Formatters.parseIsoEpochMs("2026-12-05T06:50:00.000Z")!!
        val prefs0 = AppPreferences(
            scoreAlertEnabled = true,
            scoreAlertThreshold = 65,
            preWindowAlertEnabled = true
        )

        val (alerts1, updates1) = AlertEvaluator.evaluate(summary, prefs0, nowMs = t0)
        assertEquals(2, alerts1.size)

        // 5 minutes later: both suppressed
        val prefsAfter5m = prefs0.copy(
            lastScoreAlertEpochMs = updates1.scoreAlertMs!!,
            lastAlertedWindowStart = updates1.windowStart
        )
        val (alerts2, _) = AlertEvaluator.evaluate(summary, prefsAfter5m, nowMs = t0 + 5 * 60_000L)
        assertTrue(alerts2.isEmpty())

        // 61 minutes later: score alert fires again, same window remains deduped
        val (alerts3, _) = AlertEvaluator.evaluate(summary, prefsAfter5m, nowMs = t0 + 61 * 60_000L)
        assertEquals(1, alerts3.size)
        assertEquals(2001, alerts3[0].id)
    }
}
