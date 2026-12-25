import AppKit
import SwiftUI

public struct MenuBarStatusView: View {
    public let presentation: MenuBarPresentation
    public let isMenuBarDark: Bool

    public init(presentation: MenuBarPresentation, isMenuBarDark: Bool = true) {
        self.presentation = presentation
        self.isMenuBarDark = isMenuBarDark
    }

    public var body: some View {
        Group {
            switch presentation.style {
            case .obsidianIsland:
                obsidianIslandView
            case .fusedSplit:
                fusedSplitView
            case .cockpitDial:
                cockpitDialView
            case .neonRadar:
                neonRadarView
            case .proTicker:
                proTickerView
            case .nativeGlass:
                nativeGlassView
            }
        }
        .padding(.horizontal, 3)
        .frame(height: 22)
        .fixedSize(horizontal: true, vertical: false)
    }

    // MARK: - Rich Pro Palette (Zero Pastel Salmon)

    private var brightAccent: Color {
        switch presentation.tone {
        case .emerald: return Color(red: 0.204, green: 0.827, blue: 0.600) // #34d399
        case .amber: return Color(red: 0.984, green: 0.749, blue: 0.141)   // #fbbf24
        case .crimson: return Color(red: 1.000, green: 0.302, blue: 0.353) // #ff4d5a
        case .gray: return Color.gray
        }
    }

    private var deepGradient: LinearGradient {
        switch presentation.tone {
        case .emerald:
            return LinearGradient(
                colors: [Color(red: 0.016, green: 0.471, blue: 0.341), Color(red: 0.063, green: 0.725, blue: 0.506)],
                startPoint: .topLeading, endPoint: .bottomTrailing
            )
        case .amber:
            return LinearGradient(
                colors: [Color(red: 0.706, green: 0.325, blue: 0.035), Color(red: 0.961, green: 0.620, blue: 0.043)],
                startPoint: .topLeading, endPoint: .bottomTrailing
            )
        case .crimson:
            return LinearGradient(
                colors: [Color(red: 0.725, green: 0.110, blue: 0.110), Color(red: 0.937, green: 0.267, blue: 0.267)],
                startPoint: .topLeading, endPoint: .bottomTrailing
            )
        case .gray:
            return LinearGradient(colors: [Color.gray.opacity(0.85), Color.gray], startPoint: .top, endPoint: .bottom)
        }
    }

    private var obsidianSurface: LinearGradient {
        LinearGradient(
            colors: [Color(red: 0.078, green: 0.110, blue: 0.173), Color(red: 0.035, green: 0.055, blue: 0.090)], // #141c2c -> #090e17
            startPoint: .top, endPoint: .bottom
        )
    }

    private var activeEmerald: Color {
        Color(red: 0.204, green: 0.827, blue: 0.600) // #34d399
    }

    private var timerColorOnDark: Color {
        presentation.isWindowActive ? activeEmerald : .white
    }

    private func gradeColor(_ grade: String) -> Color {
        if grade.hasPrefix("A") { return Color(red: 0.204, green: 0.827, blue: 0.600) } // #34d399
        if grade == "B" { return Color(red: 0.220, green: 0.741, blue: 0.973) }         // #38bdf8
        if grade == "C" { return Color(red: 0.984, green: 0.749, blue: 0.141) }         // #fbbf24
        return Color(red: 1.000, green: 0.302, blue: 0.353)                             // #ff4d5a
    }

    private var scoreString: String {
        presentation.score.map(String.init) ?? "--"
    }

    // MARK: - 1. Obsidian Island (Default)

    private var obsidianIslandView: some View {
        HStack(spacing: 5) {
            Image(systemName: "waveform.path.ecg")
                .font(.system(size: 10, weight: .bold))
                .foregroundColor(brightAccent)
                .shadow(color: brightAccent.opacity(0.55), radius: 2)

            Text(presentation.trendArrow.isEmpty ? scoreString : "\(scoreString) \(presentation.trendArrow)")
                .font(.system(size: 11.5, weight: .bold))
                .monospacedDigit()
                .lineLimit(1)
                .fixedSize(horizontal: true, vertical: false)
                .foregroundColor(brightAccent)

            Rectangle()
                .fill(Color.white.opacity(0.18))
                .frame(width: 1, height: 10)

            Text(presentation.countdownText)
                .font(.system(size: 11, weight: .semibold))
                .monospacedDigit()
                .foregroundColor(timerColorOnDark)

            if let extra = presentation.extraText {
                Text("· \(extra)")
                    .font(.system(size: 10.5, weight: .medium))
                    .monospacedDigit()
                    .foregroundColor(Color.white.opacity(0.78))
            }
        }
        .padding(.horizontal, 8)
        .frame(height: 18)
        .background(obsidianSurface)
        .overlay(
            Capsule()
                .stroke(brightAccent.opacity(0.45), lineWidth: 0.75)
        )
        .overlay(
            Capsule()
                .stroke(
                    LinearGradient(colors: [Color.white.opacity(0.16), Color.clear], startPoint: .top, endPoint: .bottom),
                    lineWidth: 0.5
                )
        )
        .clipShape(Capsule())
    }

