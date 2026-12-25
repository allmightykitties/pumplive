import AppKit
import SwiftUI

public struct SettingsSheetView: View {
    @ObservedObject public var store: TrackerStore

    @Environment(\.colorScheme) private var scheme

    public init(store: TrackerStore) {
        self.store = store
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            // Top bar
            HStack {
                Button {
                    store.showingSettings = false
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "chevron.left")
                            .font(.system(size: 11, weight: .semibold))
                        Text("Back")
                            .font(.system(size: 12, weight: .semibold))
                    }
                    .foregroundColor(Theme.cyan(scheme))
                }
                .buttonStyle(.plain)

                Spacer()

                Text("Settings")
                    .font(.system(size: 13, weight: .bold))
                    .foregroundColor(Theme.primaryText(scheme))

                Spacer()

                Button("Quit") {
                    NSApplication.shared.terminate(nil)
                }
                .font(.system(size: 11.5, weight: .semibold))
                .foregroundColor(Theme.crimson(scheme))
                .buttonStyle(.plain)
            }
            .padding(.bottom, 2)

            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    menuBarStyleSection
                    timeScoringSection
                    alertsSection
                    systemSection
                }
            }
            .frame(maxHeight: 480)
        }
        .padding(12)
        .frame(width: 368)
        .background(Theme.canvas(scheme))
    }

    private var menuBarStyleSection: some View {
        sectionCard(title: "APPEARANCE & MENU BAR STYLE") {
            VStack(alignment: .leading, spacing: 9) {
                Picker("Theme", selection: $store.appearanceMode) {
                    ForEach(AppearanceMode.allCases) { mode in
                        Text(mode.title).tag(mode)
                    }
                }
                .pickerStyle(.segmented)

                LazyVGrid(columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)], spacing: 8) {
                    ForEach(MenuBarStyle.allCases) { style in
                        stylePreviewCard(style)
                    }
                }

                Picker("Extra Metric", selection: $store.extraStat) {
                    ForEach(ExtraTickerStat.allCases) { stat in
                        Text(stat.title).tag(stat)
                    }
                }
                .font(.system(size: 11.5))
            }
        }
    }

    private func stylePreviewCard(_ style: MenuBarStyle) -> some View {
        let isSelected = store.menuBarStyle == style
        let previewPres = buildPreviewPresentation(for: style)

        return Button {
            store.menuBarStyle = style
        } label: {
            VStack(spacing: 5) {
                ZStack {
                    RoundedRectangle(cornerRadius: 5)
                        .fill(
                            LinearGradient(
                                colors: scheme == .dark
                                    ? [Color(red: 0.14, green: 0.17, blue: 0.24), Color(red: 0.10, green: 0.13, blue: 0.19)]
                                    : [Color(red: 0.84, green: 0.87, blue: 0.92), Color(red: 0.78, green: 0.82, blue: 0.88)],
                                startPoint: .top,
                                endPoint: .bottom
                            )
                        )
                        .frame(height: 26)

                    MenuBarStatusView(presentation: previewPres, isMenuBarDark: scheme == .dark)
                        .scaleEffect(previewScale(for: style))
                }
                .frame(height: 26)
                .frame(maxWidth: .infinity)
                .clipped()

                Text(style.title)
                    .font(.system(size: 9.5, weight: isSelected ? .bold : .medium))
                    .foregroundColor(isSelected ? Theme.primaryText(scheme) : Theme.secondaryText(scheme))
                    .lineLimit(1)
            }
            .padding(.vertical, 6)
            .padding(.horizontal, 5)
            .background(isSelected ? Theme.card(scheme) : Theme.subtleCard(scheme))
            .overlay(
                RoundedRectangle(cornerRadius: 8)
                    .stroke(isSelected ? Theme.cyan(scheme) : Theme.border(scheme), lineWidth: isSelected ? 1.5 : 1)
            )
            .clipShape(RoundedRectangle(cornerRadius: 8))
        }
        .buttonStyle(.plain)
    }

    private func previewScale(for style: MenuBarStyle) -> CGFloat {
        switch style {
        case .proTicker, .neonRadar: return 0.78
        default: return 0.92
        }
    }

    private func buildPreviewPresentation(for style: MenuBarStyle) -> MenuBarPresentation {
        let built = MenuBarFormatter.build(
            summary: store.summary,
            connectionStatus: store.connectionStatus,
            style: style,
            extraStat: .none,
            now: store.now
        )
        // For Neon Radar preview if backend hasn't returned hourlyShape yet, show representative bars in preview only
        if style == .neonRadar && built.microWaveBars.count < 8 {
            let sampleBars = [
                MicroWaveBar(score: 48, grade: "C"),
                MicroWaveBar(score: 62, grade: "B"),
                MicroWaveBar(score: 74, grade: "A"),
                MicroWaveBar(score: 86, grade: "A+"),
                MicroWaveBar(score: 55, grade: "B"),
                MicroWaveBar(score: 40, grade: "C"),
                MicroWaveBar(score: 68, grade: "A"),
                MicroWaveBar(score: 79, grade: "A")
            ]
            return MenuBarPresentation(
                style: .neonRadar,
                tone: built.tone,
                score: built.score ?? 34,
                verdict: built.verdict,
                trendArrow: built.trendArrow.isEmpty ? "→" : built.trendArrow,
                countdownText: built.score != nil ? built.countdownText : "36:46",
                isWindowActive: built.isWindowActive,
                solPriceText: built.solPriceText ?? "$57.65",
                solChangeText: built.solChangeText,
                solChangeIsPositive: built.solChangeIsPositive,
                preferSolPercent: built.preferSolPercent,
                extraText: nil,
                microWaveBars: sampleBars,
                text: built.text
            )
        }
        return MenuBarPresentation(
            style: style,
            tone: built.tone,
            score: built.score ?? 34,
            verdict: built.verdict,
            trendArrow: built.trendArrow.isEmpty ? "→" : built.trendArrow,
            countdownText: built.score != nil ? built.countdownText : "36:46",
            isWindowActive: built.isWindowActive,
            solPriceText: built.solPriceText ?? "$57.65",
            solChangeText: built.solChangeText ?? "-13.6%",
            solChangeIsPositive: built.solChangeIsPositive ?? false,
            preferSolPercent: built.preferSolPercent,
            extraText: nil,
            microWaveBars: built.microWaveBars,
            text: built.text
        )
    }

    private var timeScoringSection: some View {
        sectionCard(title: "TIME & WINDOW MODE") {
            VStack(alignment: .leading, spacing: 8) {
                Picker("Timezone", selection: $store.timezoneOption) {
                    ForEach(TimezoneOption.allCases) { tz in
                        Text(tz.title).tag(tz)
                    }
                }
                .font(.system(size: 11.5))

                Toggle("24-Hour Clock", isOn: $store.use24Hour)
                    .font(.system(size: 11.5))

                Picker("Window Mode", selection: $store.dayMode) {
                    ForEach(DayModeOption.allCases) { dm in
                        Text(dm.title).tag(dm)
                    }
                }
                .pickerStyle(.segmented)

                Picker("Strategy", selection: $store.strategy) {
                    ForEach(StrategyOption.allCases) { st in
                        Text(st.title).tag(st)
                    }
                }
                .font(.system(size: 11.5))
            }
        }
    }

    private var alertsSection: some View {
        sectionCard(title: "ALERTS") {
            VStack(alignment: .leading, spacing: 8) {
                Toggle("Enable macOS Alerts", isOn: $store.alertsEnabled)
                    .font(.system(size: 11.5))

                if store.alertsEnabled {
                    Stepper("Score Threshold: \(store.alertScoreThreshold)", value: $store.alertScoreThreshold, in: 50...90, step: 5)
                        .font(.system(size: 11.5))
                        .monospacedDigit()
                    Toggle("15m Pre-Window Warning", isOn: $store.preWindowAlertsEnabled)
                        .font(.system(size: 11.5))
                    Toggle("Alert Sound", isOn: $store.alertSoundEnabled)
                        .font(.system(size: 11.5))
                }
            }
        }
    }

    private var systemSection: some View {
        sectionCard(title: "SYSTEM") {
            VStack(alignment: .leading, spacing: 8) {
                Picker("Poll Interval", selection: $store.pollInterval) {
                    ForEach(PollIntervalOption.allCases) { interval in
                        Text(interval.title).tag(interval)
                    }
                }
                .pickerStyle(.segmented)

                Toggle("Launch at Login", isOn: $store.launchAtLogin)
                    .font(.system(size: 11.5))

                VStack(alignment: .leading, spacing: 2) {
                    Toggle("Global Hotkey (⌘⇧P)", isOn: $store.globalHotkeyEnabled)
                        .font(.system(size: 11.5))
                    Text("Toggle popover from any app without Accessibility permissions")
                        .font(.system(size: 9.5))
                        .foregroundColor(Theme.secondaryText(scheme))
                }
            }
        }
    }

    private func sectionCard<Content: View>(title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title)
                .font(.system(size: 9.5, weight: .bold))
                .tracking(0.5)
                .foregroundColor(Theme.secondaryText(scheme))
            content()
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.card(scheme))
        .overlay(
            RoundedRectangle(cornerRadius: 10)
                .stroke(Theme.border(scheme), lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: 10))
    }
}
