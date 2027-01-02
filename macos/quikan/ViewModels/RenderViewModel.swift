import Combine
import SwiftUI
import WebKit

enum ParagraphSpacing: String { case compact, normal, relaxed }

struct ReadingStyle: Equatable {
    let lineHeight: Double
    let paragraphSpacing: ParagraphSpacing
    let wrapCodeBlocks: Bool

    static func load(from settings: UserDefaults) -> ReadingStyle {
        let height = settings.double(forKey: "readingLineHeight")
        return ReadingStyle(
            lineHeight: (1.4...2).contains(height) ? (height * 10).rounded() / 10 : 1.6,
            paragraphSpacing: ParagraphSpacing(rawValue: settings.string(forKey: "paragraphSpacing") ?? "") ?? .normal,
            wrapCodeBlocks: settings.bool(forKey: "wrapCodeBlocks")
        )
    }
}

enum PreviewPageWidth {
    static let widthKey = "pageWidth"
    static let unlimitedKey = "pageWidthUnlimited"
    static let defaultWidth = 760
    static let range = 480...1400

    static func clamped(_ width: Int) -> Int {
        width == 0 ? defaultWidth : min(range.upperBound, max(range.lowerBound, width))
    }
}

@MainActor
class RenderViewModel: ObservableObject {
    @Published var theme: MarkdownTheme = .githubLight
    /// Theme chosen from the toolbar and pinned to this window. While nil, Settings and the system appearance decide.
    @Published private(set) var windowThemeOverride: MarkdownTheme?
    @Published var fontSize: Double = 16
    @Published var hoveredURL: String = ""

    @Published var renderFailureMessage: String?
    /// The reason last reported to the user. The same reason repeated (a broken
    /// document being typed in renders and fails on every keystroke) is reported once.
    private var lastReportedRenderFailure: String?

    /// Set when the crash-loop guard resets or halts the preview, cleared only
    /// once a render succeeds. Stored rather than derived from the guard's
    /// counters: those are zeroed while the preview is still empty (the page
    /// loading after a halt, a failure outside the window restarting the count),
    /// and dismissing the alert clears `renderFailureMessage`.
    @Published private(set) var isPreviewInterrupted = false
    /// The page crashed and has not drawn the document again yet: it is empty.
    private(set) var isPageLost = false
    /// A page loaded after that is one loaded again.
    private var hasDrawnDocument = false
    private var editorLeadsReload = false

    /// Tests pass a disposable store: the test host shares the production
    /// bundle id, so the user's own settings must not be rewritten.
    private let settings: UserDefaults
    static let fontSizeKey = "fontSize"
    static let pdfPageSizeKey = "pdfPageSize"
    /// Whether \(...\) and \[...\] count as math. Off by default.
    static let mathBracketDelimitersKey = "mathBracketDelimiters"
    /// Whether the metadata at the top of a file shows as a table. Off by default.
    static let showsFrontMatterKey = "showsFrontMatter"

    /// Setting it installs the production bridge; tests set `bridge` directly.
    weak var webView: WKWebView? {
        didSet { bridge = webView.map(WKWebViewRendererBridge.init(webView:)) }
    }
    /// nil while there is no renderer.
    var bridge: RendererBridge?
    /// A document can take the window before its web view exists.
    weak var schemeHandler: LocalSchemeHandler? {
        didSet { schemeHandler?.baseDirectory = lastBaseURL?.standardizedFileURL }
    }

    private(set) var isRendererReady = false
    private var editorVisible = false
    private var syncScrolling: Bool {
        settings.object(forKey: "syncScrolling") == nil || settings.bool(forKey: "syncScrolling")
    }
    private var saveGeneration = 0
    private var cancellingSaves = false

