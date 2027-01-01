import Foundation

/// Stored values are font family names; empty means the default (system font
/// for the body, the body font for headings).
enum PreviewFont {
    static let bodyKey = "bodyFont"
    static let headingKey = "headingFont"
    static let codeKey = "codeFont"
    static let defaultCodeFont = "Menlo"

    /// Same as quikan-base.css's default; also covers characters the chosen font lacks (Japanese and the like).
    static let bodyFallback = "-apple-system, BlinkMacSystemFont, \"Segoe UI\", Helvetica, Arial, sans-serif"
    static let codeFallback = "Menlo, \"SF Mono\", \"JetBrains Mono\", monospace"

    static func bodyCSS(_ family: String) -> String {
        family.isEmpty ? bodyFallback : "\(quoted(family)), \(bodyFallback)"
    }

    static func headingCSS(_ family: String) -> String {
        family.isEmpty ? "var(--body-font)" : "\(quoted(family)), \(bodyFallback)"
    }

    static func codeCSS(_ family: String) -> String {
        family.isEmpty ? codeFallback : "\(quoted(family)), \(codeFallback)"
    }

    struct CodeFontChoices: Equatable {
        /// A saved font not installed on this Mac, shown first so the menu never shows a blank.
        var unavailable: String?
        var monospaced: [String]
        var others: [String]
    }

    static func codeFontChoices(families: [String], monospaced: Set<String>, current: String) -> CodeFontChoices {
        CodeFontChoices(
            unavailable: current.isEmpty || families.contains(current) ? nil : current,
            monospaced: families.filter { monospaced.contains($0) },
            others: families.filter { !monospaced.contains($0) }
        )
    }

    /// Passed to Quikan.setFonts as an argument, so quotes in a font name
    /// cannot break out of a script.
    struct Stacks: Equatable {
        var body: String
        var heading: String
        var code: String
    }

    static func stacks(body: String, heading: String, code: String) -> Stacks {
        Stacks(body: bodyCSS(body), heading: headingCSS(heading), code: codeCSS(code))
    }

    static func stacks(defaults: UserDefaults = .standard) -> Stacks {
        stacks(
            body: defaults.string(forKey: bodyKey) ?? "",
            heading: defaults.string(forKey: headingKey) ?? "",
            code: defaults.string(forKey: codeKey) ?? defaultCodeFont
        )
    }

    private static func quoted(_ family: String) -> String {
        let escaped = family
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "\"", with: "\\\"")
        return "\"\(escaped)\""
    }
}
