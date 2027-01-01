import AppKit
import SwiftUI

final class AppDelegate: NSObject, NSApplicationDelegate {
    private weak var lastPlacedWindow: NSWindow?
    private var closeTracker = DocumentCloseTracker()

    override init() {
        super.init()
        // SwiftUI shows the first window before applicationDidFinishLaunching,
        // so register here or the launch-restore notifications are missed.
        // A test host skips this: tests post open-file notifications for temp
        // files they deleted.
        if !TestEnvironment.isRunningUnitTests {
            registerWindowOpeningObservers()
        }
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleDocumentWindowWillClose(_:)),
            name: .documentWindowWillClose,
            object: nil
        )
    }

    func registerCommandObserver() {
        NotificationCenter.default.addObserver(
            self, selector: #selector(handleCommandWithoutDocumentWindow(_:)), name: .commandWithoutDocumentWindow, object: nil)
    }

    private func registerWindowOpeningObservers() {
        registerCommandObserver()
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleOpenLocalDocument(_:)),
            name: .openLocalDocument,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleOpenNewDocumentWindow(_:)),
            name: .openNewDocumentWindow,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleOpenDocumentInWindow(_:)),
            name: .openDocumentInWindow,
            object: nil
        )
    }

    func applicationDidFinishLaunching(_: Notification) {
        NSWindow.allowsAutomaticWindowTabbing = true
    }

    /// Quitting does not call windowShouldClose, so ask about every unsaved
    /// document here.
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        Self.terminateReply(for: sender.windows)
    }

    /// Cancels the quit as soon as one document is to be kept. Closed windows
    /// are skipped: their changes were already saved or discarded.
    static func terminateReply(for windows: [NSWindow]) -> NSApplication.TerminateReply {
        for window in windows {
            guard let coordinator = window.delegate as? WindowCloseInterceptor.Coordinator,
                  !coordinator.didClose
            else { continue }
            let mayClose = MainActor.assumeIsolated { coordinator.windowShouldClose(window) }
            if !mayClose { return .terminateCancel }
        }
        return .terminateNow
    }

    func applicationWillTerminate(_: Notification) {
        OpenDocumentStore.shared.isTerminating = true
    }

    /// Off by default: closing the last document quits.
    static let showsWelcomeAfterLastCloseKey = "showWelcomeAfterLastDocumentClosed"

    func applicationShouldTerminateAfterLastWindowClosed(_: NSApplication) -> Bool {
        // Test windows close as tests tear down; without this guard the host
        // app quits mid-suite with a clean exit 0 and kills the test runner.
        if TestEnvironment.isRunningUnitTests { return false }
        let defaults = UserDefaults.standard
        let action = LastWindowClosedAction.decide(
            isTerminating: OpenDocumentStore.shared.isTerminating,
            closedDocument: closeTracker.consumeForLastWindowClosed(),
            showsWelcome: defaults.bool(forKey: Self.showsWelcomeAfterLastCloseKey)
        )
        switch action {
        case .showWelcome:
            openWelcomeWindow()
            return false
        case .quit:
            return true
        }
    }

    func applicationShouldHandleReopen(_: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        // Open a new document only when no window exists at all (macOS unminimizes minimized windows)
        if !flag, !NSApp.windows.contains(where: \.isMiniaturized) {
            openNewDocumentWindow()
        }
        return true
    }

    func application(_: NSApplication, open urls: [URL]) {
        // One window per URL, so none is lost when several arrive together.
        // An open file is fronted, not reopened.
        urls.forEach { openOrActivate($0) }
    }

    private func openOrActivate(_ url: URL, folder: URL? = nil) {
        if (try? url.resourceValues(forKeys: [.isDirectoryKey]))?.isDirectory == true {
            openOrActivateFolder(url)
        } else {
            openOrActivateDocument(url: url, folder: folder)
        }
    }

    /// A folder given to the app gets a window of its own.
    private func openOrActivateFolder(_ folder: URL) {
        if let existing = MainActor.assumeIsolated({ DocumentSession.window(showing: folder) }) {
            if existing.isMiniaturized { existing.deminiaturize(nil) }
            existing.makeKeyAndOrderFront(nil)
            return
        }
        let window = makeDocumentWindow(
            rootView: ContentView(initialFolder: folder, restoresLastOpened: false),
            title: folder.lastPathComponent
        )
        place(window)
        window.makeKeyAndOrderFront(nil)
    }

    /// `folder` is the one that was open beside the document at the last quit.
    private func openOrActivateDocument(url: URL, folder: URL? = nil) {
        if let existing = DocumentWindowRegistry.shared.window(for: url) {
            if existing.isMiniaturized {
                existing.deminiaturize(nil)
            }
            existing.makeKeyAndOrderFront(nil)
            if let anchor = url.fragment(percentEncoded: false), !anchor.isEmpty {
                NotificationCenter.default.post(
                    name: .scrollToAnchorInWindow, object: existing, userInfo: ["anchor": anchor])
            }
            // Move to the top of recents, as DocumentViewModel.load does for a
            // fresh read. AppDelegate is not MainActor-isolated, but this is
            // always called on the main thread.
            MainActor.assumeIsolated {
                RecentDocuments.shared.note(url: url)
            }
        } else {
            openDocumentInNewWindow(url: url, folder: folder)
        }
    }

    /// With no key document window (all closed or minimised, or Settings in
    /// front) nobody else would open these.
    @objc private func handleCommandWithoutDocumentWindow(_ notification: Notification) {
        // A document window behind its own sheet stays in charge.
        if let key = NSApp.keyWindow, DocumentWindowRegistry.shared.contains(key.sheetParent ?? key) { return }
        switch notification.object as? DocumentCommand {
        case .new:
            openNewDocumentWindow()
        case .open:
            if let url = MainActor.assumeIsolated({ DocumentViewModel.chooseDocument() }) {
                openOrActivateDocument(url: url)
            }
        case .openRecent(let url):
            openOrActivateDocument(url: url)
        case .openFolder:
            if let folder = MainActor.assumeIsolated({ DocumentSession.chooseFolder() }) {
                openOrActivateFolder(folder)
            }
        case .openRecentFolder(let folder):
            openOrActivateFolder(folder)
        default:
            break
        }
    }

    @objc private func handleOpenDocumentInWindow(_ notification: Notification) {
        guard let url = notification.object as? URL else { return }
        openOrActivate(url, folder: notification.userInfo?["folder"] as? URL)
    }

    @objc private func handleOpenLocalDocument(_ notification: Notification) {
        // In-document links open in a tab of the front document window regardless of system settings; front it when already open
        guard let url = notification.object as? URL else { return }
        let line = notification.userInfo?["line"] as? Int
        if DocumentWindowRegistry.shared.window(for: url) != nil {
            openOrActivateDocument(url: url)
            if let line {
                MainActor.assumeIsolated { DocumentSession.session(showing: url)?.renderer.scrollToLine(line) }
            }
        } else {
            openDocumentInNewTab(url: url, line: line, source: notification.userInfo?["folderSource"] as? DocumentSession)
        }
    }

    @objc private func handleOpenNewDocumentWindow(_ notification: Notification) {
        openNewDocumentWindow(duplicating: notification.userInfo?["duplicate"] as? DocumentViewModel.Duplicate)
    }

    @objc private func handleDocumentWindowWillClose(_ notification: Notification) {
        closeTracker.windowWillClose(hadDocument: notification.userInfo?["hasDocument"] as? Bool ?? false)
        // Closing a tab group delivers windowWillClose in a burst. Once that
        // settles, carry the record into the next closing run only when a
        // document window is left.
        DispatchQueue.main.async { [weak self] in
            let windowsRemain = NSApp.windows.contains { window in
                DocumentWindowRegistry.shared.contains(window) && (window.isVisible || window.isMiniaturized)
            }
            self?.closeTracker.closingFinished(windowsRemain: windowsRemain)
        }
    }

    /// Files from the last quit are not restored.
    private func openWelcomeWindow() {
        let window = makeDocumentWindow(
            rootView: ContentView(restoresLastOpened: false),
            title: NSLocalizedString("Welcome", comment: "")
        )
        place(window)
        window.makeKeyAndOrderFront(nil)
    }

    private func openNewDocumentWindow(duplicating original: DocumentViewModel.Duplicate? = nil) {
        let window = makeDocumentWindow(
            rootView: ContentView(startsAsNewDocument: true, original: original),
            title: "Untitled"
        )
        place(window)
        window.makeKeyAndOrderFront(nil)
    }

    private func place(_ window: NSWindow) {
        // Opening several files in a row does not switch the key window while
        // the app is inactive. Judge by the front-to-back order, counting the
        // most recently placed window (possibly unregistered) as a reference.
        let reference = NSApp.orderedWindows.first { candidate in
            candidate !== window && candidate.isVisible
                && (candidate === lastPlacedWindow || DocumentWindowRegistry.shared.contains(candidate))
        }
        if let reference, let screen = reference.screen ?? NSScreen.main {
            let point = WindowPlacement.cascadedTopLeft(
                from: reference.frame,
                windowSize: window.frame.size,
                visibleFrame: screen.visibleFrame
            )
            window.setFrameTopLeftPoint(point)
        } else {
            window.center()
        }
        lastPlacedWindow = window
    }

    private func makeDocumentWindow(rootView: ContentView, title: String) -> NSWindow {
        let hosting = NSHostingController(rootView: rootView)
        // NSWindow(contentViewController:) leaves the NavigationSplitView
        // sidebar toggle off the toolbar, so build the window first and attach
        // the content after. Match the WindowGroup window's style (including
        // .fullSizeContentView) so tabs look the same.
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 960, height: 700),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        window.contentViewController = hosting
        window.setContentSize(NSSize(width: 960, height: 700))
        window.minSize = NSSize(width: 800, height: 600)
        window.title = title
        window.isReleasedWhenClosed = false
        window.toolbarStyle = .unified
        // Whether it tabs is the system setting "Prefer tabs when opening documents" (tabbingMode stays the default .automatic)
        window.tabbingIdentifier = DocumentWindowRegistry.tabbingIdentifier
        return window
    }

    private func openDocumentInNewWindow(url: URL, folder: URL? = nil) {
        guard let content = loadWindowContent(url: url, folder: folder) else { return }
        let window = makeDocumentWindow(rootView: content, title: url.lastPathComponent)
        // Register before showing, so the same URL arriving before ContentView registers cannot duplicate
        DocumentWindowRegistry.shared.register(window: window, url: url)
        place(window)
        window.makeKeyAndOrderFront(nil)
    }

    private func openDocumentInNewTab(url: URL, line: Int?, source: DocumentSession?) {
        let front = NSApp.orderedWindows.first { candidate in
            candidate.isVisible && DocumentWindowRegistry.shared.contains(candidate)
        }
        guard let front else {
            openDocumentInNewWindow(url: url)
            return
        }
        guard let content = loadWindowContent(url: url, line: line, source: source) else { return }
        let window = makeDocumentWindow(rootView: content, title: url.lastPathComponent)
        DocumentWindowRegistry.shared.register(window: window, url: url)
        front.addTabbedWindow(window, ordered: .above)
        window.makeKeyAndOrderFront(nil)
    }

    private func loadWindowContent(
        url: URL, folder: URL? = nil, line: Int? = nil, source: DocumentSession? = nil
    ) -> ContentView? {
        MainActor.assumeIsolated {
            let session = DocumentSession()
            if let folder { session.openFolder(folder, reveals: false) }
            if let source {
                session.showFolderNavigation(from: source)
                if line != nil { session.useFolderHit(source.folderSearch.query) }
            }
            guard session.document.load(url: url) else {
                let alert = NSAlert()
                alert.messageText = NSLocalizedString("Error", comment: "")
                alert.informativeText = session.document.errorMessage ?? ""
                if let window = NSApp.keyWindow ?? NSApp.orderedWindows.first(where: \.isVisible) {
                    alert.beginSheetModal(for: window)
                } else {
                    alert.runModal()
                }
                return nil
            }
            return ContentView(openedSession: session, initialLine: line)
        }
    }
}

