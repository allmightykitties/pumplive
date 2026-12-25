import AppKit
import SwiftUI

public struct LivePulseSection: View {
    @ObservedObject public var store: TrackerStore
    public let breakouts: [HotBreakoutItem]
    public let rivals: [ActiveRivalItem]

    @Environment(\.colorScheme) private var scheme
    @State private var copiedMint: String?
    @State private var hoveredMint: String?

    public init(store: TrackerStore, breakouts: [HotBreakoutItem], rivals: [ActiveRivalItem]) {
        self.store = store
        self.breakouts = breakouts
        self.rivals = rivals
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            tabSwitcher

            if store.activeTab == .breakouts {
                breakoutsList
            } else {
                rivalsList
            }
        }
        .padding(10)
        .background(Theme.card(scheme))
        .overlay(
            RoundedRectangle(cornerRadius: 10)
                .stroke(Theme.border(scheme), lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: 10))
    }

    private var tabSwitcher: some View {
        HStack(spacing: 4) {
            tabButton(tab: .breakouts, title: "Hot Breakouts (\(breakouts.count))")
            tabButton(tab: .rivals, title: "Active Rivals (\(rivals.count))")
        }
        .padding(3)
        .background(Theme.subtleCard(scheme))
        .overlay(
            RoundedRectangle(cornerRadius: 8)
                .stroke(Theme.border(scheme), lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: 8))
    }

    private func tabButton(tab: PulseTab, title: String) -> some View {
        let isActive = store.activeTab == tab
        return Button {
            store.activeTab = tab
        } label: {
            Text(title)
                .font(.system(size: 11, weight: isActive ? .semibold : .medium))
                .foregroundColor(isActive ? Theme.primaryText(scheme) : Theme.secondaryText(scheme))
                .frame(maxWidth: .infinity)
                .padding(.vertical, 4.5)
                .background(isActive ? Theme.card(scheme) : Color.clear)
                .clipShape(RoundedRectangle(cornerRadius: 6))
                .shadow(color: isActive && scheme == .light ? Color.black.opacity(0.06) : .clear, radius: 1, y: 1)
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder
    private var breakoutsList: some View {
        let items = Array(breakouts.prefix(5))
        if items.isEmpty {
            emptyState("No breakouts passing threshold")
        } else {
            VStack(spacing: 4) {
                ForEach(Array(items.enumerated()), id: \.element.id) { idx, item in
                    breakoutRow(item, rank: idx + 1)
                }
            }
        }
    }

    @ViewBuilder
    private var rivalsList: some View {
        let items = Array(rivals.prefix(5))
        if items.isEmpty {
            emptyState("No active rivals right now")
        } else {
            VStack(spacing: 4) {
                ForEach(Array(items.enumerated()), id: \.element.id) { idx, item in
                    rivalRow(item, rank: idx + 1)
                }
            }
        }
    }

    private func breakoutRow(_ item: HotBreakoutItem, rank: Int) -> some View {
        let isHovered = hoveredMint == item.mint
        return HStack(spacing: 8) {
            if item.isLive {
                PulsingLiveDot(color: Theme.emerald(scheme))
                    .frame(width: 10)
            } else {
                Text("\(rank)")
                    .font(.system(size: 9.5, weight: .bold))
                    .monospacedDigit()
                    .foregroundColor(Theme.secondaryText(scheme).opacity(0.75))
                    .frame(width: 10)
            }

            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 4) {
                    Text(Formatters.sanitizeTicker(item.ticker))
                        .font(.system(size: 11.5, weight: .bold))
                        .foregroundColor(Theme.primaryText(scheme))
                        .lineLimit(1)

                    if item.isLive {
                        PulsingLiveDot(color: Theme.emerald(scheme))
                    }

                    if item.graduated {
                        Text("GRAD")
                            .font(.system(size: 8.5, weight: .heavy))
                            .foregroundColor(Theme.emerald(scheme))
                            .padding(.horizontal, 4)
                            .padding(.vertical, 1)
                            .background(Theme.emerald(scheme).opacity(0.14))
                            .clipShape(RoundedRectangle(cornerRadius: 3))
                    }
                }
                Text("\(item.ageMin)m · MC \(Formatters.shortUsd(item.mcapUsd))")
                    .font(.system(size: 10))
                    .monospacedDigit()
                    .foregroundColor(Theme.secondaryText(scheme))
            }

            Spacer(minLength: 4)

            VStack(alignment: .trailing, spacing: 1) {
                Text(Formatters.shortUsd(item.volUsd))
                    .font(.system(size: 11.5, weight: .bold))
                    .monospacedDigit()
                    .foregroundColor(Theme.emerald(scheme))
                Text("~\(Formatters.shortUsd(item.estFeesUsd)) fees")
                    .font(.system(size: 9.5, weight: .medium))
                    .monospacedDigit()
                    .foregroundColor(Theme.violet(scheme))
            }

            copyMintButton(item.mint)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 5.5)
        .background(isHovered ? Theme.border(scheme).opacity(scheme == .dark ? 0.95 : 0.70) : Theme.subtleCard(scheme))
        .overlay(
            HStack {
                if rank == 1 {
                    RoundedRectangle(cornerRadius: 1.5)
                        .fill(Theme.emerald(scheme))
                        .frame(width: 2.5)
                        .padding(.vertical, 4)
                }
                Spacer()
            }
        )
        .clipShape(RoundedRectangle(cornerRadius: 7))
        .scaleEffect(isHovered ? 1.008 : 1.0)
        .animation(.easeOut(duration: 0.12), value: isHovered)
        .contentShape(Rectangle())
        .onHover { hovering in
            hoveredMint = hovering ? item.mint : (hoveredMint == item.mint ? nil : hoveredMint)
            if hovering {
                NSCursor.pointingHand.push()
            } else {
                NSCursor.pop()
            }
        }
        .onTapGesture { store.openCoin(item.mint) }
        .contextMenu {
            Button("Open on Pump.fun") { store.openCoin(item.mint) }
            Button("Copy Mint Address") { copyWithFeedback(item.mint) }
        }
    }

    private func rivalRow(_ item: ActiveRivalItem, rank: Int) -> some View {
        let isHovered = hoveredMint == item.mint
        return HStack(spacing: 8) {
            Circle()
                .fill(Theme.cyan(scheme))
                .frame(width: 6, height: 6)

            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 5) {
                    Text(Formatters.sanitizeTicker(item.ticker))
                        .font(.system(size: 11.5, weight: .bold))
                        .foregroundColor(Theme.primaryText(scheme))
                        .lineLimit(1)
                    Text(item.category)
                        .font(.system(size: 9, weight: .semibold))
                        .foregroundColor(Theme.cyan(scheme))
                        .padding(.horizontal, 5)
                        .padding(.vertical, 1)
                        .background(Theme.cyan(scheme).opacity(0.12))
                        .clipShape(Capsule())
                }
                Text("\(item.viewers) viewers · \(item.ageMin)m")
                    .font(.system(size: 10))
                    .monospacedDigit()
                    .foregroundColor(Theme.secondaryText(scheme))
            }

            Spacer(minLength: 4)

            Text(Formatters.shortUsd(item.volUsd))
                .font(.system(size: 11.5, weight: .bold))
                .monospacedDigit()
                .foregroundColor(Theme.primaryText(scheme))

            copyMintButton(item.mint)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 5.5)
        .background(isHovered ? Theme.border(scheme).opacity(scheme == .dark ? 0.95 : 0.70) : Theme.subtleCard(scheme))
        .overlay(
            HStack {
                if rank == 1 {
                    RoundedRectangle(cornerRadius: 1.5)
                        .fill(Theme.emerald(scheme))
                        .frame(width: 2.5)
                        .padding(.vertical, 4)
                }
                Spacer()
            }
        )
        .clipShape(RoundedRectangle(cornerRadius: 7))
        .scaleEffect(isHovered ? 1.008 : 1.0)
        .animation(.easeOut(duration: 0.12), value: isHovered)
        .contentShape(Rectangle())
        .onHover { hovering in
            hoveredMint = hovering ? item.mint : (hoveredMint == item.mint ? nil : hoveredMint)
            if hovering {
                NSCursor.pointingHand.push()
            } else {
                NSCursor.pop()
            }
        }
        .onTapGesture { store.openCoin(item.mint) }
        .contextMenu {
            Button("Open on Pump.fun") { store.openCoin(item.mint) }
            Button("Copy Mint Address") { copyWithFeedback(item.mint) }
        }
    }

    private func copyMintButton(_ mint: String) -> some View {
        let isCopied = copiedMint == mint
        return Button {
            copyWithFeedback(mint)
        } label: {
            Image(systemName: isCopied ? "checkmark" : "doc.on.doc")
                .font(.system(size: 10, weight: isCopied ? .bold : .medium))
                .foregroundColor(isCopied ? Theme.emerald(scheme) : Theme.secondaryText(scheme))
                .frame(width: 20, height: 20)
                .scaleEffect(isCopied ? 1.12 : 1.0)
        }
        .buttonStyle(.plain)
        .help("Copy Mint Address")
    }

    private func copyWithFeedback(_ mint: String) {
        store.copyMint(mint)
        withAnimation(.easeInOut(duration: 0.15)) {
            copiedMint = mint
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
            if copiedMint == mint {
                withAnimation(.easeInOut(duration: 0.15)) {
                    copiedMint = nil
                }
            }
        }
    }

    private func emptyState(_ text: String) -> some View {
        Text(text)
            .font(.system(size: 11, weight: .medium))
            .foregroundColor(Theme.secondaryText(scheme))
            .frame(maxWidth: .infinity)
            .padding(.vertical, 14)
    }
}

private struct PulsingLiveDot: View {
    let color: Color

    var body: some View {
        ZStack {
            Circle()
                .fill(color.opacity(0.28))
                .frame(width: 10, height: 10)
            Circle()
                .fill(color)
                .frame(width: 6, height: 6)
        }
    }
}
