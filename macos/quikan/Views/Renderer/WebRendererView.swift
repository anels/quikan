import os
import SwiftUI
import UniformTypeIdentifiers
import WebKit

extension Notification.Name {
    static let openLocalDocument = Notification.Name("Quikan.openLocalDocument")
}

/// Raw values are the handler names quikan.js posts to.
enum RendererMessage: String, CaseIterable {
    case headingsExtracted
    case currentHeadingChanged
    case renderComplete
    case renderFailed
    case linkHovered
    case linkClicked
    case searchResultsChanged
    case scrollSync
    case taskToggled
    case readingPositionSaved
    case jumped
}

/// A click on the task drawn from `line` (from 0), which read `text` then.
struct TaskToggle: Equatable {
    let line: Int
    let text: String
    let checked: Bool
}

/// Decoders return nil for a malformed payload. No WebKit dependency, so they
/// are unit-testable.
enum RendererPayload {
    /// Heading entries missing a field or carrying a wrong type are skipped.
    /// Returns nil only when the body is not an array of dictionaries.
    static func decodeHeadings(_ body: Any) -> [TOCItem]? {
        guard let array = body as? [[String: Any]] else { return nil }
        return array.compactMap { dict in
            guard let level = dict["level"] as? Int,
                  let title = dict["title"] as? String,
                  let anchor = dict["anchor"] as? String
            else { return nil }
            return TOCItem(level: level, title: title, anchor: anchor)
        }
    }

    static func decodeSearchStatus(_ body: Any, headings: [TOCItem] = []) -> SearchStatus? {
        guard let dict = body as? [String: Any],
              let current = dict["current"] as? Int,
              let total = dict["total"] as? Int
        else { return nil }
        let section = (dict["heading"] as? String).flatMap { anchor in
            headings.first { $0.matchesAnchor(anchor) }
        }
        return SearchStatus(current: current, total: total, section: section?.title, anchor: section?.anchor)
    }

    static func decodeScroll(_ body: Any) -> Double? {
        guard let dict = body as? [String: Any],
              let line = dict["line"] as? Double
        else { return nil }
        return line
    }

    static func decodeTaskToggle(_ body: Any) -> TaskToggle? {
        guard let dict = body as? [String: Any],
              let line = dict["line"] as? Int, line >= 0,
              let text = dict["text"] as? String,
              let checked = dict["checked"] as? Bool
        else { return nil }
        return TaskToggle(line: line, text: text, checked: checked)
    }

    /// A missing or non-string reason decodes as "unknown".
    static func decodeRenderFailure(_ body: Any) -> String {
        body as? String ?? "unknown"
    }

    /// A missing flag decodes as false.
    static func decodeRenderComplete(_ body: Any) -> Bool {
        (body as? [String: Any])?["hasDiagrams"] as? Bool ?? false
    }

    // A retained page reports no new revision. Accept only a SHA-256 digest.
    static func decodeRevision(_ body: Any) -> Data? {
        guard let value = (body as? [String: Any])?["revision"] as? String,
              value.utf8.count == 44, let data = Data(base64Encoded: value), data.count == 32 else { return nil }
        return data
    }
}

enum LinkDestination: Equatable {
    /// A local Markdown file, opened in Quikan.
    case document
    /// Handed to the system's default app.
    case external
    /// Shown in Finder instead of opened: a local file whose type could run.
    case reveal
    case ignored

    /// The local file types a click may hand to another app. Everything else
    /// (a .command, .app or .terminal script beside a README) is only revealed,
    /// so a link can never start a program. Must match `is_safe_to_open` in
    /// windows/src-tauri/src/paths.rs; that file's test reads this line and
    /// fails when the two lists drift apart.
    static let safeToOpenExtensions: Set<String> = ["png", "jpg", "jpeg", "gif", "webp", "pdf", "txt"]

    /// - Parameter allowsLocalFiles: whether other local files may be handed
    ///   to the system. Only a click the page reports allows it; the web
    ///   view's own navigations do not.
    static func of(_ url: URL, allowsLocalFiles: Bool) -> LinkDestination {
        let scheme = url.scheme?.lowercased()
        if scheme == "file", UTType.markdownExtensions.contains(url.pathExtension.lowercased()) {
            return .document
        }
        guard WebRendererView.Coordinator.isOpenableLinkURL(url),
              allowsLocalFiles || scheme != "file"
        else { return .ignored }
        if scheme == "file", !isSafeToOpen(url) {
            return .reveal
        }
        return .external
    }

