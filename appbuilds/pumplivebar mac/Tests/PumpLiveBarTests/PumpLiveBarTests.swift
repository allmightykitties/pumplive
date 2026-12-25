import XCTest
@testable import PumpLiveBar

final class PumpLiveBarTests: XCTestCase {
    private func makeSampleJSON(
        feedStatus: String = "healthy",
        lastSyncAgoSec: String = "12",
        score: Int = 68,
        verdict: String = "CAUTION",
        nextUpJson: String? = """
        {
          "hourLabel": "7:00 PM",
          "grade": "A",
          "score": 71,
          "state": "upcoming",
          "startsAt": "2026-12-05T15:00:00.000Z",
          "endsAt": "2026-12-05T16:00:00.000Z",
          "minutesUntilStart": 42,
          "minutesRemaining": null,
          "leadInDeltaPct": 18,
          "launchesLast60m": 5
        }
        """,
        breakoutsJson: String = """
        [
          {
            "mint": "mint123",
            "ticker": "$DEGENMAS",
            "name": "Degenmas",
            "ageMin": 28,
            "mcapUsd": 24400,
            "volUsd": 81600,
            "estFeesUsd": 245,
            "graduated": false,
            "isLive": true
          }
        ]
        """,
        rivalsJson: String = "[]"
    ) -> Data {
        let str = """
        {
          "schemaVersion": 1,
          "generatedAt": "2026-12-05T14:18:00.000Z",
          "dashboardUrl": "https://pumplive.dorkstargames.com/",
          "feed": {
            "status": "\(feedStatus)",
            "lastSyncAgoSec": \(lastSyncAgoSec)
          },
          "readiness": {
            "score": \(score),
            "verdict": "\(verdict)",
            "trend": "warming",
            "takeaway": "Volume rising into 7:00 PM window; watch fresh survival.",
            "signals": {
              "freshSurvival": { "status": "warn", "valueText": "3/12 >$5K", "score": 16, "max": 30 },
              "liveVol": { "status": "ok", "valueText": "$59.3K vs $38.3K (+55%)", "score": 22, "max": 25 },
              "macroSol": { "status": "ok", "valueText": "SOL +2.9% · F&G 28", "score": 16, "max": 25 },
              "crowding": { "status": "ok", "valueText": "11 active / 24 live", "score": 14, "max": 20 }
            }
          },
          "macro": {
            "solPriceUsd": 142.5,
            "solChange24hPct": 2.9,
            "fearGreed": 28,
            "liveStreams": 24,
            "activeStreams": 11,
            "live1hVolUsd": 59300
          },
          "windows": {
            "tz": "Asia/Dubai",
            "dayMode": "day-aware",
            "nextUp": \(nextUpJson ?? "null"),
            "peakToday": {
              "hourLabel": "10:00 PM",
              "grade": "A+",
              "score": 95,
              "startsAt": "2026-12-05T18:00:00.000Z",
              "minutesUntilStart": 222
            }
          },
          "hotBreakouts": \(breakoutsJson),
          "activeRivals": \(rivalsJson)
        }
        """
        return Data(str.utf8)
    }

    func testDecodeUpcomingAndNullableFields() throws {
        let data = makeSampleJSON(lastSyncAgoSec: "null", nextUpJson: nil, breakoutsJson: "[]", rivalsJson: "[]")
        let decoded = try JSONDecoder().decode(WidgetSummary.self, from: data)
        XCTAssertEqual(decoded.schemaVersion, 1)
        XCTAssertNil(decoded.feed.lastSyncAgoSec)
        XCTAssertNil(decoded.windows.nextUp)
        XCTAssertTrue(decoded.hotBreakouts.isEmpty)
        XCTAssertTrue(decoded.activeRivals.isEmpty)
        XCTAssertEqual(decoded.readiness.score, 68)
    }