    /// What rendererDidLoad() draws: the content of the last render, or what was asked for
    /// while the renderer was not ready. Nil once the crash-loop guard has reset the preview.
    private(set) var lastRenderedMarkdown: String?
    // A failed update leaves the last successful revision on screen.
    private var displayedRevision: Data?
    /// Another document took the window, and the page has not drawn it yet. What lands
    /// or scrolls until then is still the old one's.
    private var awaitsNewDocument = false
    /// The line to show, from 1, once the text is drawn.
    private var pendingLine: Int?
    private var pendingAnchor: String?
    private(set) var navigationRevision = 0
    @Published private var back: [ReadingPosition] = []
    @Published private var forward: [ReadingPosition] = []
    private var pendingReturn: Int?
    var canGoBack: Bool { !back.isEmpty }
    var canGoForward: Bool { !forward.isEmpty }
    private var appliedBracketDelimiters = false
    private lazy var readingHistory = ReadingHistory(settings: settings)
    private var lastBaseURL: URL?
    private var folderToken = 0

    /// As the page last reported it with renderComplete.
    private var displayedContentHasDiagrams = false
    /// Content was sent to the page and its renderComplete has not arrived yet,
    /// so displayedContentHasDiagrams may describe the previous content.
    private var isRenderInFlight = false
    /// A theme change arrived while a render was in flight: redraw once after it lands.
    private var pendingThemeRerender = false

    private var crashGuard = CrashLoopGuard()

    private(set) lazy var search = PreviewSearch { [weak self] command in
        guard let self, self.isRendererReady else { return }
        self.send(command)
    }

    /// Set once the crash-loop guard has given up: the WebContent process is
    /// gone and nothing will load the renderer again on its own.
    var isRecoveryHalted: Bool { crashGuard.isHalted }

    /// Loads the renderer page again. Set by the view that owns the web view;
    /// returns false when there is no renderer on screen to reload.
    var reloadRenderer: (() -> Bool)?

    /// Called when the crash-loop guard resets the preview. Set by the view that
    /// owns the web view: what was extracted from the crashing content, such as
    /// the sidebar's headings, would otherwise outlive it, since the empty page
    /// that follows renders nothing to replace it.
    var onPreviewReset: (() -> Void)?
    private var cancellables = Set<AnyCancellable>()

    private var currentSystemIsDark: Bool

    /// - Parameters:
    ///   - systemIsDark: The system appearance; nil reads it from NSApp (tests pass a fixed value).
    ///   - systemAppearanceChanges: Where appearance changes come from; nil observes NSApp.
    init(
        settings: UserDefaults = .standard,
        systemIsDark: Bool? = nil,
        systemAppearanceChanges: AnyPublisher<Bool, Never>? = nil
    ) {
        self.settings = settings
        let isDark = systemIsDark ?? Self.readSystemIsDark()
        currentSystemIsDark = isDark
        theme = ThemePreference.load(from: settings).theme(systemIsDark: isDark)
        // A launch argument (-fontSize 20 and the like) arrives as a string,
        // so read it with double(forKey:). An unreadable value becomes 0 and
        // would hide the text, so fall back to the default size.
        if settings.object(forKey: Self.fontSizeKey) != nil {
            let saved = settings.double(forKey: Self.fontSizeKey)
            fontSize = saved > 0 ? Self.clampedFontSize(saved) : 16
        }

        onSettingChanged(.readingStyleChanged) { model, _ in model.applyReadingStyle() }
        onSettingChanged(.syncScrollingChanged) { model, _ in model.applyScrollSync() }
        // Cancel synchronously, before another window can deliver a stale capture.
        NotificationCenter.default.publisher(for: .readingSavesCancelled, object: settings)
            .sink { [weak self] _ in self?.cancelPendingSaves() }
            .store(in: &cancellables)
        onSettingChanged(.pdfPageSizeChanged) { model, _ in model.applyPDFPageSize() }
        onSettingChanged(.previewFontsChanged) { model, _ in model.applyFonts() }
        onSettingChanged(.previewPageWidthChanged) { model, _ in model.applyPageWidth() }
        onSettingChanged(.mathOptionsChanged) { model, _ in model.mathOptionsDidChange() }
        onSettingChanged(.frontMatterChanged) { model, _ in model.frontMatterDidChange() }
        onSettingChanged(.previewThemeChanged) { model, _ in model.applySettingsTheme() }
        // The settings window already persists the size, so do not write the store here.
        onSettingChanged(.previewFontSizeChanged) { model, notification in
            guard let size = notification.object as? Double else { return }
            let clamped = Self.clampedFontSize(size)
            guard clamped != model.fontSize else { return }
            model.applyFontSize(clamped)
        }

        let appearanceChanges = systemAppearanceChanges ?? Self.systemAppearancePublisher()
        appearanceChanges
            .sink { [weak self] isDark in self?.applySystemAppearance(isDark: isDark) }
            .store(in: &cancellables)
    }

