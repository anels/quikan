import AppKit
import os
import WebKit

/// Each case maps to one `Quikan.*` function in quikan.js, or to a WKWebView
/// property for the native cases, so the view model never builds JavaScript.
///
/// Invariant: a command is fire-and-forget. The page answers through the
/// message handlers in WebRendererView, never through a return value.
enum RendererCommand: Equatable {
    /// The next content belongs to another document.
    case newDocument
    /// `line`, from 1, is shown once the text is drawn.
    case setContent(markdown: String, bracketDelimiters: Bool = false, line: Int? = nil)
    /// From 1.
    case scrollToLine(Int)
    /// Dark cannot be told from the name, so it is explicit.
    case setTheme(cssFileName: String, isDark: Bool)
    case setFontSize(Int)
    /// nil removes the reading column limit.
    case setPageWidth(Int?)
    case setFonts(PreviewFont.Stacks)
    case setMathOptions(bracketDelimiters: Bool)
    case setFrontMatterShown(Bool)
    case setBaseURL(String)
    /// The strings the page draws itself, keyed as `UI_DEFAULTS` in quikan-text.js.
    case setUILanguage([String: String])
    case setPDFPageSize(PDFPageSize)
    case setReadingStyle(ReadingStyle)
    case setScrollSyncEnabled(Bool, tasksEditable: Bool)
    case syncFromEditor(line: Int, fraction: Double)
    case search(query: String, scroll: Bool)
    case searchNext
    case searchPrevious
    case clearSearch
    case restoreReadingPosition(ReadingPosition, trusted: Bool)
    case scrollToAnchor(String)
    case scrollHeading(Int)

    /// Makes pages loaded later (a reload, crash recovery) start in this theme.
    case installInitialTheme(MarkdownTheme)
    case setUnderPageBackground(MarkdownTheme)
}

/// The one seam between render state and the page. Production uses
/// `WKWebViewRendererBridge`; tests use an in-memory recorder.
@MainActor
protocol RendererBridge: AnyObject {
    /// Delivers a command in order. Never throws or blocks; a dead or missing
    /// page drops it, and the failure is only logged.
    func send(_ command: RendererCommand)
    func cancelReadingSave(completion: @escaping @MainActor () -> Void)
    func returnToPlace(_ position: ReadingPosition, completion: @escaping @MainActor (ReadingPosition?) -> Void)
    func replaceDocument(captureOutgoing: @escaping @MainActor (ReadingPosition) -> Void)
}

extension RendererBridge {
    func replaceDocument(captureOutgoing _: @escaping @MainActor (ReadingPosition) -> Void) {
        send(.newDocument)
    }
}

/// An async script body plus the named arguments it reads. Values travel as
/// arguments, never spliced into the source, so document-derived text cannot
/// break out of a string literal.
struct RendererScriptCall {
    var body: String
    var arguments: [String: Any]
    /// What a failed call is logged as: the `Quikan.*` function the body
    /// calls unless given. Safe to log, as values travel in `arguments`.
    var name: String

    init(body: String, arguments: [String: Any], name: String? = nil) {
        self.body = body
        self.arguments = arguments
        self.name = name ?? Self.quikanFunction(in: body)
    }

    private static func quikanFunction(in body: String) -> String {
        guard let start = body.range(of: "Quikan.")?.upperBound,
              let end = body[start...].firstIndex(of: "(")
        else { return "script" }
        return String(body[start..<end])
    }
}