    func testDecodeActiveWindow() throws {
        let activeJson = """
        {
          "hourLabel": "7:00 PM",
          "grade": "A+",
          "score": 84,
          "state": "active",
          "startsAt": "2026-12-05T15:00:00.000Z",
          "endsAt": "2026-12-05T16:00:00.000Z",
          "minutesUntilStart": 0,
          "minutesRemaining": 39,
          "leadInDeltaPct": 24,
          "launchesLast60m": 7
        }
        """
        let decoded = try JSONDecoder().decode(WidgetSummary.self, from: makeSampleJSON(nextUpJson: activeJson))
        XCTAssertEqual(decoded.windows.nextUp?.state, "active")
        XCTAssertEqual(decoded.windows.nextUp?.minutesRemaining, 39)
        XCTAssertEqual(decoded.hotBreakouts.first?.ticker, "$DEGENMAS")
        XCTAssertNil(decoded.hourlyShape)
    }

    func testDecodeHourlyShapeWhenPresent() throws {
        let scores = (0..<24).map { String($0 * 4) }.joined(separator: ",")
        let grades = (0..<24).map { _ in "\"B\"" }.joined(separator: ",")
        let json = """
        {
          "schemaVersion": 1,
          "generatedAt": "2026-12-05T14:18:00.000Z",
          "dashboardUrl": "https://pumplive.dorkstargames.com/",
          "feed": { "status": "healthy", "lastSyncAgoSec": 5 },
          "readiness": {
            "score": 70, "verdict": "CAUTION", "trend": "flat", "takeaway": "Ok",
            "signals": {
              "freshSurvival": { "status": "ok", "valueText": "2/4", "score": 20, "max": 30 },
              "liveVol": { "status": "ok", "valueText": "$10K", "score": 20, "max": 25 },
              "macroSol": { "status": "warn", "valueText": "SOL 0%", "score": 15, "max": 25 },
              "crowding": { "status": "ok", "valueText": "10/20", "score": 15, "max": 20 }
            }
          },
          "macro": { "solPriceUsd": 140, "solChange24hPct": 0, "fearGreed": 50, "liveStreams": 20, "activeStreams": 10, "live1hVolUsd": 10000 },
          "windows": { "tz": "Asia/Dubai", "dayMode": "all-days", "nextUp": null, "peakToday": null },
          "hourlyShape": {
            "currentHourLocal": 10,
            "peakHourLocal": 22,
            "nextHourLocal": 11,
            "scores": [\(scores)],
            "grades": [\(grades)]
          },
          "hotBreakouts": [],
          "activeRivals": []
        }
        """
        let decoded = try JSONDecoder().decode(WidgetSummary.self, from: Data(json.utf8))
        XCTAssertEqual(decoded.hourlyShape?.currentHourLocal, 10)
        XCTAssertEqual(decoded.hourlyShape?.peakHourLocal, 22)
        XCTAssertEqual(decoded.hourlyShape?.nextHourLocal, 11)
        XCTAssertEqual(decoded.hourlyShape?.scores.count, 24)
        XCTAssertEqual(decoded.hourlyShape?.grades.count, 24)
    }