/// "Showed a document" is ORed across a closing run, so mixed
/// document/welcome tab groups close the same way in any order.
struct DocumentCloseTracker {
    private(set) var closedWindowHadDocument = false

    mutating func windowWillClose(hadDocument: Bool) {
        closedWindowHadDocument = closedWindowHadDocument || hadDocument
    }

    mutating func closingFinished(windowsRemain: Bool) {
        if windowsRemain {
            closedWindowHadDocument = false
        }
    }

    mutating func consumeForLastWindowClosed() -> Bool {
        defer { closedWindowHadDocument = false }
        return closedWindowHadDocument
    }
}

enum LastWindowClosedAction: Equatable {
    case showWelcome
    case quit

    /// Keep the existing Boolean preference when the radio selection changes.
    var preferenceValue: Bool { self == .showWelcome }

    static func decide(isTerminating: Bool, closedDocument: Bool, showsWelcome: Bool) -> Self {
        if isTerminating { return .quit }
        return showsWelcome && closedDocument ? .showWelcome : .quit
    }
}

extension Notification.Name {
    static let openNewDocumentWindow = Notification.Name("Quikan.openNewDocumentWindow")
    /// object carries a URL.
    static let openDocumentInWindow = Notification.Name("Quikan.openDocumentInWindow")
    /// `object` is the window, `userInfo["anchor"]` the heading to show.
    static let scrollToAnchorInWindow = Notification.Name("Quikan.scrollToAnchorInWindow")
    /// userInfo["hasDocument"] carries whether the window showed a document.
    static let documentWindowWillClose = Notification.Name("Quikan.documentWindowWillClose")
}