    // MARK: - 2. Fused Split (Two-Chamber Hardware Pill)

    private var fusedSplitView: some View {
        let scoreLabel = presentation.trendArrow.isEmpty ? scoreString : "\(scoreString) \(presentation.trendArrow)"
        return HStack(spacing: 0) {
            Text(scoreLabel)
                .font(.system(size: 11, weight: .heavy))
                .monospacedDigit()
                .foregroundColor(.white)
                .padding(.horizontal, 5.5)
                .frame(height: 18)
                .background(deepGradient)

            HStack(spacing: 4.5) {
                Text(presentation.countdownText)
                    .font(.system(size: 11, weight: .semibold))
                    .monospacedDigit()
                    .foregroundColor(timerColorOnDark)

                if let extra = presentation.extraText {
                    Text("· \(extra)")
                        .font(.system(size: 10, weight: .medium))
                        .monospacedDigit()
                        .foregroundColor(Color.white.opacity(0.75))
                }
            }
            .padding(.horizontal, 6)
            .frame(height: 18)
            .background(Color(red: 0.043, green: 0.067, blue: 0.125)) // #0b1120
        }
        .clipShape(RoundedRectangle(cornerRadius: 6))
        .overlay(
            RoundedRectangle(cornerRadius: 6)
                .stroke(Color.white.opacity(0.18), lineWidth: 0.75)
        )
    }

    // MARK: - 3. Cockpit Dial (270° Glowing Speedometer)