    func testMenuBarFormattingModesAndStates() throws {
        let decoded = try JSONDecoder().decode(WidgetSummary.self, from: makeSampleJSON(score: 78, verdict: "SAFE"))
        let now = Formatters.parseISO("2026-12-05T14:18:00.000Z")!

        // Legacy UserDefaults migration
        XCTAssertEqual(MenuBarStyle(fromSaved: "splitBadge"), .obsidianIsland)
        XCTAssertEqual(MenuBarStyle(fromSaved: "vividPill"), .fusedSplit)
        XCTAssertEqual(MenuBarStyle(fromSaved: "miniGauge"), .cockpitDial)
        XCTAssertEqual(MenuBarStyle(fromSaved: "microWave"), .neonRadar)
        XCTAssertEqual(MenuBarStyle(fromSaved: "stackedPro"), .proTicker)
        XCTAssertEqual(MenuBarStyle(fromSaved: "stealthMinimal"), .nativeGlass)

        let nativeGlass = MenuBarFormatter.build(
            summary: decoded,
            connectionStatus: .connected,
            style: .nativeGlass,
            extraStat: .none,
            now: now
        )
        XCTAssertEqual(nativeGlass.tone, .emerald)
        XCTAssertEqual(nativeGlass.text, "78 / 42:00")

        let island = MenuBarFormatter.build(
            summary: decoded,
            connectionStatus: .connected,
            style: .obsidianIsland,
            extraStat: .none,
            now: now
        )
        XCTAssertEqual(island.style, .obsidianIsland)
        XCTAssertEqual(island.text, "78 · 42:00")

        let fused = MenuBarFormatter.build(
            summary: decoded,
            connectionStatus: .connected,
            style: .fusedSplit,
            extraStat: .solPrice,
            now: now
        )
        XCTAssertEqual(fused.style, .fusedSplit)
        XCTAssertEqual(fused.text, "78 · 42:00 · SOL $142.50")

        let dial = MenuBarFormatter.build(
            summary: decoded,
            connectionStatus: .connected,
            style: .cockpitDial,
            extraStat: .live1hVol,
            now: now
        )
        XCTAssertEqual(dial.style, .cockpitDial)
        XCTAssertEqual(dial.text, "78 · 42:00 · 1H $59K")

        let proTicker = MenuBarFormatter.build(
            summary: decoded,
            connectionStatus: .connected,
            style: .proTicker,
            extraStat: .none,
            now: now
        )
        XCTAssertEqual(proTicker.style, .proTicker)
        XCTAssertEqual(proTicker.solPriceText, "$142.50")
        XCTAssertEqual(proTicker.trendArrow, "↗")
        XCTAssertEqual(proTicker.text, "SAFE 78 ↗ · 42:00 · SOL $142.50")

        let proTickerPct = MenuBarFormatter.build(
            summary: decoded,
            connectionStatus: .connected,
            style: .proTicker,
            extraStat: .solChange24h,
            now: now
        )
        XCTAssertTrue(proTickerPct.preferSolPercent)
        XCTAssertEqual(proTickerPct.text, "SAFE 78 ↗ · 42:00 · SOL +2.9%")

        // Neon Radar falls back to Obsidian Island when hourlyShape is nil
        let radarFallback = MenuBarFormatter.build(
            summary: decoded,
            connectionStatus: .connected,
            style: .neonRadar,
            extraStat: .solChange24h,
            now: now
        )
        XCTAssertEqual(radarFallback.style, .obsidianIsland)
        XCTAssertEqual(radarFallback.text, "78 · 42:00 · SOL +2.9%")

        // Neon Radar with 24h hourlyShape populates 8 bars
        let scores = (0..<24).map { String($0 * 4) }.joined(separator: ",")
        let grades = (0..<24).map { _ in "\"B\"" }.joined(separator: ",")
        let withShapeJson = """
        {
          "schemaVersion": 1, "generatedAt": "2026-12-05T14:18:00.000Z", "dashboardUrl": "https://pumplive.dorkstargames.com/",
          "feed": { "status": "healthy", "lastSyncAgoSec": 5 },
          "readiness": { "score": 34, "verdict": "WAIT", "trend": "flat", "takeaway": "Wait",
            "signals": {
              "freshSurvival": { "status": "bad", "valueText": "0/3", "score": 5, "max": 30 },
              "liveVol": { "status": "bad", "valueText": "$1K", "score": 8, "max": 25 },
              "macroSol": { "status": "bad", "valueText": "SOL -14%", "score": 1, "max": 25 },
              "crowding": { "status": "ok", "valueText": "10/20", "score": 20, "max": 20 }
            }
          },
          "macro": { "solPriceUsd": null, "solChange24hPct": null, "fearGreed": 9, "liveStreams": 20, "activeStreams": 10, "live1hVolUsd": 1000 },
          "windows": { "tz": "Asia/Dubai", "dayMode": "all-days", "nextUp": { "hourLabel": "7:00 PM", "grade": "A", "score": 71, "state": "upcoming", "startsAt": "2026-12-05T15:00:00.000Z", "endsAt": "2026-12-05T16:00:00.000Z", "minutesUntilStart": 42, "minutesRemaining": null, "leadInDeltaPct": 0, "launchesLast60m": 0 }, "peakToday": null },
          "hourlyShape": { "currentHourLocal": 10, "peakHourLocal": 22, "nextHourLocal": 11, "scores": [\(scores)], "grades": [\(grades)] },
          "hotBreakouts": [], "activeRivals": []
        }
        """
        let withShape = try JSONDecoder().decode(WidgetSummary.self, from: Data(withShapeJson.utf8))
        let neonRadar = MenuBarFormatter.build(summary: withShape, connectionStatus: .connected, style: .neonRadar, extraStat: .none, now: now)
        XCTAssertEqual(neonRadar.style, .neonRadar)
        XCTAssertEqual(neonRadar.microWaveBars.count, 8)

        // Pro Ticker without SOL price omits cleanly
        let proTickerNoSol = MenuBarFormatter.build(summary: withShape, connectionStatus: .connected, style: .proTicker, extraStat: .none, now: now)
        XCTAssertNil(proTickerNoSol.solPriceText)
        XCTAssertEqual(proTickerNoSol.text, "WAIT 34 → · 42:00")

        let stalledSummary = try JSONDecoder().decode(WidgetSummary.self, from: makeSampleJSON(feedStatus: "stalled"))
        let stalled = MenuBarFormatter.build(
            summary: stalledSummary,
            connectionStatus: .connected,
            style: .obsidianIsland,
            extraStat: .live1hVol,
            now: now
        )
        XCTAssertEqual(stalled.tone, .amber)
        XCTAssertEqual(stalled.text, "-- · Delayed")

        let offline = MenuBarFormatter.build(
            summary: nil,
            connectionStatus: .offline("Timeout"),
            style: .obsidianIsland,
            extraStat: .live1hVol,
            now: now
        )
        XCTAssertEqual(offline.tone, .gray)
        XCTAssertEqual(offline.text, "-- · Offline")

        let unauth = MenuBarFormatter.build(
            summary: nil,
            connectionStatus: .unauthorized,
            style: .obsidianIsland,
            extraStat: .live1hVol,
            now: now
        )
        XCTAssertEqual(unauth.tone, .gray)
        XCTAssertEqual(unauth.text, "-- · Auth")
    }