    /// The settings window posts a notification for each preview setting it changes.
    private func onSettingChanged(
        _ name: Notification.Name, _ apply: @escaping @MainActor (RenderViewModel, Notification) -> Void
    ) {
        NotificationCenter.default
            .publisher(for: name)
            .receive(on: RunLoop.main)
            .sink { [weak self] notification in
                if let self { apply(self, notification) }
            }
            .store(in: &cancellables)
    }

    /// Pins this window's theme without writing the setting, so the toolbar
    /// choice reaches no other window. useSettingsTheme() undoes it.
    func setTheme(_ newTheme: MarkdownTheme) {
        // Pin even when it is the theme already shown: set the pin before apply compares.
        windowThemeOverride = newTheme
        apply(newTheme)
    }

    func useSettingsTheme() {
        windowThemeOverride = nil
        applySettingsTheme()
    }

    /// Pinned windows are left alone.
    private func applySettingsTheme() {
        guard windowThemeOverride == nil else { return }
        apply(ThemePreference.load(from: settings).theme(systemIsDark: currentSystemIsDark))
    }

    /// The one place that updates theme and sends it to the page.
    private func apply(_ newTheme: MarkdownTheme) {
        guard newTheme != theme else { return }
        let oldTheme = theme
        theme = newTheme
        // Pages loaded later (a reload, crash recovery) also start in this theme.
        installInitialThemeScript()
        send(.setTheme(cssFileName: newTheme.cssFileName, isDark: newTheme.isDark))
        // Paint the area behind the page in the theme so a dark document does
        // not flash white on open.
        send(.setUnderPageBackground(newTheme))
        // Mermaid bakes the colours into its SVG when it draws, so redraw when light/dark changes.
        if Self.needsRerenderForThemeChange(
            from: oldTheme, to: newTheme,
            hasDiagrams: displayedContentHasDiagrams, isRenderInFlight: isRenderInFlight
        ), isRendererReady, let markdown = lastRenderedMarkdown {
            if isRenderInFlight {
                // The in-flight render finishes on the old colours; queue
                // exactly one re-render for when it lands instead of stacking
                // a second full render on top of it.
                pendingThemeRerender = true
            } else {
                renderMarkdown(markdown)
            }
        }
    }

    /// Redraws only when light/dark changes and a Mermaid diagram is on screen, or
    /// may be about to be: while a render is in flight the page has not said yet.
    static func needsRerenderForThemeChange(
        from old: MarkdownTheme, to new: MarkdownTheme, hasDiagrams: Bool, isRenderInFlight: Bool
    ) -> Bool {
        old.isDark != new.isDark && (hasDiagrams || isRenderInFlight)
    }

    private static let rendererStrings = [
        "mermaidError": NSLocalizedString("renderer_mermaid_error", comment: ""),
        "copy": NSLocalizedString("renderer_copy", comment: ""),
        "copied": NSLocalizedString("renderer_copied", comment: ""),
        "copyCode": NSLocalizedString("renderer_copy_code", comment: ""),
        "foldSection": NSLocalizedString("renderer_fold_section", comment: ""),
        "unfoldSection": NSLocalizedString("renderer_unfold_section", comment: ""),
        "changedBlock": NSLocalizedString("renderer_changed_block", comment: ""),
        "removedText": NSLocalizedString("renderer_removed_text", comment: ""),
        "footnotes": NSLocalizedString("renderer_footnotes", comment: ""),
        "backToReference": NSLocalizedString("renderer_back_to_reference", comment: ""),
        "close": NSLocalizedString("renderer_close", comment: ""),
        "note": NSLocalizedString("renderer_note", comment: ""),
        "tip": NSLocalizedString("renderer_tip", comment: ""),
        "important": NSLocalizedString("renderer_important", comment: ""),
        "warning": NSLocalizedString("renderer_warning", comment: ""),
        "caution": NSLocalizedString("renderer_caution", comment: ""),
    ]

