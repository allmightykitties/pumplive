import Foundation

public struct WidgetSummary: Codable, Sendable, Equatable {
    public let schemaVersion: Int
    public let generatedAt: String
    public let dashboardUrl: String
    public let feed: FeedInfo
    public let readiness: ReadinessInfo
    public let macro: MacroInfo
    public let windows: WindowsInfo
    public let hourlyShape: HourlyShape?
    public let hotBreakouts: [HotBreakoutItem]
    public let activeRivals: [ActiveRivalItem]
}

public struct HourlyShape: Codable, Sendable, Equatable {
    public let currentHourLocal: Int
    public let peakHourLocal: Int?
    public let nextHourLocal: Int?
    public let scores: [Int?]
    public let grades: [String]
}

public struct FeedInfo: Codable, Sendable, Equatable {
    public let status: String
    public let lastSyncAgoSec: Int?
}

public struct ReadinessInfo: Codable, Sendable, Equatable {
    public let score: Int
    public let verdict: String
    public let trend: String
    public let takeaway: String
    public let signals: ReadinessSignals
}

public struct ReadinessSignals: Codable, Sendable, Equatable {
    public let freshSurvival: SignalMetric
    public let liveVol: SignalMetric
    public let macroSol: SignalMetric
    public let crowding: SignalMetric
}

public struct SignalMetric: Codable, Sendable, Equatable {
    public let status: String
    public let valueText: String
    public let score: Int
    public let max: Int
}

public struct MacroInfo: Codable, Sendable, Equatable {
    public let solPriceUsd: Double?
    public let solChange24hPct: Double?
    public let fearGreed: Int?
    public let liveStreams: Int
    public let activeStreams: Int
    public let live1hVolUsd: Double
}

public struct WindowsInfo: Codable, Sendable, Equatable {
    public let tz: String
    public let dayMode: String
    public let nextUp: NextWindowInfo?
    public let peakToday: PeakWindowInfo?
}

public struct NextWindowInfo: Codable, Sendable, Equatable {
    public let hourLabel: String
    public let grade: String
    public let score: Int
    public let state: String
    public let startsAt: String
    public let endsAt: String
    public let minutesUntilStart: Int?
    public let minutesRemaining: Int?
    public let leadInDeltaPct: Int?
    public let launchesLast60m: Int?
}

public struct PeakWindowInfo: Codable, Sendable, Equatable {
    public let hourLabel: String
    public let grade: String
    public let score: Int
    public let startsAt: String
    public let minutesUntilStart: Int?
}

public struct HotBreakoutItem: Codable, Sendable, Equatable, Identifiable {
    public let mint: String
    public let ticker: String
    public let name: String
    public let ageMin: Int
    public let mcapUsd: Double
    public let volUsd: Double
    public let estFeesUsd: Double
    public let graduated: Bool
    public let isLive: Bool

    public var id: String { mint }
}

public struct ActiveRivalItem: Codable, Sendable, Equatable, Identifiable {
    public let mint: String
    public let ticker: String
    public let name: String
    public let viewers: Int
    public let volUsd: Double
    public let ageMin: Int
    public let category: String

    public var id: String { mint }
}

// MARK: - User Preferences & Display Enums

public enum MenuBarStyle: String, CaseIterable, Identifiable, Sendable {
    case obsidianIsland
    case fusedSplit
    case cockpitDial
    case neonRadar
    case proTicker
    case nativeGlass

    public var id: String { rawValue }
    public var title: String {
        switch self {
        case .obsidianIsland: return "Obsidian Island"
        case .fusedSplit: return "Fused Split"
        case .cockpitDial: return "Cockpit Dial"
        case .neonRadar: return "Neon Radar"
        case .proTicker: return "Pro Ticker"
        case .nativeGlass: return "Native Glass"
        }
    }

    public init(fromSaved raw: String) {
        if let exact = MenuBarStyle(rawValue: raw) {
            self = exact
            return
        }
        switch raw {
        case "vividPill": self = .fusedSplit
        case "miniGauge": self = .cockpitDial
        case "microWave": self = .neonRadar
        case "stackedPro": self = .proTicker
        case "stealthMinimal": self = .nativeGlass
        default: self = .obsidianIsland
        }
    }
}