extension RendererCommand {
    /// nil for native commands.
    var scriptCall: RendererScriptCall? {
        switch self {
        case .newDocument:
            // It starts at its top, not where the last one was read.
            return .init(body: "Quikan.newDocument(); window.scrollTo(0, 0);", arguments: [:])
        case .setContent(let markdown, let bracketDelimiters, let line):
            let revision = ReadingPosition.revision(of: markdown, bracketDelimiters: bracketDelimiters)
            var arguments: [String: Any] = ["markdown": markdown, "revision": revision.base64EncodedString()]
            guard let line else {
                return .init(body: "await Quikan.setContent(markdown, undefined, revision);", arguments: arguments)
            }
            arguments["line"] = line
            return .init(body: "await Quikan.setContent(markdown, line, revision);", arguments: arguments)
        case .scrollToLine(let line):
            return .init(body: "Quikan.scrollToLine(line, true);", arguments: ["line": line])
        case .setTheme(let css, let isDark):
            return .init(body: "Quikan.setTheme(cssFileName, isDark);", arguments: ["cssFileName": css, "isDark": isDark])
        case .setFontSize(let size):
            return .init(body: "Quikan.setFontSize(size);", arguments: ["size": size])
        case .setPageWidth(let width):
            return .init(body: "Quikan.setPageWidth(width);", arguments: ["width": width.map(NSNumber.init(value:)) ?? NSNull()])
        case .setFonts(let stacks):
            return .init(
                body: "Quikan.setFonts(fonts);",
                arguments: ["fonts": ["body": stacks.body, "heading": stacks.heading, "code": stacks.code]]
            )
        case .setMathOptions(let bracketDelimiters):
            return .init(
                body: "Quikan.setMathOptions({ bracketDelimiters: bracketDelimiters });",
                arguments: ["bracketDelimiters": bracketDelimiters]
            )
        case .setFrontMatterShown(let shown):
            return .init(body: "Quikan.setFrontMatterShown(shown);", arguments: ["shown": shown])
        case .setUILanguage(let strings):
            return .init(body: "Quikan.setUILanguage(strings);", arguments: ["strings": strings])
        case .setBaseURL(let url):
            return .init(body: "Quikan.setBaseURL(url);", arguments: ["url": url])
        case .setPDFPageSize(let size):
            return .init(
                body: """
                let el = document.getElementById('quikan-page-style');
                if (!el) { el = document.createElement('style'); el.id = 'quikan-page-style'; document.head.appendChild(el); }
                el.textContent = css;
                """,
                arguments: ["css": "@page { size: \(size.cssSize); margin: 15mm; }"],
                name: "setPDFPageSize"
            )
        case .setReadingStyle(let style):
            return .init(body: "Quikan.setReadingStyle(style);", arguments: ["style": [
                "lineHeight": style.lineHeight, "paragraphSpacing": style.paragraphSpacing.rawValue,
                "wrapCodeBlocks": style.wrapCodeBlocks
            ]])
        case .setScrollSyncEnabled(let enabled, let tasksEditable):
            return .init(
                body: "Quikan.setScrollSyncEnabled(enabled, false, tasksEditable);",
                arguments: ["enabled": enabled, "tasksEditable": tasksEditable]
            )
        case .syncFromEditor(let line, let fraction):
            return .init(body: "Quikan.syncFromEditor(line, fraction);", arguments: ["line": line, "fraction": fraction])
        case .search(let query, let scroll):
            return .init(body: "Quikan.search(query, scroll, { highlightCurrent: scroll });", arguments: ["query": query, "scroll": scroll])
        case .searchNext:
            return .init(body: "Quikan.searchNext();", arguments: [:])
        case .searchPrevious:
            return .init(body: "Quikan.searchPrevious();", arguments: [:])
        case .clearSearch:
            return .init(body: "Quikan.clearSearch();", arguments: [:])
        case .restoreReadingPosition(let position, let trusted):
            var payload = position.payload
            payload["trusted"] = trusted
            return .init(body: "Quikan.restoreReadingPosition(position);", arguments: ["position": payload])
        case .scrollToAnchor(let anchor):
            return .init(body: "Quikan.scrollToAnchor(anchor, true);", arguments: ["anchor": anchor])
        case .scrollHeading(let direction):
            return .init(body: "Quikan.scrollHeading(dir);", arguments: ["dir": direction])
        case .installInitialTheme, .setUnderPageBackground:
            return nil
        }
    }
}

@MainActor
final class WKWebViewRendererBridge: RendererBridge {
    /// Measure the unconstrained column after WebKit accounts for padding and scrollbars.
    static func availableWidth(in webView: WKWebView) async -> Int? {
        let script = """
            const body = document.body;
            const style = getComputedStyle(body);
            return Math.max(0, Math.floor(body.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)));
            """
        return try? await webView.callAsyncJavaScript(script, contentWorld: .page) as? Int
    }

    private weak var webView: WKWebView?

    // Logs carry only the function name and the error code, never argument
    // values or the exception text, which can quote the document.
    private static let log = Logger(
        subsystem: Bundle.main.bundleIdentifier ?? "Quikan",
        category: "renderer"
    )

    init(webView: WKWebView) {
        self.webView = webView
    }

    func cancelReadingSave(completion: @escaping @MainActor () -> Void) {
        guard let webView else { completion(); return }
        webView.callAsyncJavaScript("Quikan.cancelReadingSave();", arguments: [:], in: nil, in: .page) { _ in completion() }
    }

    func replaceDocument(captureOutgoing: @escaping @MainActor (ReadingPosition) -> Void) {
        webView?.callAsyncJavaScript(
            "const place = Quikan.newDocument(true); window.scrollTo(0, 0); return place;",
            arguments: [:], in: nil, in: .page
        ) { result in
            guard case let .success(body) = result, let position = ReadingPosition(body) else { return }
            captureOutgoing(position)
        }
    }

    func returnToPlace(_ position: ReadingPosition, completion: @escaping @MainActor (ReadingPosition?) -> Void) {
        guard let webView else { completion(nil); return }
        var payload = position.payload
        payload["trusted"] = true
        // Snapshot and move in one turn, before another scroll can intervene.
        webView.callAsyncJavaScript(
            "return Quikan.returnToPlace(position, true);",
            arguments: ["position": payload], in: nil, in: .page
        ) { result in
            guard case let .success(body) = result else { completion(nil); return }
            completion(ReadingPosition(body))
        }
    }

    func send(_ command: RendererCommand) {
        guard let webView else { return }
        switch command {
        case .installInitialTheme(let theme):
            let controller = webView.configuration.userContentController
            controller.removeAllUserScripts()
            controller.addUserScript(WKUserScript(
                source: RenderViewModel.initialThemeScriptSource(for: theme),
                injectionTime: .atDocumentStart,
                forMainFrameOnly: true
            ))
        case .setUnderPageBackground(let theme):
            // drawsBackground stays false: the page owns its own background.
            webView.underPageBackgroundColor = NSColor(theme.backgroundColor)
        default:
            guard let call = command.scriptCall else { return }
            let name = call.name
            webView.callAsyncJavaScript(call.body, arguments: call.arguments, in: nil, in: .page) { result in
                // Info, not error: a command sent while the page loads or after
                // a crash fails too, and the next render resends the state.
                guard case .failure(let failure) = result else { return }
                let nsError = failure as NSError
                Self.log.info("Renderer command \(name, privacy: .public) failed: \(nsError.domain, privacy: .public) \(nsError.code, privacy: .public)")
            }
        }
    }
}