    func testAlertCooldownAndWindowDeduplication() throws {
        let evaluator = AlertEvaluator(scoreCooldownSec: 3600)
        let upcomingSoon = """
        {
          "hourLabel": "7:00 PM",
          "grade": "A+",
          "score": 88,
          "state": "upcoming",
          "startsAt": "2026-12-05T15:00:00.000Z",
          "endsAt": "2026-12-05T16:00:00.000Z",
          "minutesUntilStart": 10,
          "minutesRemaining": null,
          "leadInDeltaPct": 20,
          "launchesLast60m": 4
        }
        """
        let summary = try JSONDecoder().decode(WidgetSummary.self, from: makeSampleJSON(score: 72, verdict: "CAUTION", nextUpJson: upcomingSoon))
        let t0 = Formatters.parseISO("2026-12-05T14:50:00.000Z")!

        // First evaluation: fires both score alert and pre-window alert
        let first = evaluator.evaluate(summary: summary, alertsEnabled: true, scoreThreshold: 65, now: t0)
        XCTAssertEqual(first.count, 2)

        // 5 minutes later: both suppressed by cooldown / deduplication
        let t5m = t0.addingTimeInterval(300)
        let second = evaluator.evaluate(summary: summary, alertsEnabled: true, scoreThreshold: 65, now: t5m)
        XCTAssertTrue(second.isEmpty)

        // 61 minutes later: score alert fires again, same window remains deduped
        let t61m = t0.addingTimeInterval(3660)
        let third = evaluator.evaluate(summary: summary, alertsEnabled: true, scoreThreshold: 65, now: t61m)
        XCTAssertEqual(third.count, 1)
        XCTAssertTrue(third[0].id.hasPrefix("score-"))
    }
}