    /// The system opens what a symlink or a Finder alias leads to, so the name
    /// on the link is not enough.
    private static func isSafeToOpen(_ url: URL) -> Bool {
        let target = url.resolvingSymlinksInPath()
        let isAlias = (try? target.resourceValues(forKeys: [.isAliasFileKey]))?.isAliasFile ?? false
        return !isAlias && [url, target].allSatisfy {
            safeToOpenExtensions.contains($0.pathExtension.lowercased())
        }
    }

    func open(_ url: URL) {
        switch self {
        case .document: NotificationCenter.default.post(name: .openLocalDocument, object: url)
        case .external: NSWorkspace.shared.open(url)
        case .reveal: NSWorkspace.shared.activateFileViewerSelecting([url])
        case .ignored: break
        }
    }
}

struct WebRendererView: NSViewRepresentable {
    @ObservedObject var renderVM: RenderViewModel
    @ObservedObject var sidebarVM: SidebarViewModel

    func makeCoordinator() -> Coordinator {
        Coordinator(renderVM: renderVM, sidebarVM: sidebarVM)
    }

enum RendererProcessPool {
    static let shared = WKProcessPool()
}

    func makeNSView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        // All windows share one WebContent process. Without it, every window
        // runs its own renderer, and a long-document session multiplies the
        // preview's memory cost. A shared-process crash affects every open
        // preview at once; the per-window crash recovery still brings each
        // one back.
        config.processPool = RendererProcessPool.shared

        let contentController = WKUserContentController()
        for message in RendererMessage.allCases {
            contentController.add(context.coordinator, name: message.rawValue)
        }
        config.userContentController = contentController

        config.setURLSchemeHandler(context.coordinator.schemeHandler, forURLScheme: "quikan-local")

        let webView = RendererWebView(frame: .zero, configuration: config)
        webView.allowsLinkPreview = false
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator

        context.coordinator.webView = webView
        renderVM.webView = webView
        webView.addressToCopy = { [weak coordinator = context.coordinator] in coordinator?.addressToCopy($0) }
        // Install it before loading, so the first paint already uses the theme's colours.
        renderVM.installInitialThemeScript()
        renderVM.schemeHandler = context.coordinator.schemeHandler
        renderVM.reloadRenderer = { [weak coordinator = context.coordinator] in
            guard let webView = coordinator?.webView else { return false }
            return Coordinator.loadRenderer(into: webView)
        }
        renderVM.onPreviewReset = { [weak coordinator = context.coordinator] in
            coordinator?.sidebarVM.tocItems = []
        }

        Coordinator.loadRenderer(into: webView)