    /// Initial theme handed to quikan.js before the page loads: the stylesheet is decided
    /// before the first paint, so there is no white flash.
    static func initialThemeScriptSource(for theme: MarkdownTheme) -> String {
        "window.QuikanInitialTheme = { css: '\(theme.cssFileName)', isDark: \(theme.isDark) };"
    }

    /// Replaces, never adds, so no stale theme script survives.
    func installInitialThemeScript() {
        send(.installInitialTheme(theme))
    }

    private func send(_ command: RendererCommand) {
        bridge?.send(command)
    }

    private static func readSystemIsDark() -> Bool {
        NSApp?.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
    }

    private static func systemAppearancePublisher() -> AnyPublisher<Bool, Never> {
        guard let app = NSApp else { return Empty<Bool, Never>().eraseToAnyPublisher() }
        return app.publisher(for: \.effectiveAppearance)
            .map { $0.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua }
            .removeDuplicates()
            .receive(on: RunLoop.main)
            .eraseToAnyPublisher()
    }

    func setFontSize(_ size: Double) {
        let clamped = Self.clampedFontSize(size)
        settings.set(clamped, forKey: Self.fontSizeKey)
        applyFontSize(clamped)
    }

    private static func clampedFontSize(_ size: Double) -> Double {
        min(max(size, 10), 32)
    }

    private func applyFontSize(_ size: Double) {
        fontSize = size
        send(.setFontSize(Int(size)))
    }

    func increaseFontSize() {
        setFontSize(fontSize + 2)
    }

    func decreaseFontSize() {
        setFontSize(fontSize - 2)
    }

    func resetFontSize() {
        setFontSize(16)
    }

    func setBaseURL(_ directoryURL: URL) {
        // The Markdown file's directory is served to the WebView through the
        // custom quikan-local:// scheme handler, which enforces path security.
        schemeHandler?.baseDirectory = directoryURL.standardizedFileURL
        // The page keeps blocks whose base URL is unchanged, with their old pictures.
        if directoryURL.standardizedFileURL != lastBaseURL?.standardizedFileURL { folderToken += 1 }
        lastBaseURL = directoryURL
        if isRendererReady { applyBaseURL() }
    }

    /// The reader asked for a reload. A new address is the only way to make the page
    /// load a picture again, as with `media` in the Windows host's session.rs.
    func reloadDocument(_ markdown: String) {
        folderToken += 1
        if isRendererReady { applyBaseURL() }
        renderMarkdown(markdown)
    }

    private func applyBaseURL() {
        // Relative resource URLs in the rendered HTML resolve against this base,
        // so `image.png` becomes `quikan-local://folder-1/image.png`. The handler
        // reads only the path; the host part names the folder for the page.
        send(.setBaseURL("quikan-local://folder-\(folderToken)/"))
    }

    func showDocument(_ text: String, at url: URL?) {
        setReadingDocument(url)
        // Even an empty file establishes the opening revision before the first edit.
        show(text, folder: url?.deletingLastPathComponent())
    }

