import SwiftUI

public struct PopoverRootView: View {
    @ObservedObject public var store: TrackerStore

    @Environment(\.colorScheme) private var scheme

    public init(store: TrackerStore) {
        self.store = store
    }

    public var body: some View {
        Group {
            if store.showingSettings {
                SettingsSheetView(store: store)
            } else {
                mainTerminalView
            }
        }
        .frame(width: 368)
        .fixedSize(horizontal: false, vertical: true)
        .preferredColorScheme(preferredScheme)
    }

    private var preferredScheme: ColorScheme? {
        switch store.appearanceMode {
        case .system: return nil
        case .dark: return .dark
        case .light: return .light
        }
    }

    private var mainTerminalView: some View {
        VStack(alignment: .leading, spacing: 10) {
            headerStrip

            if case .offline(let reason) = store.connectionStatus, store.summary == nil {
                offlineBanner(reason)
            } else if case .unauthorized = store.connectionStatus, store.summary == nil {
                offlineBanner("Feed access requires an updated build key.")
            }

            if let summary = store.summary {
                ReadinessHeroSection(readiness: summary.readiness)
                WindowsStripSection(store: store, windows: summary.windows)
                if let shape = summary.hourlyShape, shape.scores.count == 24, shape.grades.count == 24 {
                    HourlyShapeSection(store: store, shape: shape)
                }
                LivePulseSection(
                    store: store,
                    breakouts: summary.hotBreakouts,
                    rivals: summary.activeRivals
                )
                footerStrip(macro: summary.macro)
            } else if case .loading = store.connectionStatus {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text("Connecting to PumpLiveTracker…")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundColor(Theme.secondaryText(scheme))
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 28)
            }
        }
        .padding(12)
        .frame(width: 368)
        .background(Theme.canvas(scheme))
    }

    private var headerStrip: some View {
        HStack(spacing: 8) {
            HStack(spacing: 6) {
                ZStack {
                    RoundedRectangle(cornerRadius: 6)
                        .fill(
                            LinearGradient(
                                colors: [Theme.emerald(scheme), Theme.cyan(scheme)],
                                startPoint: .topLeading,
                                endPoint: .bottomTrailing
                            )
                        )
                        .frame(width: 22, height: 22)
                        .shadow(color: Theme.emerald(scheme).opacity(0.32), radius: 4, y: 1)

                    Image(systemName: "waveform.path.ecg")
                        .font(.system(size: 11, weight: .bold))
                        .foregroundColor(.white)
                }

                Text("PumpLive")
                    .font(.system(size: 14, weight: .heavy))
                    .foregroundColor(Theme.primaryText(scheme))
            }

            syncBadge

            Spacer()

            headerIconButton(
                systemName: store.isPinned ? "pin.fill" : "pin",
                tint: store.isPinned ? Theme.cyan(scheme) : Theme.secondaryText(scheme),
                help: store.isPinned ? "Unpin Floating Window (Esc)" : "Pin Always-On-Top Window"
            ) {
                store.isPinned.toggle()
            }

            headerIconButton(systemName: "arrow.clockwise", help: "Refresh Now") {
                Task { await store.refreshNow(force: true) }
            }

            headerIconButton(
                systemName: (store.alertsEnabled && !store.isSnoozed) ? "bell.fill" : "bell.slash",
                tint: store.isSnoozed
                    ? Theme.amber(scheme)
                    : (store.alertsEnabled ? Theme.emerald(scheme) : Theme.secondaryText(scheme)),
                help: store.isSnoozed
                    ? "Alerts Snoozed (1h) — Right-click to Unmute"
                    : (store.alertsEnabled ? "Alerts Enabled — Right-click to Snooze" : "Alerts Disabled — Right-click to Unmute")
            ) {
                if store.isSnoozed {
                    store.unmuteAlerts()
                } else {
                    store.alertsEnabled.toggle()
                }
            }
            .overlay(alignment: .topTrailing) {
                if store.isSnoozed {
                    Circle()
                        .fill(Theme.amber(scheme))
                        .frame(width: 5, height: 5)
                        .offset(x: 1, y: -1)
                }
            }
            .contextMenu {
                if store.isSnoozed || !store.alertsEnabled {
                    Button("Unmute") {
                        store.unmuteAlerts()
                    }
                }
                Button("Snooze 1 Hour") {
                    store.snooze1Hour()
                }
            }

            headerIconButton(systemName: "gearshape", help: "Settings") {
                store.showingSettings = true
            }

            headerIconButton(systemName: "arrow.up.right.square", help: "Open Web Dashboard") {
                store.openDashboard()
            }
        }
    }

    @ViewBuilder
    private var syncBadge: some View {
        let (text, color): (String, Color) = {
            switch store.connectionStatus {
            case .unauthorized:
                return ("Auth Error", Theme.crimson(scheme))
            case .rateLimited:
                return ("Rate Limited", Theme.amber(scheme))
            case .offline:
                return ("Offline", Theme.crimson(scheme))
            default:
                if let summary = store.summary, summary.feed.status == "stalled" {
                    return ("Feed Delayed", Theme.amber(scheme))
                }
                if let lastSync = store.summary?.feed.lastSyncAgoSec {
                    return ("\(lastSync)s ago", Theme.emerald(scheme))
                }
                if let updated = store.lastUpdatedAt {
                    let ago = max(0, Int(store.now.timeIntervalSince(updated)))
                    return ("\(ago)s ago", Theme.emerald(scheme))
                }
                return ("Connecting", Theme.secondaryText(scheme))
            }
        }()

        HStack(spacing: 4) {
            Circle()
                .fill(color)
                .frame(width: 6, height: 6)
            Text(text)
                .font(.system(size: 10, weight: .semibold))
                .monospacedDigit()
                .foregroundColor(color)
        }
        .padding(.horizontal, 6.5)
        .padding(.vertical, 2.5)
        .background(color.opacity(scheme == .dark ? 0.14 : 0.10))
        .clipShape(Capsule())
    }

    private func offlineBanner(_ reason: String) -> some View {
        HStack(spacing: 10) {
            Image(systemName: "wifi.slash")
                .font(.system(size: 14, weight: .semibold))
                .foregroundColor(Theme.amber(scheme))

            VStack(alignment: .leading, spacing: 2) {
                Text("Unable to Reach Server")
                    .font(.system(size: 11.5, weight: .bold))
                    .foregroundColor(Theme.primaryText(scheme))
                Text(reason)
                    .font(.system(size: 10.5))
                    .foregroundColor(Theme.secondaryText(scheme))
                    .lineLimit(2)
            }

            Spacer(minLength: 4)

            Button("Retry") {
                Task { await store.refreshNow(force: true) }
            }
            .buttonStyle(.bordered)
            .controlSize(.small)
        }
        .padding(10)
        .background(Theme.card(scheme))
        .overlay(
            RoundedRectangle(cornerRadius: 10)
                .stroke(Theme.amber(scheme).opacity(0.45), lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: 10))
    }

    private func footerStrip(macro: MacroInfo) -> some View {
        let solStr: String = {
            guard let price = macro.solPriceUsd else { return "SOL --" }
            if let chg = macro.solChange24hPct {
                let sign = chg >= 0 ? "+" : ""
                return String(format: "SOL $%.2f (%@%.1f%%)", price, sign, chg)
            }
            return String(format: "SOL $%.2f", price)
        }()
        let fgStr = macro.fearGreed.map { "F&G \($0)" } ?? "F&G --"

        return HStack {
            Text("\(solStr) · \(fgStr) · \(macro.activeStreams)/\(macro.liveStreams) Live")
                .font(.system(size: 10, weight: .medium))
                .monospacedDigit()
                .foregroundColor(Theme.secondaryText(scheme))
            Spacer()
        }
        .padding(.horizontal, 2)
    }

    private func headerIconButton(
        systemName: String,
        tint: Color? = nil,
        help: String,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Image(systemName: systemName)
                .font(.system(size: 12, weight: .semibold))
                .foregroundColor(tint ?? Theme.secondaryText(scheme))
                .frame(width: 24, height: 24)
                .background(Theme.card(scheme))
                .overlay(
                    RoundedRectangle(cornerRadius: 6)
                        .stroke(Theme.border(scheme), lineWidth: 1)
                )
                .clipShape(RoundedRectangle(cornerRadius: 6))
        }
        .buttonStyle(.plain)
        .help(help)
    }
}