        return webView
    }

    func updateNSView(_: WKWebView, context _: Context) {
        // Content updates are driven by RenderViewModel, not SwiftUI updates
    }

    final class Coordinator: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
        let renderVM: RenderViewModel
        let sidebarVM: SidebarViewModel
        let schemeHandler = LocalSchemeHandler()
        weak var webView: WKWebView?

        // Logs carry only the message name and the reason, never payload values.
        private static let log = Logger(
            subsystem: Bundle.main.bundleIdentifier ?? "Quikan",
            category: "renderer"
        )

        private static func logRejected(_ name: String, reason: String) {
            log.error("Rejected renderer message \(name, privacy: .public): \(reason, privacy: .public)")
        }

        init(renderVM: RenderViewModel, sidebarVM: SidebarViewModel) {
            self.renderVM = renderVM
            self.sidebarVM = sidebarVM
        }

        func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage) {
            guard let name = RendererMessage(rawValue: message.name) else {
                Self.logRejected(message.name, reason: "unknown message name")
                return
            }
            switch name {
            case .headingsExtracted:
                handleHeadingsExtracted(message.body)
            case .currentHeadingChanged:
                guard let anchor = message.body as? String else { return }
                Task { @MainActor in self.sidebarVM.currentAnchor = anchor }
            case .renderComplete:
                handleRenderComplete(message.body)
            case .renderFailed:
                let reason = RendererPayload.decodeRenderFailure(message.body)
                renderVM.noteRenderFailed(reason: reason)
            case .linkHovered:
                let href = message.body as? String ?? ""
                (webView as? RendererWebView)?.hoveredHref = href
                let url = href.hasPrefix("#")
                    ? nil
                    : Self.resolveLinkURL(href, relativeTo: schemeHandler.baseDirectory)
                let display = url.map { $0.isFileURL ? $0.path : $0.absoluteString } ?? href
                Task { @MainActor in self.renderVM.hoveredURL = display }
            case .linkClicked:
                guard let href = message.body as? String,
                      let url = Self.resolveLinkURL(href, relativeTo: schemeHandler.baseDirectory)
                else { break }
                // linkClicked can be posted by any script on the page, so a
                // local file outside the open document's folder stays closed;
                // only links inside it reach the system. Same rule as the
                // scheme handler (symlinks resolved, sibling prefixes refused).
                if !Self.mayOpenClickedLink(url, in: schemeHandler.baseDirectory) { break }
                Task { @MainActor in LinkDestination.of(url, allowsLocalFiles: true).open(url) }
            case .jumped:
                guard message.frameInfo.isMainFrame, let position = ReadingPosition(message.body) else { return }
                renderVM.recordJump(from: position)
            case .readingPositionSaved:
                guard message.frameInfo.isMainFrame, let position = ReadingPosition(message.body) else { return }
                renderVM.saveReadingPosition(position)
            case .scrollSync:
                guard let line = RendererPayload.decodeScroll(message.body) else {
                    Self.logRejected(message.name, reason: "malformed payload")
                    break
                }
                Task { @MainActor in self.renderVM.handlePreviewScroll(line: line) }
            case .taskToggled:
                guard message.frameInfo.isMainFrame, let toggle = RendererPayload.decodeTaskToggle(message.body) else {
                    Self.logRejected(message.name, reason: "malformed payload")
                    break
                }
                Task { @MainActor in self.renderVM.toggleTask(toggle) }
            case .searchResultsChanged:
                Task { @MainActor in
                    guard let status = RendererPayload.decodeSearchStatus(message.body, headings: self.sidebarVM.tocItems) else {
                        Self.logRejected(message.name, reason: "malformed payload")
                        return
                    }
                    self.renderVM.search.resultsChanged(status)
                }
            }
        }

        static func mayOpenClickedLink(_ url: URL, in base: URL?) -> Bool {
            // An untitled document has no folder, so no local file is inside it.
            guard url.isFileURL else { return true }
            guard let base else { return false }
            return LocalFileContainment.contains(url, in: base)
        }

        /// linkClicked can be posted by any script on the page, so any other
        /// scheme (app URL schemes included) is not handed to `NSWorkspace`.
        static func isOpenableLinkURL(_ url: URL) -> Bool {
            guard let scheme = url.scheme?.lowercased() else { return false }
            return ["http", "https", "mailto", "file"].contains(scheme)
        }

        /// Resolves a link's raw href against the directory of the open Markdown
        /// file. The page itself is renderer.html inside the app bundle, so the
        /// WebView's own resolution would point relative links into the bundle.
        /// The decoded name comes first and then the name as written, as in
        /// `link_action` on Windows, and only a file inside the folder decides it.
        ///
        /// - Returns: nil for a relative href when no file is open, since there
        ///   is nothing to resolve it against, and for an empty one, which the
        ///   page sends when the pointer leaves a link.
        static func resolveLinkURL(_ href: String, relativeTo directory: URL?) -> URL? {
            if let url = URL(string: href), url.scheme != nil {
                return url
            }
            guard let directory, !href.isEmpty else { return nil }
            let base = directory.hasDirectoryPath
                ? directory
                : URL(fileURLWithPath: directory.path, isDirectory: true)
            let parts = href.split(separator: "#", maxSplits: 1, omittingEmptySubsequences: false)
            let path = String(parts[0].prefix { $0 != "?" })
            // URL(string:) would encode every "%" of a path that holds one literal "%".
            // "./" keeps "~" a name, and isDirectory keeps the disk out of it before the check below.
            let candidates = [LocalFileContainment.percentDecoded(path), path].map {
                URL(fileURLWithPath: $0.hasPrefix("/") ? $0 : "./" + $0, isDirectory: false, relativeTo: base).absoluteURL.standardized
            }
            let url = candidates.first {
                LocalFileContainment.contains($0, in: base) && FileManager.default.fileExists(atPath: $0.path)
            } ?? candidates[0]
            return parts.count == 2 ? withFragment(String(parts[1]), url) : url
        }

        private static func withFragment(_ fragment: String, _ url: URL) -> URL? {
            var parts = URLComponents(url: url, resolvingAgainstBaseURL: true)
            parts?.fragment = LocalFileContainment.percentDecoded(fragment)
            return parts?.url
        }

        /// What Copy Link gives for a link that WebKit resolves against the app
        /// bundle: the address that opening it would use, or the link as written
        /// in a document without a file. nil for a link with a scheme, which
        /// WebKit copies right.
        @MainActor
        func addressToCopy(_ href: String) -> String? {
            if URL(string: href)?.scheme != nil { return nil }
            let url = href.hasPrefix("#")
                ? renderVM.documentURL.flatMap { Self.withFragment(String(href.dropFirst()), $0) }
                : Self.resolveLinkURL(href, relativeTo: schemeHandler.baseDirectory)
            return url?.absoluteString ?? href
        }

        private func handleHeadingsExtracted(_ body: Any) {
            guard let items = RendererPayload.decodeHeadings(body) else {
                Self.logRejected(RendererMessage.headingsExtracted.rawValue, reason: "malformed payload")
                return
            }
            Task { @MainActor in
                self.sidebarVM.tocItems = items
            }
        }

        private func handleRenderComplete(_ body: Any) {
            let hasDiagrams = RendererPayload.decodeRenderComplete(body)
            renderVM.noteRenderSucceeded(hasDiagrams: hasDiagrams, revision: RendererPayload.decodeRevision(body))
        }


        /// - Returns: whether a load was started; false if the renderer's
        ///   resources are missing from the bundle.
        @discardableResult
        static func loadRenderer(into webView: WKWebView) -> Bool {
            guard let rendererURL = HTMLBuilder.rendererURL(),
                  let resourcesDir = HTMLBuilder.webResourcesDirectory()
            else { return false }

            let navigation = webView.loadFileURL(rendererURL, allowingReadAccessTo: resourcesDir)
            (webView.navigationDelegate as? Coordinator)?.rendererNavigation = navigation
            return navigation != nil
        }

        /// A single WebContent failure can arrive on two callbacks (the
        /// process-termination and load-failure paths both recover here);
        /// without a dedupe one crash spends two slots of the crash-loop
        /// budget. The two reports of one crash come close together and on
        /// different callbacks; a second report on the same one is a new crash.
        static let recoveryDedupeInterval: TimeInterval = 1.0
        private var rendererNavigation: WKNavigation?
        private var lastRecovery: (at: Date, trigger: RecoveryTrigger)?
        private enum RecoveryTrigger { case processEnded, loadFailed }
        /// Replaced by tests to move the clock.
        var now: () -> Date = { Date() }

        /// Reloads the renderer. `didFinish` then calls `rendererDidLoad()`,
        /// which re-renders the pending content.
        @MainActor
        private func recoverRenderer(after trigger: RecoveryTrigger) {
            let now = now()
            // abs: a clock set back must not read as "just recovered".
            if let last = lastRecovery, last.trigger != trigger,
               abs(now.timeIntervalSince(last.at)) <= Self.recoveryDedupeInterval { return }
            guard renderVM.rendererDidFail(), let webView else { return }
            lastRecovery = (now, trigger)
            Self.loadRenderer(into: webView)
        }

        /// Without a reload the preview stays blank and every later
        /// JavaScript call fails silently until relaunch.
        func webViewWebContentProcessDidTerminate(_: WKWebView) {
            Task { @MainActor in self.recoverRenderer(after: .processEnded) }
        }

        func webView(_: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) {
            if navigation === rendererNavigation { rendererNavigation = nil }
            handleNavigationFailure(error)
        }

        func webView(
            _: WKWebView,
            didFailProvisionalNavigation navigation: WKNavigation!,
            withError error: any Error
        ) {
            // A failed provisional load leaves the current page in place.
            let loadingRenderer = navigation != nil && navigation === rendererNavigation
            if loadingRenderer { rendererNavigation = nil }
            guard loadingRenderer || !renderVM.isRendererReady else { return }
            handleNavigationFailure(error)
        }

        /// A failed load leaves the renderer as unusable as a crash does, so it
        /// is recovered the same way. Marking it failed without reloading would
        /// queue every later render with nothing left to flush it.
        private func handleNavigationFailure(_ error: any Error) {
            guard !Self.isSupersededNavigation(error) else { return }
            Task { @MainActor in self.recoverRenderer(after: .loadFailed) }
        }

        /// A navigation cancelled because a newer one replaced it. That is not a
        /// renderer failure (the newer navigation reports its own outcome), and
        /// recovering from it would count against the crash-loop guard and
        /// replace the navigation that superseded it.
        static func isSupersededNavigation(_ error: any Error) -> Bool {
            (error as? URLError)?.code == .cancelled
        }


        func webView(
            _: WKWebView,
            createWebViewWith _: WKWebViewConfiguration,
            for navigationAction: WKNavigationAction,
            windowFeatures _: WKWindowFeatures
        ) -> WKWebView? {
            guard let url = navigationAction.request.url else { return nil }
            Task { @MainActor in LinkDestination.of(url, allowsLocalFiles: false).open(url) }
            return nil
        }


        func webView(_: WKWebView, didFinish navigation: WKNavigation!) {
            if navigation === rendererNavigation { rendererNavigation = nil }
            Task { @MainActor in
                self.renderVM.rendererDidLoad()
            }
        }

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
        ) {
            guard navigationAction.navigationType == .linkActivated,
                  let url = navigationAction.request.url
            else {
                decisionHandler(.allow)
                return
            }

            // Fragment-only navigation stays in-page. The path must be the
            // renderer page's own: a file link carrying a fragment matches on
            // scheme and (nil) host, and would otherwise navigate the renderer
            // away to a blank page.
            if url.fragment != nil,
               url.scheme == webView.url?.scheme,
               url.host == webView.url?.host,
               url.path == webView.url?.path
            {
                decisionHandler(.allow)
                return
            }

            // Following the link would navigate the renderer itself away.
            LinkDestination.of(url, allowsLocalFiles: false).open(url)
            decisionHandler(.cancel)
        }
    }
}

