import AppKit
import SwiftUI

public struct WindowsStripSection: View {
    @ObservedObject public var store: TrackerStore
    public let windows: WindowsInfo

    @Environment(\.colorScheme) private var scheme
    @State private var isHoveringDayMode: Bool = false

    public init(store: TrackerStore, windows: WindowsInfo) {
        self.store = store
        self.windows = windows
    }

    public var body: some View {
        HStack(spacing: 8) {
            nextWindowCard
            peakTodayCard
        }
    }

    private var nextWindowCard: some View {
        let readinessScore = store.summary?.readiness.score ?? 0
        let isGreenActive = windows.nextUp?.state == "active" && readinessScore >= 65
        let borderColor = isGreenActive ? Theme.emerald(scheme).opacity(0.75) : Theme.border(scheme)
        let borderWidth: CGFloat = isGreenActive ? 1.5 : 1

        return VStack(alignment: .leading, spacing: 5) {
            Text("NEXT WINDOW UP")
                .font(.system(size: 9.5, weight: .bold))
                .tracking(0.5)
                .foregroundColor(isGreenActive ? Theme.emerald(scheme) : Theme.cyan(scheme))

            if let next = windows.nextUp {
                let hourText = Formatters.windowHourLabel(
                    iso: next.startsAt,
                    fallback: next.hourLabel,
                    tzIdentifier: store.timezoneOption.ianaIdentifier,
                    use24Hour: store.use24Hour
                )
                let gradeColor = Theme.gradeColor(next.grade, scheme: scheme)

                HStack(spacing: 5) {
                    Text(hourText)
                        .font(.system(size: 13.5, weight: .bold))
                        .monospacedDigit()
                        .foregroundColor(Theme.primaryText(scheme))
                    gradePill(grade: next.grade, score: next.score, color: gradeColor)
                }

                if let live = store.liveNextWindowSeconds() {
                    if live.isActive {
                        let remMins = max(0, live.seconds / 60)
                        HStack(spacing: 4) {
                            Circle()
                                .fill(Theme.emerald(scheme))
                                .frame(width: 6, height: 6)
                            Text("LIVE · \(remMins)m left")
                                .font(.system(size: 11.5, weight: .bold))
                                .monospacedDigit()
                                .foregroundColor(Theme.emerald(scheme))
                        }
                    } else {
                        Text("in \(Formatters.countdownString(secondsRemaining: live.seconds))")
                            .font(.system(size: 12, weight: .semibold))
                            .monospacedDigit()
                            .foregroundColor(Theme.primaryText(scheme))
                    }
                }

                leadInPill(next: next)
                nextWindowProgressBar
            } else {
                Text("No window data")
                    .font(.system(size: 11, weight: .medium))
                    .foregroundColor(Theme.secondaryText(scheme))
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(10)
        .background(Theme.card(scheme))
        .overlay(
            RoundedRectangle(cornerRadius: 10)
                .stroke(borderColor, lineWidth: borderWidth)
        )
        .clipShape(RoundedRectangle(cornerRadius: 10))
    }

    private var peakTodayCard: some View {
        let isAPlus = windows.peakToday?.grade == "A+"

        return ZStack(alignment: .topTrailing) {
            if isAPlus {
                RadialGradient(
                    colors: [Theme.emerald(scheme).opacity(0.10), Color.clear],
                    center: .topTrailing,
                    startRadius: 2,
                    endRadius: 95
                )
                .allowsHitTesting(false)
            }

            VStack(alignment: .leading, spacing: 5) {
                Text("PEAK TODAY")
                    .font(.system(size: 9.5, weight: .bold))
                    .tracking(0.5)
                    .foregroundColor(isAPlus ? Theme.emerald(scheme) : Theme.secondaryText(scheme))

                if let peak = windows.peakToday {
                    let hourText = Formatters.windowHourLabel(
                        iso: peak.startsAt,
                        fallback: peak.hourLabel,
                        tzIdentifier: store.timezoneOption.ianaIdentifier,
                        use24Hour: store.use24Hour
                    )
                    let gradeColor = Theme.gradeColor(peak.grade, scheme: scheme)

                    HStack(spacing: 5) {
                        Text(hourText)
                            .font(.system(size: 13.5, weight: .bold))
                            .monospacedDigit()
                            .foregroundColor(Theme.primaryText(scheme))
                        gradePill(grade: peak.grade, score: peak.score, color: gradeColor)
                    }

                    if let secs = store.livePeakWindowSeconds() {
                        if secs <= 0 {
                            Text("Active right now")
                                .font(.system(size: 11.5, weight: .semibold))
                                .foregroundColor(Theme.emerald(scheme))
                        } else {
                            Text("Opens in \(Formatters.countdownString(secondsRemaining: secs))")
                                .font(.system(size: 11.5, weight: .medium))
                                .monospacedDigit()
                                .foregroundColor(Theme.secondaryText(scheme))
                        }
                    }

                    Button {
                        store.toggleDayMode()
                    } label: {
                        HStack(spacing: 3) {
                            Image(systemName: "arrow.left.arrow.right")
                                .font(.system(size: 8, weight: .semibold))
                            Text(store.dayMode.title)
                                .font(.system(size: 9.5, weight: .semibold))
                        }
                        .foregroundColor(isHoveringDayMode ? Theme.cyan(scheme) : Theme.secondaryText(scheme))
                        .padding(.horizontal, 6.5)
                        .padding(.vertical, 2)
                        .background(isHoveringDayMode ? Theme.cyan(scheme).opacity(0.12) : Theme.subtleCard(scheme))
                        .overlay(
                            Capsule()
                                .stroke(isHoveringDayMode ? Theme.cyan(scheme).opacity(0.4) : Theme.border(scheme), lineWidth: 1)
                        )
                        .clipShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    .help("Switch between All-Days and Day-Aware windows")
                    .onHover { hovering in
                        isHoveringDayMode = hovering
                        if hovering {
                            NSCursor.pointingHand.push()
                        } else {
                            NSCursor.pop()
                        }
                    }
                } else {
                    Text("No peak data")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundColor(Theme.secondaryText(scheme))
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(10)
        }
        .background(Theme.card(scheme))
        .overlay(
            RoundedRectangle(cornerRadius: 10)
                .stroke(isAPlus ? Theme.emerald(scheme).opacity(0.32) : Theme.border(scheme), lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: 10))
        .contentShape(RoundedRectangle(cornerRadius: 10))
        .onTapGesture { store.highlightPeakHour() }
        .help("Click to highlight peak hour in 24H Shape")
    }

    @ViewBuilder
    private var nextWindowProgressBar: some View {
        if let live = store.liveNextWindowSeconds(), live.isActive || live.seconds < 3600 {
            let readinessScore = store.summary?.readiness.score ?? 0
            let ratio: Double = live.isActive
                ? max(0.05, min(1.0, Double(live.seconds) / 3600.0))
                : max(0.05, min(1.0, 1.0 - Double(live.seconds) / 3600.0))
            let colors: [Color] = {
                if live.isActive && readinessScore >= 65 {
                    return [Theme.emerald(scheme).opacity(0.85), Theme.emerald(scheme)]
                }
                if readinessScore >= 75 {
                    return [Theme.cyan(scheme), Theme.emerald(scheme)]
                } else if readinessScore >= 45 {
                    return [Theme.amber(scheme).opacity(0.75), Theme.amber(scheme)]
                } else {
                    return [Theme.crimson(scheme).opacity(0.65), Theme.secondaryText(scheme).opacity(0.55)]
                }
            }()

            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    RoundedRectangle(cornerRadius: 1.5)
                        .fill(Theme.border(scheme))
                    RoundedRectangle(cornerRadius: 1.5)
                        .fill(LinearGradient(colors: colors, startPoint: .leading, endPoint: .trailing))
                        .frame(width: geo.size.width * ratio)
                }
            }
            .frame(height: 3)
            .padding(.top, 2)
        }
    }

    private func gradePill(grade: String, score: Int, color: Color) -> some View {
        Text("\(grade) \(score)")
            .font(.system(size: 10, weight: .bold))
            .monospacedDigit()
            .foregroundColor(color)
            .padding(.horizontal, 5.5)
            .padding(.vertical, 1.5)
            .background(color.opacity(scheme == .dark ? 0.16 : 0.12))
            .clipShape(Capsule())
    }

    @ViewBuilder
    private func leadInPill(next: NextWindowInfo) -> some View {
        let launches = next.launchesLast60m ?? 0
        let delta = next.leadInDeltaPct ?? 0

        if launches == 0 && delta == 0 {
            Text("Quiet lead-in (0 fresh/1h)")
                .font(.system(size: 9.5, weight: .semibold))
                .foregroundColor(Theme.amber(scheme))
                .lineLimit(1)
        } else if delta > 0 {
            Text("+\(delta)% lead-in · \(launches) fresh/1h")
                .font(.system(size: 9.5, weight: .semibold))
                .monospacedDigit()
                .foregroundColor(Theme.emerald(scheme))
                .lineLimit(1)
        } else if delta < 0 {
            let color = delta <= -20 ? Theme.crimson(scheme) : Theme.amber(scheme)
            Text("\(delta)% lead-in · \(launches) fresh/1h")
                .font(.system(size: 9.5, weight: .semibold))
                .monospacedDigit()
                .foregroundColor(color)
                .lineLimit(1)
        } else {
            Text("0% lead-in · \(launches) fresh/1h")
                .font(.system(size: 9.5, weight: .semibold))
                .monospacedDigit()
                .foregroundColor(Theme.secondaryText(scheme))
                .lineLimit(1)
        }
    }
}