    /// Another document takes the window, as when a file of the folder is picked.
    /// Unlike Save As, which only gives this one a new place, the page starts
    /// over, and the new document's own reading position applies, unless a line
    /// is asked for.
    func startDocument(_ text: String, at url: URL?, line: Int? = nil) {
        if isRendererReady {
            if let revision = displayedRevision, !awaitsNewDocument {
                let outgoing = readingHistory
                let generation = saveGeneration
                bridge?.replaceDocument { [weak self] position in
                    guard self?.saveGeneration == generation else { return }
                    outgoing.save(position, revision: revision)
                }
            } else {
                send(.newDocument)
            }
        }
        clearJumps()
        awaitsNewDocument = true
        navigationRevision += 1
        pendingAnchor = nil
        readingHistory = ReadingHistory(settings: settings)
        readingHistory.setDocument(url)
        if line != nil { readingHistory.cancelPendingRestore() }
        pendingLine = line
        displayedRevision = nil
        lastReportedRenderFailure = nil
        lastRenderedMarkdown = nil
        if let folder = url?.deletingLastPathComponent(), folder != lastBaseURL { setBaseURL(folder) }
        renderMarkdown(text)
    }

    private func revision(of markdown: String) -> Data {
        ReadingPosition.revision(of: markdown, bracketDelimiters: appliedBracketDelimiters)
    }

    var documentURL: URL? { readingHistory.documentURL }

    func setReadingDocument(_ url: URL?) {
        readingHistory.setDocument(url)
    }

    func saveReadingPosition(_ position: ReadingPosition) {
        // A scroll during a slow redraw still belongs to the visible page.
        guard !cancellingSaves, let revision = displayedRevision else { return }
        readingHistory.save(position, revision: revision)
    }

    private func cancelPendingSaves() {
        saveGeneration += 1
        readingHistory.cancelSavedRestore()
        guard let bridge else { return }
        cancellingSaves = true
        let generation = saveGeneration
        bridge.cancelReadingSave { [weak self] in
            guard self?.saveGeneration == generation else { return }
            self?.cancellingSaves = false
        }
    }

    /// The document on screen: its text, and the folder its relative links and
    /// images resolve against. A move or Save As changes only the folder, and
    /// the page must be redrawn for it.
    func show(_ markdown: String, folder: URL?) {
        if let folder, folder != lastBaseURL {
            setBaseURL(folder)
            renderMarkdown(markdown)
        } else {
            renderIfChanged(markdown)
        }
    }

    /// Sends the latest text without waiting for the editor's render debounce.
    func prepareExport(_ text: String, folder: URL?) -> Data {
        show(text, folder: folder)
        return revision(of: text)
    }

    /// External reloads and directory churn can hand back the text already on
    /// screen; skip redrawing it. Forced redraws call renderMarkdown() directly.
    func renderIfChanged(_ markdown: String) {
        if let lastRenderedMarkdown, markdown.utf8.elementsEqual(lastRenderedMarkdown.utf8) { return }
        renderMarkdown(markdown)
    }

    // The opening render may finish during the debounce interval.
    func documentTextChanged(_ markdown: String) {
        readingHistory.textChanged(markdown, replacing: lastRenderedMarkdown)
    }

    func renderMarkdown(_ markdown: String) {
        documentTextChanged(markdown)
        lastRenderedMarkdown = markdown
        guard isRendererReady else {
            retryHaltedRenderer()
            return
        }
        sendContent(markdown)
        isRenderInFlight = true
    }

    /// The body travels as an argument, so document text such as "</script>"
    /// cannot break out of a JS string literal.
    private func sendContent(_ markdown: String) {
        send(.setContent(markdown: markdown, bracketDelimiters: appliedBracketDelimiters, line: pendingLine))
    }

    /// Shows a line of the document, from 1, in both panes. The page can look for it
    /// only once the text is drawn, and the editor has a new document's text by then.
    func scrollToLine(_ line: Int) {
        navigationRevision += 1
        pendingAnchor = nil
        if isRendererReady, !isRenderInFlight {
            send(.scrollToLine(line))
        } else {
            pendingLine = line
            readingHistory.cancelPendingRestore()
        }
        if !awaitsNewDocument { onPreviewScroll?(Double(line - 1)) }
    }

    /// The page reports the source line at the top of the preview while the
    /// user scrolls it, and the editor follows. nil while the editor pane is
    /// not on screen.
    var onPreviewScroll: ((Double) -> Void)?
    /// A page loaded again has drawn the text, at its top, while the editor is open.
    var onPreviewReloaded: (() -> Void)?