    private var cockpitDialView: some View {
        let pct = Double(max(0, min(100, presentation.score ?? 0))) / 100.0
        let arcSpan = 0.75 * pct // 270 degrees = 0.75 of circle

        return HStack(spacing: 5) {
            ZStack {
                Circle()
                    .trim(from: 0, to: 0.75)
                    .stroke(Color.white.opacity(0.16), style: StrokeStyle(lineWidth: 2, lineCap: .round))
                    .rotationEffect(.degrees(135))

                if arcSpan > 0.01 {
                    Circle()
                        .trim(from: 0, to: arcSpan)
                        .stroke(brightAccent, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                        .rotationEffect(.degrees(135))
                        .shadow(color: brightAccent.opacity(0.6), radius: 2)
                }

                Circle()
                    .fill(brightAccent)
                    .frame(width: 2.8, height: 2.8)
            }
            .frame(width: 13, height: 13)

            Text(scoreString)
                .font(.system(size: 11, weight: .bold))
                .monospacedDigit()
                .foregroundColor(.white)

            Text("·")
                .font(.system(size: 10, weight: .bold))
                .foregroundColor(Color.white.opacity(0.4))

            Text(presentation.countdownText)
                .font(.system(size: 11, weight: .semibold))
                .monospacedDigit()
                .foregroundColor(timerColorOnDark)

            if let extra = presentation.extraText {
                Text("· \(extra)")
                    .font(.system(size: 10.5, weight: .medium))
                    .monospacedDigit()
                    .foregroundColor(Color.white.opacity(0.75))
            }
        }
        .padding(.horizontal, 7.5)
        .frame(height: 18)
        .background(Color(red: 0.043, green: 0.067, blue: 0.125))
        .overlay(
            Capsule()
                .stroke(Color.white.opacity(0.15), lineWidth: 0.75)
        )
        .clipShape(Capsule())
    }

    // MARK: - 4. Neon Radar (8-Bar Glowing Live Wave)

    private var neonRadarView: some View {
        let bars = Array(presentation.microWaveBars.prefix(8))

        return HStack(spacing: 5) {
            Circle()
                .fill(brightAccent)
                .frame(width: 5.5, height: 5.5)
                .shadow(color: brightAccent.opacity(0.7), radius: 2)

            Text(scoreString)
                .font(.system(size: 11, weight: .bold))
                .monospacedDigit()
                .foregroundColor(.white)

            HStack(alignment: .bottom, spacing: 1.5) {
                ForEach(Array(bars.enumerated()), id: \.offset) { idx, bar in
                    let norm = max(0.18, min(1.0, Double(bar.score) / 100.0))
                    let h = max(2.5, 11.0 * norm)
                    VStack(spacing: 0) {
                        if idx == 0 {
                            Rectangle()
                                .fill(Color.white)
                                .frame(width: 2, height: 1.5)
                        }
                        RoundedRectangle(cornerRadius: 0.75)
                            .fill(gradeColor(bar.grade))
                            .frame(width: 2, height: idx == 0 ? max(1.5, h - 1.5) : h)
                    }
                }
            }
            .frame(height: 11)

            Text(presentation.countdownText)
                .font(.system(size: 10.5, weight: .semibold))
                .monospacedDigit()
                .foregroundColor(timerColorOnDark)

            if let extra = presentation.extraText {
                Text("· \(extra)")
                    .font(.system(size: 10, weight: .medium))
                    .monospacedDigit()
                    .foregroundColor(Color.white.opacity(0.75))
            }
        }
        .padding(.horizontal, 7.5)
        .frame(height: 18)
        .background(Color(red: 0.043, green: 0.067, blue: 0.125))
        .overlay(
            Capsule()
                .stroke(Color.white.opacity(0.15), lineWidth: 0.75)
        )
        .clipShape(Capsule())
    }

    // MARK: - 5. Pro Ticker (Single-Line Terminal Strip)

    private var proTickerView: some View {
        let chipLabel = presentation.trendArrow.isEmpty
            ? "\(presentation.verdict) \(scoreString)"
            : "\(presentation.verdict) \(scoreString) \(presentation.trendArrow)"
        let solValueText = presentation.preferSolPercent ? presentation.solChangeText : presentation.solPriceText

        return HStack(spacing: 4.5) {
            Text(chipLabel)
                .font(.system(size: 9.5, weight: .heavy))
                .monospacedDigit()
                .lineLimit(1)
                .fixedSize(horizontal: true, vertical: false)
                .foregroundColor(brightAccent)
                .padding(.horizontal, 4.5)
                .padding(.vertical, 1.5)
                .background(brightAccent.opacity(0.20))
                .clipShape(RoundedRectangle(cornerRadius: 3.5))

            Text(presentation.countdownText)
                .font(.system(size: 11, weight: .semibold))
                .monospacedDigit()
                .foregroundColor(timerColorOnDark)

            if let solVal = solValueText {
                Rectangle()
                    .fill(Color.white.opacity(0.18))
                    .frame(width: 1, height: 10)

                let solColor: Color = {
                    guard let isPos = presentation.solChangeIsPositive else { return .white }
                    return isPos
                        ? Color(red: 0.204, green: 0.827, blue: 0.600) // #34d399
                        : Color(red: 1.000, green: 0.302, blue: 0.353) // #ff4d5a
                }()

                HStack(spacing: 2.5) {
                    Text("SOL")
                        .font(.system(size: 9, weight: .heavy))
                        .foregroundColor(Color.white.opacity(0.55))
                    Text(solVal)
                        .font(.system(size: 11, weight: .semibold))
                        .monospacedDigit()
                        .foregroundColor(solColor)
                }
            }

            if let extra = presentation.extraText {
                Text("· \(extra)")
                    .font(.system(size: 10, weight: .medium))
                    .monospacedDigit()
                    .foregroundColor(Color.white.opacity(0.75))
            }
        }
        .padding(.horizontal, 5.5)
        .frame(height: 18)
        .background(Color(red: 0.043, green: 0.067, blue: 0.125))
        .overlay(
            RoundedRectangle(cornerRadius: 6)
                .stroke(brightAccent.opacity(0.40), lineWidth: 0.75)
        )
        .clipShape(RoundedRectangle(cornerRadius: 6))
    }

    // MARK: - 6. Native Glass (Clean Minimalist — No Dark Pill)

    private var nativeGlassView: some View {
        let dotColor: Color = {
            if isMenuBarDark { return brightAccent }
            switch presentation.tone {
            case .emerald: return Color(red: 0.016, green: 0.471, blue: 0.341)
            case .amber: return Color(red: 0.706, green: 0.325, blue: 0.035)
            case .crimson: return Color(red: 0.725, green: 0.110, blue: 0.110)
            case .gray: return Color.gray
            }
        }()
        let textPrimary: Color = isMenuBarDark ? .white : Color(red: 0.059, green: 0.090, blue: 0.165)
        let sepColor: Color = isMenuBarDark ? Color.white.opacity(0.35) : Color.black.opacity(0.30)

        return HStack(spacing: 4.5) {
            ZStack {
                Circle()
                    .stroke(dotColor.opacity(0.35), lineWidth: 1.5)
                    .frame(width: 9.5, height: 9.5)
                Circle()
                    .fill(dotColor)
                    .frame(width: 6.5, height: 6.5)
            }

            if presentation.score != nil {
                Text(scoreString)
                    .font(.system(size: 11.5, weight: .bold))
                    .monospacedDigit()
                    .foregroundColor(textPrimary)

                Text("/")
                    .font(.system(size: 10.5, weight: .medium))
                    .foregroundColor(sepColor)
            }

            Text(presentation.countdownText)
                .font(.system(size: 11, weight: .semibold))
                .monospacedDigit()
                .foregroundColor(presentation.isWindowActive ? dotColor : textPrimary)
        }
        .frame(height: 18)
    }
}

@MainActor
public enum MenuBarStatusRenderer {
    public static func apply(_ presentation: MenuBarPresentation, to statusItem: NSStatusItem) {
        guard let button = statusItem.button else { return }
        let isDarkMenuBar = button.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        let view = MenuBarStatusView(presentation: presentation, isMenuBarDark: isDarkMenuBar)
        let renderer = ImageRenderer(content: view)
        renderer.proposedSize = .unspecified
        renderer.scale = NSScreen.main?.backingScaleFactor ?? 2.0

        guard let nsImage = renderer.nsImage else { return }
        nsImage.isTemplate = false
        button.attributedTitle = NSAttributedString()
        button.image = nsImage
        button.imagePosition = .imageOnly
        let targetLength = ceil(nsImage.size.width) + 2
        if abs(statusItem.length - targetLength) > 0.5 {
            statusItem.length = targetLength
        }
    }
}
