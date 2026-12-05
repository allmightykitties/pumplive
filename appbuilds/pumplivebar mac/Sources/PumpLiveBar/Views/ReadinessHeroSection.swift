import SwiftUI

public struct ReadinessHeroSection: View {
    public let readiness: ReadinessInfo

    @Environment(\.colorScheme) private var scheme

    public init(readiness: ReadinessInfo) {
        self.readiness = readiness
    }

    public var body: some View {
        let verdictColor = Theme.verdictColor(readiness.verdict, scheme: scheme)
        let progress = max(0, min(1, Double(readiness.score) / 100.0))
        let glowOpacity: Double = readiness.verdict.uppercased() == "WAIT" ? 0.07 : 0.09

        ZStack(alignment: .topLeading) {
            RadialGradient(
                colors: [verdictColor.opacity(glowOpacity), Color.clear],
                center: .topLeading,
                startRadius: 4,
                endRadius: 190
            )
            .allowsHitTesting(false)

            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 12) {
                    ZStack {
                        Circle()
                            .stroke(Theme.border(scheme), lineWidth: 5)
                        Circle()
                            .trim(from: 0, to: progress)
                            .stroke(
                                LinearGradient(
                                    colors: [verdictColor.opacity(0.75), verdictColor],
                                    startPoint: .topLeading,
                                    endPoint: .bottomTrailing
                                ),
                                style: StrokeStyle(lineWidth: 5, lineCap: .round)
                            )
                            .rotationEffect(.degrees(-90))
                            .shadow(color: verdictColor.opacity(0.35), radius: 3, y: 0)
                        VStack(spacing: -1) {
                            Text("\(readiness.score)")
                                .font(.system(size: 18, weight: .bold, design: .rounded))
                                .monospacedDigit()
                                .foregroundColor(Theme.primaryText(scheme))
                            Text("/100")
                                .font(.system(size: 8.5, weight: .semibold))
                                .foregroundColor(Theme.secondaryText(scheme))
                        }
                    }
                    .frame(width: 54, height: 54)

                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 6) {
                            verdictPill(color: verdictColor)
                            trendBadge
                        }

                        Text(readiness.takeaway)
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundColor(Theme.primaryText(scheme))
                            .lineLimit(3)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }

                LazyVGrid(columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)], spacing: 7) {
                    signalTile(title: "Fresh Survival", metric: readiness.signals.freshSurvival)
                    signalTile(title: "Live 1H Vol", metric: readiness.signals.liveVol)
                    signalTile(title: "Macro & SOL", metric: readiness.signals.macroSol)
                    signalTile(title: "Crowding", metric: readiness.signals.crowding)
                }
            }
            .padding(11)
        }
        .background(Theme.card(scheme))
        .overlay(
            RoundedRectangle(cornerRadius: 10)
                .stroke(Theme.border(scheme), lineWidth: 1)
        )
        .overlay(
            VStack {
                LinearGradient(
                    colors: [verdictColor.opacity(0.32), verdictColor.opacity(0.04)],
                    startPoint: .leading,
                    endPoint: .trailing
                )
                .frame(height: 1)
                Spacer()
            }
            .clipShape(RoundedRectangle(cornerRadius: 10))
            .allowsHitTesting(false)
        )
        .clipShape(RoundedRectangle(cornerRadius: 10))
    }

    private func verdictPill(color: Color) -> some View {
        let icon: String = {
            switch readiness.verdict.uppercased() {
            case "SAFE": return "checkmark.seal.fill"
            case "CAUTION": return "exclamationmark.triangle.fill"
            default: return "hand.raised.fill"
            }
        }()

        return HStack(spacing: 3.5) {
            Image(systemName: icon)
                .font(.system(size: 8.5, weight: .bold))
            Text(readiness.verdict.uppercased())
                .font(.system(size: 10, weight: .heavy))
                .tracking(0.6)
        }
        .foregroundColor(color)
        .padding(.horizontal, 7)
        .padding(.vertical, 2.5)
        .background(color.opacity(scheme == .dark ? 0.18 : 0.12))
        .clipShape(Capsule())
    }

    private var trendBadge: some View {
        let (icon, label, color): (String, String, Color) = {
            switch readiness.trend.lowercased() {
            case "warming", "up":
                return ("arrow.up.right", "Warming", Theme.emerald(scheme))
            case "cooling", "down":
                return ("arrow.down.right", "Cooling", Theme.crimson(scheme))
            default:
                return ("arrow.right", "Flat", Theme.cyan(scheme))
            }
        }()

        return HStack(spacing: 3) {
            Image(systemName: icon)
                .font(.system(size: 9.5, weight: .bold))
            Text(label)
                .font(.system(size: 10, weight: .semibold))
        }
        .foregroundColor(color)
    }

    private func signalTile(title: String, metric: SignalMetric) -> some View {
        let dotColor = Theme.signalColor(metric.status, scheme: scheme)
        let pct = metric.max > 0 ? max(0, min(1, Double(metric.score) / Double(metric.max))) : 0

        return VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 4) {
                Circle()
                    .fill(dotColor)
                    .frame(width: 6, height: 6)
                Text(title)
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundColor(Theme.secondaryText(scheme))
                    .lineLimit(1)
                Spacer(minLength: 2)
                Text("\(metric.score)/\(metric.max)")
                    .font(.system(size: 10, weight: .bold))
                    .monospacedDigit()
                    .foregroundColor(dotColor)
            }

            Text(metric.valueText)
                .font(.system(size: 10.5, weight: .medium))
                .monospacedDigit()
                .foregroundColor(Theme.primaryText(scheme))
                .lineLimit(1)
                .minimumScaleFactor(0.80)
                .allowsTightening(true)

            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    RoundedRectangle(cornerRadius: 2)
                        .fill(Theme.border(scheme))
                    RoundedRectangle(cornerRadius: 2)
                        .fill(
                            LinearGradient(
                                colors: [dotColor.opacity(0.75), dotColor],
                                startPoint: .leading,
                                endPoint: .trailing
                            )
                        )
                        .frame(width: geo.size.width * pct)
                }
            }
            .frame(height: 3.5)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 7)
        .background(Theme.subtleCard(scheme))
        .overlay(
            RoundedRectangle(cornerRadius: 7)
                .stroke(Theme.border(scheme), lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: 7))
    }
}