    func handlePreviewScroll(line: Double) {
        guard syncScrolling, !awaitsNewDocument else { return }
        onPreviewScroll?(line)
    }

    /// Changes a task's line in the editor. nil while the editor pane is not on screen.
    var onTaskToggled: ((TaskToggle) -> Void)?

    func toggleTask(_ toggle: TaskToggle) {
        guard !awaitsNewDocument else { return }
        onTaskToggled?(toggle)
    }

    /// Turns the editor↔preview scroll sync on or off in the page. Swift
    /// enables it only while the editor pane is visible, so scrolling the
    /// preview in preview-only mode drives no editor.
    func setScrollSync(enabled: Bool) {
        editorVisible = enabled
        applyScrollSync()
    }

    func syncPreview(toEditorLine line: Int, fraction: Double) {
        guard syncScrolling else { return }
        send(.syncFromEditor(line: line, fraction: fraction))
    }

    private func applyScrollSync() {
        send(.setScrollSyncEnabled(editorVisible && syncScrolling, tasksEditable: editorVisible))
    }

    private func applyReadingStyle() {
        send(.setReadingStyle(ReadingStyle.load(from: settings)))
    }

    /// Once the guard has given up, new content (an edit, reloading the file,
    /// reopening it) is the user trying again: the renderer gets a fresh
    /// budget and is reloaded, and rendererDidLoad() draws the queued content.
    /// If it keeps crashing the guard stops it again after the same number of
    /// attempts. Edits made before the reload finishes only update the queued
    /// content, since the renderer is not ready until then.
    private func retryHaltedRenderer() {
        guard isRecoveryHalted, reloadRenderer?() == true else { return }
        resumeRecovery()
    }

    /// Leaves the halted state with a fresh budget, so the next crash is
    /// recovered from rather than counted against the budget used up before.
    private func resumeRecovery() {
        crashGuard.resume()
    }

    /// Called when the WebContent process terminates or a navigation fails.
    ///
    /// Unless `isRendererReady` is reset to false, subsequent `renderMarkdown`
    /// calls pass the guard and keep running JavaScript against a dead
    /// page, failing silently and leaving the preview permanently white. The
    /// current content is kept, so it is re-rendered once the reload completes.
    ///
    /// - Returns: whether the caller should reload the renderer. False once the
    ///   crashes look self-inflicted: if the content itself is what kills the
    ///   WebContent process, re-rendering it would crash again in a loop.
    ///
    /// - Parameter now: the current time, injectable so the crash-loop window can
    ///   be exercised in tests without waiting in real time.
    @discardableResult
    func rendererDidFail(now: ContinuousClock.Instant = .now) -> Bool {
        isRendererReady = false
        clearJumps()
        displayedRevision = nil
        isPageLost = true

        let verdict = crashGuard.recordFailure(now: now)
        guard verdict == .recover else {
            lastRenderedMarkdown = nil
            pendingLine = nil
            readingHistory.cancelPendingRestore()
            renderFailureMessage = NSLocalizedString("preview_crash_loop_message", comment: "")
            if !isPreviewInterrupted {
                isPreviewInterrupted = true
            }
            onPreviewReset?()
            return verdict == .resetAndReload
        }
        return true
    }

    /// A render threw inside the page. The content on screen is the previous
    /// render and the WebContent process is alive, so this is not a crash and
    /// the crash-loop guard stays out of it. The user is told only when the
    /// reason changes, so typing in a document that fails to render raises the
    /// alert once, not on every keystroke.
    func noteRenderFailed(reason: String) {
        isRenderInFlight = false
        if !awaitsNewDocument { pendingLine = nil }
        NSLog("Quikan: render failed in WebView: %@", reason)
        guard reason != lastReportedRenderFailure else { return }
        lastReportedRenderFailure = reason
        renderFailureMessage = String(
            format: NSLocalizedString("preview_render_failed_format", comment: ""),
            reason
        )
    }

