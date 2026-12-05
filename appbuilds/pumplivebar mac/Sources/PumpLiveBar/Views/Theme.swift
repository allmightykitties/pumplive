import AppKit
import SwiftUI

public enum Theme {
    public static func canvas(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color(red: 0.035, green: 0.051, blue: 0.078) : Color(red: 0.945, green: 0.961, blue: 0.976)
    }

    public static func card(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color(red: 0.067, green: 0.094, blue: 0.153) : Color.white
    }

    public static func subtleCard(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color(red: 0.086, green: 0.122, blue: 0.188) : Color(red: 0.973, green: 0.980, blue: 0.988)
    }

    public static func border(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color.white.opacity(0.08) : Color(red: 0.886, green: 0.910, blue: 0.941)
    }

    public static func primaryText(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color(red: 0.945, green: 0.961, blue: 0.976) : Color(red: 0.059, green: 0.090, blue: 0.165)
    }

    public static func secondaryText(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color(red: 0.580, green: 0.639, blue: 0.722) : Color(red: 0.278, green: 0.333, blue: 0.412)
    }

    public static func emerald(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color(red: 0.063, green: 0.725, blue: 0.506) : Color(red: 0.016, green: 0.471, blue: 0.341)
    }

    public static func cyan(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color(red: 0.220, green: 0.741, blue: 0.973) : Color(red: 0.012, green: 0.412, blue: 0.631)
    }

    public static func amber(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color(red: 0.984, green: 0.749, blue: 0.141) : Color(red: 0.706, green: 0.325, blue: 0.035)
    }

    public static func crimson(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color(red: 0.973, green: 0.443, blue: 0.443) : Color(red: 0.725, green: 0.110, blue: 0.110)
    }

    public static func violet(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color(red: 0.753, green: 0.518, blue: 0.988) : Color(red: 0.427, green: 0.157, blue: 0.851)
    }

    public static func signalColor(_ status: String, scheme: ColorScheme) -> Color {
        switch status {
        case "ok": return emerald(scheme)
        case "warn": return amber(scheme)
        case "bad": return crimson(scheme)
        default: return secondaryText(scheme)
        }
    }

    public static func verdictColor(_ verdict: String, scheme: ColorScheme) -> Color {
        switch verdict.uppercased() {
        case "SAFE": return emerald(scheme)
        case "CAUTION": return amber(scheme)
        default: return crimson(scheme)
        }
    }

    public static func gradeColor(_ grade: String, scheme: ColorScheme) -> Color {
        if grade.hasPrefix("A") { return emerald(scheme) }
        if grade == "B" { return cyan(scheme) }
        if grade == "C" { return amber(scheme) }
        return crimson(scheme)
    }

    public static func nsToneColor(_ tone: SemanticTone) -> NSColor {
        switch tone {
        case .emerald: return NSColor.systemGreen
        case .amber: return NSColor.systemOrange
        case .crimson: return NSColor.systemRed
        case .gray: return NSColor.systemGray
        }
    }
}