/// With the editor hidden, the preview is the only child of an HSplitView, and
/// HSplitView lays it out at a stale width and zero height on every live-resize
/// step before the real frame. The web view would paint that empty viewport as
/// a white flash; such frames are never meaningful for the preview, so ignore them.
final class RendererWebView: WKWebView {
    /// Replaced by tests, which must leave the user's clipboard alone.
    var pasteboard = NSPasteboard.general
    /// The raw href of the link under the pointer, as the page last reported it.
    var hoveredHref = ""
    var addressToCopy: (String) -> String? = { _ in nil }

    override init(frame: CGRect, configuration: WKWebViewConfiguration) {
        super.init(frame: frame, configuration: configuration)
        // Show the SwiftUI background (the theme's colour) until the page has painted.
        setValue(false, forKey: "drawsBackground")
        unregisterDraggedTypes()
    }

    /// WebKit answers a dropped file by navigating to it, away from the
    /// renderer. With no dragged types AppKit never offers it the drop.
    override func registerForDraggedTypes(_: [NSPasteboard.PasteboardType]) {}

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

    /// These items resolve a relative link against the app bundle and skip the
    /// containment check. A plain click goes through `linkClicked`, which does both.
    override func willOpenMenu(_ menu: NSMenu, with event: NSEvent) {
        super.willOpenMenu(menu, with: event)
        for item in menu.items where [
            "WKMenuItemIdentifierOpenLink",
            "WKMenuItemIdentifierOpenLinkInNewWindow",
            "WKMenuItemIdentifierDownloadLinkedFile"
        ].contains(item.identifier?.rawValue) {
            menu.removeItem(item)
        }
        if let item = menu.items.first(where: { $0.identifier?.rawValue == "WKMenuItemIdentifierCopyLink" }) {
            retargetCopyLink(item)
        }
    }

    /// WebKit's own action copies a relative link as a path in the app bundle.
    private func retargetCopyLink(_ item: NSMenuItem) {
        if hoveredHref.isEmpty {
            // Nothing says which link it is, so the item is greyed out.
            item.action = nil
            item.isEnabled = false
        } else if let address = addressToCopy(hoveredHref) {
            item.target = self
            item.action = #selector(copyAddress(_:))
            item.representedObject = address
        }
    }

    @objc private func copyAddress(_ item: NSMenuItem) {
        guard let address = item.representedObject as? String else { return }
        pasteboard.clearContents()
        pasteboard.setString(address, forType: .string)
    }

    override func setFrameSize(_ newSize: NSSize) {
        guard newSize.width >= 1, newSize.height >= 1 else { return }
        super.setFrameSize(newSize)
    }
}