    /// Clears the interrupted state once a render has succeeded, and records
    /// whether a Mermaid diagram is now on screen. That proves the page healthy,
    /// so the crash-loop counter goes back to zero, but not before diagrams:
    /// they are drawn after this, and one that kills the page would do so for ever.
    ///
    /// This runs after every render, so it must stay a no-op in the common case:
    /// assigning to a @Published property publishes even when the value is
    /// unchanged, which would invalidate the view on every keystroke.
    func noteRenderSucceeded(hasDiagrams: Bool = false, revision: Data? = nil) {
        if awaitsNewDocument, let revision {
            guard revision == lastRenderedMarkdown.map(self.revision(of:)) else { return }
        }
        awaitsNewDocument = false
        lastReportedRenderFailure = nil
        isPageLost = false
        // An older render can land while a newer one is still being drawn.
        isRenderInFlight = revision != nil && revision != lastRenderedMarkdown.map(self.revision(of:))
        displayedContentHasDiagrams = hasDiagrams
        if let revision {
            // Block indices belong to one revision. Keep them across appearance-only redraws.
            if displayedRevision != revision { clearJumps() }
            displayedRevision = revision
            hasDrawnDocument = true
            if editorLeadsReload {
                editorLeadsReload = false
                onPreviewReloaded?()
            }
            if let restore = readingHistory.didRender(revision: revision) { send(restore) }
        }
        if !isRenderInFlight, let anchor = pendingAnchor {
            pendingAnchor = nil
            send(.scrollToAnchor(anchor))
        }
        if !isRenderInFlight, let line = pendingLine {
            pendingLine = nil
            scrollToLine(line)
        }
        if pendingThemeRerender {
            // A theme change queued a re-render while the previous one was in
            // flight; the landed render is stale-coloured, redraw it once.
            pendingThemeRerender = false
            if isRendererReady, let markdown = lastRenderedMarkdown {
                renderMarkdown(markdown)
            }
        }
        if crashGuard.hasFailures, !hasDiagrams { crashGuard.recordSuccess() }
        guard renderFailureMessage != nil || isPreviewInterrupted else { return }
        renderFailureMessage = nil
        isPreviewInterrupted = false
    }

    /// Try Again on an interrupted preview. After a reset the budget is
    /// refreshed here; once halted, renderMarkdown() refreshes it when the
    /// reload starts. Each press costs at most `maxConsecutiveFailures` more
    /// crashes.
    func retryRendering(_ markdown: String) {
        guard isPreviewInterrupted else { return }
        if !isRecoveryHalted { resumeRecovery() }
        renderMarkdown(markdown)
    }

    func rendererDidLoad() {
        isRendererReady = true
        // A fresh page shows nothing yet.
        clearJumps()
        displayedRevision = nil
        displayedContentHasDiagrams = false
        isRenderInFlight = false
        if isRecoveryHalted {
            resumeRecovery()
        }
        applyCurrentThemeAndFontSize()
        applyPageWidth()
        applyReadingStyle()
        applyPDFPageSize()
        applyScrollSync()
        send(.setUILanguage(Self.rendererStrings))
        // setContent decides the delimiters itself, so pass them before the contents
        applyMathOptions()
        applyFrontMatter()

        // The renderer can be reloaded without anything new to show (the context
        // menu offers a native Reload), and the freshly loaded page knows
        // nothing: without these the preview would stay blank until the file is
        // reopened.
        if lastBaseURL != nil { applyBaseURL() }
        if let markdown = lastRenderedMarkdown {
            // The saved place can be older than the text, and moving there would
            // take an open editor away from what is being written.
            editorLeadsReload = hasDrawnDocument && syncScrolling && onPreviewScroll != nil
            if hasDrawnDocument, !editorLeadsReload, pendingLine == nil, pendingAnchor == nil {
                readingHistory.pageReloaded()
            }
            sendContent(markdown)
            isRenderInFlight = true
        }

        search.searchAgain()
    }

