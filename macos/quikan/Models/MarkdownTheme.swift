import Foundation
import SwiftUI

enum PDFPageSize: String, CaseIterable {
    case a4
    case letter
    case a3

    var displayName: String {
        switch self {
        case .a4: "A4"
        case .letter: "Letter"
        case .a3: "A3"
        }
    }

    var cssSize: String {
        switch self {
        case .a4: "210mm 297mm"
        case .letter: "8.5in 11in"
        case .a3: "297mm 420mm"
        }
    }

    /// 1pt = 1/72 inch, 1mm = 72/25.4 pt
    var pointSize: CGSize {
        switch self {
        case .a4: CGSize(width: 595.28, height: 841.89)
        case .letter: CGSize(width: 612.0, height: 792.0)
        case .a3: CGSize(width: 841.89, height: 1190.55)
        }
    }
}

struct MarkdownTheme: Identifiable, Hashable {
    let id: String
    let displayName: String
    let cssFileName: String
    let isDark: Bool
    /// Same value as --bg-color in the theme's CSS, used to paint behind the web view.
    let backgroundHex: String

    static let all: [MarkdownTheme] = [
        MarkdownTheme(
            id: "github-light",
            displayName: "GitHub Light",
            cssFileName: "github-light",
            isDark: false,
            backgroundHex: "#ffffff"
        ),
        MarkdownTheme(
            id: "github-dark",
            displayName: "GitHub Dark",
            cssFileName: "github-dark",
            isDark: true,
            backgroundHex: "#0d1117"
        ),
        MarkdownTheme(
            id: "solarized-light",
            displayName: "Solarized Light",
            cssFileName: "solarized-light",
            isDark: false,
            backgroundHex: "#fdf6e3"
        ),
        MarkdownTheme(
            id: "solarized-dark",
            displayName: "Solarized Dark",
            cssFileName: "solarized-dark",
            isDark: true,
            backgroundHex: "#002b36"
        ),
        MarkdownTheme(
            id: "dracula",
            displayName: "Dracula",
            cssFileName: "dracula",
            isDark: true,
            backgroundHex: "#282a36"
        ),
        MarkdownTheme(
            id: "nord",
            displayName: "Nord",
            cssFileName: "nord",
            isDark: true,
            backgroundHex: "#2e3440"
        ),
        MarkdownTheme(
            id: "one-light",
            displayName: "One Light",
            cssFileName: "one-light",
            isDark: false,
            backgroundHex: "#fafafa"
        ),
        MarkdownTheme(
            id: "one-dark",
            displayName: "One Dark",
            cssFileName: "one-dark",
            isDark: true,
            backgroundHex: "#282c34"
        ),
        MarkdownTheme(
            id: "catppuccin-latte",
            displayName: "Catppuccin Latte",
            cssFileName: "catppuccin-latte",
            isDark: false,
            backgroundHex: "#eff1f5"
        ),
        MarkdownTheme(
            id: "catppuccin-mocha",
            displayName: "Catppuccin Mocha",
            cssFileName: "catppuccin-mocha",
            isDark: true,
            backgroundHex: "#1e1e2e"
        ),
        MarkdownTheme(
            id: "gruvbox-light",
            displayName: "Gruvbox Light",
            cssFileName: "gruvbox-light",
            isDark: false,
            backgroundHex: "#fbf1c7"
        ),
        MarkdownTheme(
            id: "gruvbox-dark",
            displayName: "Gruvbox Dark",
            cssFileName: "gruvbox-dark",
            isDark: true,
            backgroundHex: "#282828"
        ),
        MarkdownTheme(
            id: "tokyo-night",
            displayName: "Tokyo Night",
            cssFileName: "tokyo-night",
            isDark: true,
            backgroundHex: "#1a1b26"
        ),
        MarkdownTheme(
            id: "rose-pine",
            displayName: "Rosé Pine",
            cssFileName: "rose-pine",
            isDark: true,
            backgroundHex: "#191724"
        ),
        MarkdownTheme(
            id: "monokai",
            displayName: "Monokai",
            cssFileName: "monokai",
            isDark: true,
            backgroundHex: "#272822"
        ),
        MarkdownTheme(
            id: "ayu-dark",
            displayName: "Ayu Dark",
            cssFileName: "ayu-dark",
            isDark: true,
            backgroundHex: "#0b0e14"
        ),
    ]

    static let githubLight = all[0]
    static let githubDark = all[1]

    static let lightThemes: [MarkdownTheme] = all.filter { !$0.isDark }
    static let darkThemes: [MarkdownTheme] = all.filter(\.isDark)

    static func withId(_ id: String?) -> MarkdownTheme? {
        guard let id else { return nil }
        return all.first { $0.id == id }
    }

    var backgroundColor: Color {
        let digits = backgroundHex.drop { $0 == "#" }
        guard digits.count == 6, let value = UInt32(digits, radix: 16) else { return .clear }
        return Color(
            .sRGB,
            red: Double((value >> 16) & 0xFF) / 255,
            green: Double((value >> 8) & 0xFF) / 255,
            blue: Double(value & 0xFF) / 255,
            opacity: 1
        )
    }
}

struct ThemePreference: Equatable {
    var followsSystem: Bool
    var fixed: MarkdownTheme
    var light: MarkdownTheme
    var dark: MarkdownTheme

    static let followKey = "followSystemAppearance"
    static let fixedKey = "selectedThemeId"
    static let lightKey = "lightThemeId"
    static let darkKey = "darkThemeId"

    /// Missing new keys are derived from the legacy selectedThemeId. Never writes back.
    static func load(from settings: UserDefaults) -> ThemePreference {
        let legacy = MarkdownTheme.withId(settings.string(forKey: fixedKey))

        var light = MarkdownTheme.githubLight
        var dark = MarkdownTheme.githubDark
        if let legacy {
            if legacy.isDark { dark = legacy } else { light = legacy }
        }
        if let saved = MarkdownTheme.withId(settings.string(forKey: lightKey)), !saved.isDark {
            light = saved
        }
        if let saved = MarkdownTheme.withId(settings.string(forKey: darkKey)), saved.isDark {
            dark = saved
        }

        let follows: Bool
        if settings.object(forKey: followKey) == nil {
            // GitHub Light / Dark (or no choice) already followed the appearance: keep doing so.
            follows = legacy == nil || legacy == .githubLight || legacy == .githubDark
        } else {
            follows = settings.bool(forKey: followKey)
        }
        return ThemePreference(followsSystem: follows, fixed: legacy ?? .githubLight, light: light, dark: dark)
    }

    func save(to settings: UserDefaults) {
        settings.set(followsSystem, forKey: Self.followKey)
        settings.set(fixed.id, forKey: Self.fixedKey)
        settings.set(light.id, forKey: Self.lightKey)
        settings.set(dark.id, forKey: Self.darkKey)
    }

    var rememberedThemes: String {
        String(format: NSLocalizedString("remembered_themes", comment: ""), light.displayName, dark.displayName)
    }

    func theme(systemIsDark: Bool) -> MarkdownTheme {
        guard followsSystem else { return fixed }
        return systemIsDark ? dark : light
    }
}