public enum ExtraTickerStat: String, CaseIterable, Identifiable, Sendable {
    case none
    case solPrice
    case solChange24h
    case live1hVol
    case activeStreams

    public var id: String { rawValue }
    public var title: String {
        switch self {
        case .none: return "None"
        case .solPrice: return "SOL Price"
        case .solChange24h: return "SOL %"
        case .live1hVol: return "Live 1H Vol"
        case .activeStreams: return "Active Streams"
        }
    }
}

public enum DayModeOption: String, CaseIterable, Identifiable, Sendable {
    case dayAware = "day-aware"
    case allDays = "all-days"

    public var id: String { rawValue }
    public var title: String {
        switch self {
        case .dayAware: return "Day-Aware"
        case .allDays: return "All-Days"
        }
    }
}

public enum StrategyOption: String, CaseIterable, Identifiable, Sendable {
    case balanced
    case volume
    case graduation
    case lowDilution = "low-dilution"

    public var id: String { rawValue }
    public var title: String {
        switch self {
        case .balanced: return "Balanced"
        case .volume: return "Volume"
        case .graduation: return "Graduation"
        case .lowDilution: return "Low Dilution"
        }
    }
}

public enum AppearanceMode: String, CaseIterable, Identifiable, Sendable {
    case system
    case dark
    case light

    public var id: String { rawValue }
    public var title: String {
        switch self {
        case .system: return "System"
        case .dark: return "Dark"
        case .light: return "Light"
        }
    }
}

public enum TimezoneOption: String, CaseIterable, Identifiable, Sendable {
    case dubai = "Asia/Dubai"
    case systemLocal = "SYSTEM_LOCAL"
    case utc = "UTC"
    case newYork = "America/New_York"
    case london = "Europe/London"
    case singapore = "Asia/Singapore"

    public var id: String { rawValue }
    public var title: String {
        switch self {
        case .dubai: return "Dubai (UTC+4)"
        case .systemLocal: return "System Local"
        case .utc: return "UTC"
        case .newYork: return "New York"
        case .london: return "London"
        case .singapore: return "Singapore"
        }
    }

    public var ianaIdentifier: String {
        switch self {
        case .systemLocal: return TimeZone.current.identifier
        default: return rawValue
        }
    }
}

public enum PollIntervalOption: Int, CaseIterable, Identifiable, Sendable {
    case sec30 = 30
    case sec60 = 60
    case sec120 = 120

    public var id: Int { rawValue }
    public var title: String {
        switch self {
        case .sec30: return "30s"
        case .sec60: return "60s"
        case .sec120: return "2m"
        }
    }
}

public enum PulseTab: String, CaseIterable, Identifiable, Sendable {
    case breakouts
    case rivals

    public var id: String { rawValue }
}

public enum ConnectionStatus: Equatable, Sendable {
    case idle
    case loading
    case connected
    case unauthorized
    case rateLimited(retryAfterSec: Int?)
    case offline(String)
}

public enum SemanticTone: Equatable, Sendable {
    case emerald
    case amber
    case crimson
    case gray
}

// MARK: - Pure Formatters & Menu Bar Presentation Logic

