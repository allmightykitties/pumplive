import Foundation
import UserNotifications

public struct AlertPayload: Equatable, Sendable {
    public let id: String
    public let title: String
    public let body: String
}

public final class AlertEvaluator: @unchecked Sendable {
    private var lastScoreAlertAt: Date?
    private var alertedWindowStarts: Set<String> = []
    private let scoreCooldownSec: TimeInterval

    public init(scoreCooldownSec: TimeInterval = 3600) {
        self.scoreCooldownSec = scoreCooldownSec
    }

    public func evaluate(
        summary: WidgetSummary,
        alertsEnabled: Bool,
        scoreThreshold: Int,
        preWindowEnabled: Bool = true,
        now: Date = Date()
    ) -> [AlertPayload] {
        guard alertsEnabled else { return [] }
        var fired: [AlertPayload] = []

        // Alert 1: Readiness Score Threshold (60m cooldown)
        if summary.readiness.score >= scoreThreshold {
            let cooldownElapsed = lastScoreAlertAt.map { now.timeIntervalSince($0) >= scoreCooldownSec } ?? true
            if cooldownElapsed {
                lastScoreAlertAt = now
                fired.append(AlertPayload(
                    id: "score-\(Int(now.timeIntervalSince1970))",
                    title: "PumpLive Readiness \(summary.readiness.score)/100 (\(summary.readiness.verdict))",
                    body: summary.readiness.takeaway
                ))
            }
        }

        // Alert 2: Pre-Window Warning (A or A+ window <= 15m before start, deduped per startsAt)
        if preWindowEnabled,
           let nextUp = summary.windows.nextUp,
           nextUp.state == "upcoming",
           (nextUp.grade == "A" || nextUp.grade == "A+"),
           !alertedWindowStarts.contains(nextUp.startsAt) {
            let minsUntil: Int? = {
                if let start = Formatters.parseISO(nextUp.startsAt) {
                    return max(0, Int(ceil(start.timeIntervalSince(now) / 60.0)))
                }
                return nextUp.minutesUntilStart
            }()
            if let minsUntil, minsUntil <= 15 {
                alertedWindowStarts.insert(nextUp.startsAt)
                if alertedWindowStarts.count > 48 {
                    alertedWindowStarts.removeAll()
                    alertedWindowStarts.insert(nextUp.startsAt)
                }
                fired.append(AlertPayload(
                    id: "window-\(nextUp.startsAt)",
                    title: "\(nextUp.grade) Launch Window in \(minsUntil)m (\(nextUp.hourLabel))",
                    body: "Score \(nextUp.score)/100 · Readiness \(summary.readiness.score)/100"
                ))
            }
        }

        return fired
    }

    public func resetForTesting() {
        lastScoreAlertAt = nil
        alertedWindowStarts.removeAll()
    }
}

@MainActor
public final class AlertManager {
    private let evaluator = AlertEvaluator()

    public init() {}

    public func requestAuthorizationIfNeeded() async -> Bool {
        guard Bundle.main.bundleIdentifier != nil else { return false }
        let center = UNUserNotificationCenter.current()
        let settings = await center.notificationSettings()
        switch settings.authorizationStatus {
        case .authorized, .provisional:
            return true
        case .notDetermined:
            do {
                return try await center.requestAuthorization(options: [.alert, .sound])
            } catch {
                return false
            }
        default:
            return false
        }
    }

    public func processSummary(
        _ summary: WidgetSummary,
        alertsEnabled: Bool,
        scoreThreshold: Int,
        preWindowEnabled: Bool = true,
        soundEnabled: Bool,
        now: Date = Date()
    ) async {
        let payloads = evaluator.evaluate(
            summary: summary,
            alertsEnabled: alertsEnabled,
            scoreThreshold: scoreThreshold,
            preWindowEnabled: preWindowEnabled,
            now: now
        )
        guard !payloads.isEmpty, Bundle.main.bundleIdentifier != nil else { return }

        let center = UNUserNotificationCenter.current()
        for item in payloads {
            let content = UNMutableNotificationContent()
            content.title = item.title
            content.body = item.body
            if soundEnabled {
                content.sound = .default
            }
            let req = UNNotificationRequest(identifier: item.id, content: content, trigger: nil)
            try? await center.add(req)
        }
    }
}