    private func clearJumps() {
        if !back.isEmpty { back.removeAll() }
        if !forward.isEmpty { forward.removeAll() }
        pendingReturn = nil
    }

    func recordJump(from position: ReadingPosition) {
        guard displayedRevision != nil, !awaitsNewDocument else { return }
        navigationRevision += 1
        pendingReturn = nil
        if back.count == 100 { back.removeFirst() }
        back.append(position)
        if !forward.isEmpty { forward.removeAll() }
    }

    func navigateHistory(backward: Bool) {
        guard pendingReturn == nil, isRendererReady, let bridge,
              let target = backward ? back.last : forward.last else { return }
        navigationRevision += 1
        let request = navigationRevision
        pendingReturn = request
        bridge.returnToPlace(target) { [weak self] left in
            guard let self, self.pendingReturn == request else { return }
            self.pendingReturn = nil
            guard self.navigationRevision == request, let left else { return }
            if backward {
                self.back.removeLast()
                self.forward.append(left)
            } else {
                self.forward.removeLast()
                self.back.append(left)
            }
        }
    }

    func scrollToAnchor(_ anchor: String) {
        navigationRevision += 1
        pendingLine = nil
        readingHistory.cancelPendingRestore()
        if isRendererReady, !isRenderInFlight, bridge != nil {
            pendingAnchor = nil
            send(.scrollToAnchor(anchor))
        } else {
            pendingAnchor = anchor
        }
    }

    /// ⌥↓ / ⌥↑: jump to the heading below or above the top of the viewport.
    func scrollHeading(_ direction: Int) {
        navigationRevision += 1
        send(.scrollHeading(direction))
    }

    var pdfPageSize: PDFPageSize {
        settings.string(forKey: Self.pdfPageSizeKey).flatMap(PDFPageSize.init(rawValue:)) ?? .a4
    }

    func applyPDFPageSize() {
        send(.setPDFPageSize(pdfPageSize))
    }

    func applyCurrentThemeAndFontSize() {
        send(.setTheme(cssFileName: theme.cssFileName, isDark: theme.isDark))
        send(.setFontSize(Int(fontSize)))
        applyFonts()
    }

    private func applyPageWidth() {
        let saved = settings.integer(forKey: PreviewPageWidth.widthKey)
        let width = PreviewPageWidth.clamped(saved)
        send(.setPageWidth(settings.bool(forKey: PreviewPageWidth.unlimitedKey) ? nil : width))
    }

    func applyFonts() {
        send(.setFonts(PreviewFont.stacks(defaults: settings)))
    }

    var mathBracketDelimiters: Bool {
        settings.bool(forKey: Self.mathBracketDelimitersKey)
    }

    func applyMathOptions() {
        appliedBracketDelimiters = mathBracketDelimiters
        send(.setMathOptions(bracketDelimiters: appliedBracketDelimiters))
    }

    /// The delimiters only take effect at render time, so re-render what is on
    /// screen. When the renderer is not ready yet, rendererDidLoad() passes
    /// the setting before rendering.
    private func mathOptionsDidChange() {
        guard isRendererReady else { return }
        let previous = appliedBracketDelimiters
        applyMathOptions()
        guard let markdown = lastRenderedMarkdown else { return }
        if previous != appliedBracketDelimiters {
            readingHistory.parserChanged(text: markdown, bracketDelimiters: appliedBracketDelimiters)
        }
        renderMarkdown(markdown)
    }

    private func applyFrontMatter() {
        send(.setFrontMatterShown(settings.bool(forKey: Self.showsFrontMatterKey)))
    }

    /// Like the delimiters, it takes effect at render time. The blocks of the
    /// page stay the same, and with them the saved reading position.
    private func frontMatterDidChange() {
        guard isRendererReady else { return }
        applyFrontMatter()
        if let markdown = lastRenderedMarkdown { renderMarkdown(markdown) }
    }

    func applySystemAppearance(isDark: Bool) {
        currentSystemIsDark = isDark
        applySettingsTheme()
    }

}