public enum Formatters {
    public static func parseISO(_ iso: String) -> Date? {
        if let d = try? Date(iso, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)) {
            return d
        }
        return try? Date(iso, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: false))
    }

    public static func shortUsd(_ value: Double) -> String {
        if value >= 1_000_000 {
            return String(format: "$%.2fM", value / 1_000_000)
        }
        if value >= 1_000 {
            return String(format: "$%.1fK", value / 1_000)
        }
        return "$\(Int(value.rounded()))"
    }

    public static func compactMenuUsd(_ value: Double) -> String {
        if value >= 1_000_000 {
            return String(format: "$%.1fM", value / 1_000_000)
        }
        if value >= 1_000 {
            return "$\(Int((value / 1_000).rounded()))K"
        }
        return "$\(Int(value.rounded()))"
    }

    public static func windowHourLabel(iso: String, fallback: String, tzIdentifier: String, use24Hour: Bool) -> String {
        guard let date = parseISO(iso) else { return fallback }
        let df = DateFormatter()
        df.locale = Locale(identifier: "en_US_POSIX")
        df.timeZone = TimeZone(identifier: tzIdentifier) ?? TimeZone(identifier: "Asia/Dubai")
        df.dateFormat = use24Hour ? "HH:00" : "h:00 a"
        return df.string(from: date)
    }

    public static func countdownString(secondsRemaining: Int) -> String {
        let clamped = max(0, secondsRemaining)
        if clamped < 3600 {
            let m = clamped / 60
            let s = clamped % 60
            return String(format: "%d:%02d", m, s)
        }
        let h = clamped / 3600
        let m = (clamped % 3600) / 60
        return "\(h)h \(m)m"
    }

    public static func compactCountdownMenu(secondsUntilStart: Int, isActive: Bool, secondsRemainingInActive: Int?) -> String {
        if isActive {
            let remMin = max(0, (secondsRemainingInActive ?? 0) / 60)
            return "LIVE \(remMin)m"
        }
        let clamped = max(0, secondsUntilStart)
        if clamped < 3600 {
            let m = clamped / 60
            let s = clamped % 60
            return String(format: "%d:%02d", m, s)
        }
        let h = clamped / 3600
        let m = (clamped % 3600) / 60
        return m > 0 ? "\(h)h\(m)m" : "\(h)h"
    }

    public static func sanitizeTicker(_ ticker: String) -> String {
        let stripped = ticker.trimmingCharacters(in: .whitespacesAndNewlines)
        var core = stripped
        while core.hasPrefix("$") {
            core.removeFirst()
        }
        return core.isEmpty ? "$TOKEN" : "$\(core)"
    }
}

public struct MicroWaveBar: Equatable, Sendable {
    public let score: Int
    public let grade: String
}

public struct MenuBarPresentation: Equatable, Sendable {
    public let style: MenuBarStyle
    public let tone: SemanticTone
    public let score: Int?
    public let verdict: String
    public let trendArrow: String
    public let countdownText: String
    public let isWindowActive: Bool
    public let solPriceText: String?
    public let solChangeText: String?
    public let solChangeIsPositive: Bool?
    public let preferSolPercent: Bool
    public let extraText: String?
    public let microWaveBars: [MicroWaveBar]
    public let text: String
}

