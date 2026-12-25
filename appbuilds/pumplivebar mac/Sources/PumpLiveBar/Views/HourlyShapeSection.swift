import SwiftUI

public struct HourlyShapeSection: View {
    @ObservedObject public var store: TrackerStore
    public let shape: HourlyShape

    @Environment(\.colorScheme) private var scheme
    @State private var hoveredHour: Int?

    public init(store: TrackerStore, shape: HourlyShape) {
        self.store = store
        self.shape = shape
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            headerRow

            HStack(alignment: .bottom, spacing: 2.5) {
                ForEach(0..<24, id: \.self) { hour in
                    barView(for: hour)
                }
            }
            .frame(height: 35)

            axisRow
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .background(Theme.card(scheme))
        .overlay(
            RoundedRectangle(cornerRadius: 10)
                .stroke(Theme.border(scheme), lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: 10))
    }

    private var headerRow: some View {
        HStack(spacing: 6) {
            Text("24H SHAPE")
                .font(.system(size: 9.5, weight: .bold))
                .tracking(0.5)
                .foregroundColor(Theme.secondaryText(scheme))

            Spacer()

            let activeHour = hoveredHour ?? store.highlightedHourLocal
            if let h = activeHour, h >= 0, h < shape.scores.count, h < shape.grades.count {
                let sc = shape.scores[h]
                let gr = shape.grades[h]
                let color = sc == nil ? Theme.secondaryText(scheme) : Theme.gradeColor(gr, scheme: scheme)
                let tag: String? = h == shape.peakHourLocal ? "PEAK" : (h == shape.nextHourLocal ? "NEXT" : (h == shape.currentHourLocal ? "NOW" : nil))
                let pillText = [formatHour(h), sc.map { "\(gr) \($0)" } ?? "No data", tag].compactMap { $0 }.joined(separator: " · ")

                Text(pillText)
                    .font(.system(size: 9.5, weight: .bold))
                    .monospacedDigit()
                    .foregroundColor(color)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 1.5)
                    .background(color.opacity(scheme == .dark ? 0.16 : 0.10))
                    .clipShape(Capsule())
            } else {
                HStack(spacing: 8) {
                    legendItem(color: nowAccentColor, label: "NOW")
                    if shape.nextHourLocal != nil {
                        legendItem(color: Theme.cyan(scheme), label: "NEXT")
                    }
                    if shape.peakHourLocal != nil {
                        legendItem(color: Theme.emerald(scheme), label: "PEAK")
                    }
                }
            }
        }
    }

    private var nowAccentColor: Color {
        scheme == .dark ? Theme.amber(scheme) : Color(red: 0.263, green: 0.220, blue: 0.792) // Indigo-700 in Light, Amber in Dark
    }

    private func legendItem(color: Color, label: String) -> some View {
        HStack(spacing: 3) {
            Circle()
                .fill(color)
                .frame(width: 4.5, height: 4.5)
            Text(label)
                .font(.system(size: 8.5, weight: .semibold))
                .foregroundColor(Theme.secondaryText(scheme))
        }
    }

    private func barView(for hour: Int) -> some View {
        let score = shape.scores[hour]
        let grade = shape.grades[hour]
        let isNow = hour == shape.currentHourLocal
        let isNext = hour == shape.nextHourLocal
        let isPeak = hour == shape.peakHourLocal
        let activeHour = hoveredHour ?? store.highlightedHourLocal
        let isHovered = hour == activeHour

        let validScores = shape.scores.compactMap { $0 }
        let minScore = validScores.min() ?? 40
        let maxScore = validScores.max() ?? 80
        let floorVal = Double(min(40, minScore - 5))
        let ceilVal = Double(max(80, maxScore))
        let span = max(1.0, ceilVal - floorVal)

        let barHeight: CGFloat = {
            guard let sc = score else { return 2 }
            let t = max(0.0, min(1.0, (Double(sc) - floorVal) / span))
            return CGFloat(5.0 + t * 23.0)
        }()

        let baseColor: Color = {
            guard score != nil else { return Theme.border(scheme) }
            if isPeak { return Theme.emerald(scheme) }
            if isNext { return Theme.cyan(scheme) }
            return Theme.gradeColor(grade, scheme: scheme)
        }()

        let opacity: Double = {
            if isHovered { return 1.0 }
            if activeHour != nil { return 0.45 }
            if isNow || isNext || isPeak { return 1.0 }
            return scheme == .dark ? 0.75 : 0.80
        }()

        return VStack(spacing: 1.5) {
            Spacer(minLength: 0)
            if isNow {
                Circle()
                    .fill(nowAccentColor)
                    .frame(width: 3, height: 3)
                    .shadow(color: nowAccentColor.opacity(0.6), radius: 2)
            }
            RoundedRectangle(cornerRadius: 1.5)
                .fill(
                    LinearGradient(
                        colors: [baseColor.opacity(opacity), baseColor.opacity(opacity * 0.55)],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                )
                .frame(height: barHeight)
                .overlay(
                    RoundedRectangle(cornerRadius: 1.5)
                        .stroke(isNow ? nowAccentColor : Color.clear, lineWidth: isNow ? 1.5 : 0)
                )

            Circle()
                .fill(isNow ? nowAccentColor : (isNext ? Theme.cyan(scheme) : (isPeak ? Theme.emerald(scheme) : Color.clear)))
                .frame(width: 3, height: 3)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .contentShape(Rectangle())
        .onHover { hovering in
            hoveredHour = hovering ? hour : (hoveredHour == hour ? nil : hoveredHour)
        }
    }

    private var axisRow: some View {
        let anchors: [(Int, String)] = store.use24Hour
            ? [(0, "00"), (6, "06"), (12, "12"), (18, "18"), (23, "23")]
            : [(0, "12a"), (6, "6a"), (12, "12p"), (18, "6p"), (23, "11p")]

        return GeometryReader { geo in
            let w = geo.size.width
            ZStack {
                ForEach(anchors, id: \.0) { idx, lbl in
                    let rawX = (CGFloat(idx) + 0.5) / 24.0 * w
                    let clampedX = idx == 0 ? max(10, rawX) : (idx == 23 ? min(w - 10, rawX) : rawX)
                    Text(lbl)
                        .font(.system(size: 8.5, weight: .medium))
                        .monospacedDigit()
                        .foregroundColor(Theme.secondaryText(scheme).opacity(0.8))
                        .position(x: clampedX, y: 5.5)
                }
            }
        }
        .frame(height: 11)
    }

    private func formatHour(_ hour: Int) -> String {
        let h = ((hour % 24) + 24) % 24
        if store.use24Hour {
            return String(format: "%02d:00", h)
        }
        let suffix = h >= 12 ? "PM" : "AM"
        let h12 = h % 12 == 0 ? 12 : h % 12
        return "\(h12):00 \(suffix)"
    }
}