public enum MenuBarFormatter {
    public static func build(
        summary: WidgetSummary?,
        connectionStatus: ConnectionStatus,
        style: MenuBarStyle,
        extraStat: ExtraTickerStat,
        now: Date = Date()
    ) -> MenuBarPresentation {
        if case .unauthorized = connectionStatus {
            return MenuBarPresentation(
                style: .nativeGlass, tone: .gray, score: nil, verdict: "AUTH", trendArrow: "",
                countdownText: "Auth", isWindowActive: false, solPriceText: nil, solChangeText: nil,
                solChangeIsPositive: nil, preferSolPercent: false, extraText: nil, microWaveBars: [], text: "-- · Auth"
            )
        }
        if case .offline = connectionStatus, summary == nil {
            return MenuBarPresentation(
                style: .nativeGlass, tone: .gray, score: nil, verdict: "OFFLINE", trendArrow: "",
                countdownText: "Offline", isWindowActive: false, solPriceText: nil, solChangeText: nil,
                solChangeIsPositive: nil, preferSolPercent: false, extraText: nil, microWaveBars: [], text: "-- · Offline"
            )
        }
        guard let summary else {
            return MenuBarPresentation(
                style: .nativeGlass, tone: .gray, score: nil, verdict: "WAIT", trendArrow: "",
                countdownText: "--", isWindowActive: false, solPriceText: nil, solChangeText: nil,
                solChangeIsPositive: nil, preferSolPercent: false, extraText: nil, microWaveBars: [], text: "--"
            )
        }

        if summary.feed.status == "stalled" {
            return MenuBarPresentation(
                style: .nativeGlass, tone: .amber, score: nil, verdict: "DELAYED", trendArrow: "",
                countdownText: "Delayed", isWindowActive: false, solPriceText: nil, solChangeText: nil,
                solChangeIsPositive: nil, preferSolPercent: false, extraText: nil, microWaveBars: [], text: "-- · Delayed"
            )
        }
        if case .offline = connectionStatus {
            return MenuBarPresentation(
                style: .nativeGlass, tone: .gray, score: nil, verdict: "OFFLINE", trendArrow: "",
                countdownText: "Offline", isWindowActive: false, solPriceText: nil, solChangeText: nil,
                solChangeIsPositive: nil, preferSolPercent: false, extraText: nil, microWaveBars: [], text: "-- · Offline"
            )
        }

        let score = summary.readiness.score
        let tone: SemanticTone = score >= 75 ? .emerald : (score >= 45 ? .amber : .crimson)

        var isWindowActive = false
        var countdownText = "--"
        if let nextUp = summary.windows.nextUp {
            isWindowActive = nextUp.state == "active"
            let secUntil: Int = {
                if let start = Formatters.parseISO(nextUp.startsAt) {
                    return max(0, Int(start.timeIntervalSince(now)))
                }
                return max(0, (nextUp.minutesUntilStart ?? 0) * 60)
            }()
            let secRem: Int? = {
                if !isWindowActive { return nil }
                if let end = Formatters.parseISO(nextUp.endsAt) {
                    return max(0, Int(end.timeIntervalSince(now)))
                }
                return max(0, (nextUp.minutesRemaining ?? 0) * 60)
            }()
            countdownText = Formatters.compactCountdownMenu(
                secondsUntilStart: secUntil,
                isActive: isWindowActive,
                secondsRemainingInActive: secRem
            )
        }

        let solPriceText: String? = summary.macro.solPriceUsd.flatMap { price in
            price > 0 ? String(format: "$%.2f", price) : nil
        }
        let solChangeIsPositive: Bool? = summary.macro.solChange24hPct.map { $0 >= 0 }
        let solChangeText: String? = summary.macro.solChange24hPct.map { chg in
            let sign = chg >= 0 ? "+" : ""
            return String(format: "%@%.1f%%", sign, chg)
        }

        let extraText: String? = {
            switch extraStat {
            case .none:
                return nil
            case .solPrice:
                return solPriceText.map { "SOL \($0)" }
            case .solChange24h:
                return solChangeText.map { "SOL \($0)" } ?? "SOL --"
            case .live1hVol:
                return "1H \(Formatters.compactMenuUsd(summary.macro.live1hVolUsd))"
            case .activeStreams:
                return "\(summary.macro.activeStreams) Live"
            }
        }()

        var waveBars: [MicroWaveBar] = []
        if let shape = summary.hourlyShape, shape.scores.count == 24, shape.grades.count == 24 {
            let startH = max(0, min(23, shape.currentHourLocal))
            for offset in 0..<8 {
                let idx = (startH + offset) % 24
                let sc = shape.scores[idx] ?? 0
                let gr = shape.grades[idx]
                waveBars.append(MicroWaveBar(score: sc, grade: gr))
            }
        }

        let effectiveStyle: MenuBarStyle = (style == .neonRadar && waveBars.count < 8) ? .obsidianIsland : style
        let preferSolPercent = (extraStat == .solChange24h)
        let proTickerExtra: String? = (extraStat == .solPrice || extraStat == .solChange24h) ? nil : extraText

        let trendArrow: String = {
            switch summary.readiness.trend.lowercased() {
            case "warming": return "↗"
            case "cooling": return "↘"
            default: return "→"
            }
        }()

        let summaryText: String = {
            switch effectiveStyle {
            case .nativeGlass:
                return "\(score) / \(countdownText)"
            case .proTicker:
                let solSegment = preferSolPercent ? solChangeText.map { "SOL \($0)" } : solPriceText.map { "SOL \($0)" }
                let parts = ["\(summary.readiness.verdict.uppercased()) \(score) \(trendArrow)", countdownText, solSegment, proTickerExtra].compactMap { $0 }
                return parts.joined(separator: " · ")
            case .obsidianIsland, .fusedSplit, .cockpitDial, .neonRadar:
                let parts = ["\(score)", countdownText, extraText].compactMap { $0 }
                return parts.joined(separator: " · ")
            }
        }()

        return MenuBarPresentation(
            style: effectiveStyle,
            tone: tone,
            score: score,
            verdict: summary.readiness.verdict.uppercased(),
            trendArrow: trendArrow,
            countdownText: countdownText,
            isWindowActive: isWindowActive,
            solPriceText: solPriceText,
            solChangeText: solChangeText,
            solChangeIsPositive: solChangeIsPositive,
            preferSolPercent: preferSolPercent,
            extraText: effectiveStyle == .proTicker ? proTickerExtra : extraText,
            microWaveBars: waveBars,
            text: summaryText
        )
    }
}
