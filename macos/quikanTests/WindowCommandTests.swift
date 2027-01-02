import AppKit
import SwiftUI
import WebKit
import XCTest
@testable import Quikan

/// A window that says whether it is key: test-host windows never become key.
private final class CommandWindow: NSWindow {
    var key = false
    override var isKeyWindow: Bool { key }
    override var canBecomeKey: Bool { true }
}

/// Menu commands reach the document in the key window and no other.
@MainActor
final class WindowCommandTests: XCTestCase {

    override func setUp() async throws {
        try await super.setUp()
        DocumentSession.defaults = try makeDefaults()
    }

    override func tearDown() async throws {
        DocumentSession.defaults = .standard
        try await super.tearDown()
    }

    /// Runs a menu command by its title, the way the menu item does.
    private func choose(_ id: String) {
        AppCommands.command(withID: id).action.perform(openHelp: {})
    }

    private func open(_ text: String?, isKey: Bool) async throws -> (CommandWindow, URL?) {
        let url = try text.map { text in
            let url = try makeTemporaryDirectory().appendingPathComponent("doc.md")
            try text.write(to: url, atomically: true, encoding: .utf8)
            return url
        }
        let window = CommandWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1200, height: 800),
            styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentViewController = NSHostingController(
            rootView: ContentView(initialURL: url, restoresLastOpened: false)
        )
        window.setContentSize(NSSize(width: 1200, height: 800))
        window.key = isKey
        if isKey {
            // Takes the focus from the app's own window, which has it on CI and would get the commands too.
            window.makeKeyAndOrderFront(nil)
        } else {
            window.orderFront(nil)
        }
        addTeardownBlock { @MainActor in
            // The closed window can stay in memory for a while and must not get the commands of the next test.
            window.key = false
            window.close()
        }
        try await waitUntil { url == nil || DocumentWindowRegistry.shared.window(for: url!) === window }
        // The window reaches its content on the next pass of the run loop.
        try await Task.sleep(for: .milliseconds(300))
        return (window, url)
    }

    private func views<T: NSView>(_: T.Type, in view: NSView?) -> [T] {
        guard let view else { return [] }
        return (view as? T).map { [$0] } ?? view.subviews.flatMap { views(T.self, in: $0) }
    }

    private func editor(in window: NSWindow) -> NSTextView? {
        // The search field's own text view is not the editor.
        views(NSTextView.self, in: window.contentView).first { !$0.isFieldEditor }
    }

    private func searchFields(in window: NSWindow) -> Int {
        views(NSTextField.self, in: window.contentView).filter(\.isEditable).count
    }

    /// The commands posted while `body` runs, with what they carry.
    private func posted(_ name: Notification.Name, _ body: () -> Void) -> [Notification] {
        var received: [Notification] = []
        let token = NotificationCenter.default.addObserver(forName: name, object: nil, queue: nil) { received.append($0) }
        defer { NotificationCenter.default.removeObserver(token) }
        body()
        return received
    }

    func testOpensUnwrappedEditorWithHorizontalScrolling() async throws {
        DocumentSession.defaults.set("editor", forKey: "openMode")
        DocumentSession.defaults.set(false, forKey: "editorWordWrap")
        let text = String(repeating: "source ", count: 300)
        let (front, _) = try await open(text, isKey: true)
        let view = try XCTUnwrap(editor(in: front))
        let scroll = try XCTUnwrap(view.enclosingScrollView)
        XCTAssertTrue(scroll.hasHorizontalScroller)
        XCTAssertGreaterThan(view.frame.width, scroll.contentSize.width)
        XCTAssertEqual(view.string, text)
    }

    func testOpenModeIsAppliedOnSuccessfulFileOpenOnly() throws {
        let defaults = DocumentSession.defaults
        defaults.set(true, forKey: "isEditorMode")
        let session = DocumentSession()
        XCTAssertTrue(session.isEditorMode)
        let folder = try makeTemporaryDirectory()
        let first = try makeFile("first.md", in: folder)
        let second = try makeFile("next.md", in: folder)
        defaults.set("reading", forKey: "openMode")
        XCTAssertTrue(session.document.load(url: first))
        XCTAssertFalse(session.isEditorMode)
        XCTAssertTrue(defaults.bool(forKey: "isEditorMode"))

        defaults.set("editor", forKey: "openMode")
        session.document.requestReload()
        XCTAssertFalse(session.isEditorMode)
        XCTAssertTrue(session.document.replace(with: second))
        XCTAssertTrue(session.isEditorMode)
        session.perform(.toggleEditor)
        XCTAssertFalse(defaults.bool(forKey: "isEditorMode"))
        defaults.set("last", forKey: "openMode")
        let next = DocumentSession()
        XCTAssertFalse(next.isEditorMode)
        next.startNewDocument()
        XCTAssertTrue(next.isEditorMode)
        XCTAssertFalse(defaults.bool(forKey: "isEditorMode"))
    }

    func testPageDefaultsPreserveLanguagePrivacyAndOtherPanes() {
        let defaults = DocumentSession.defaults
        defaults.set("ja", forKey: "appLanguage")
        defaults.set(false, forKey: "restoreLastFile")
        defaults.set(false, forKey: "rememberReadingPosition")
        defaults.set(["keep"], forKey: "readingPositions")
        defaults.set("editor", forKey: "openMode")
        defaults.set("relaxed", forKey: "paragraphSpacing")
        defaults.set(23, forKey: "editorFontSize")
        defaults.set(20, forKey: "fontSize")
        defaults.set(true, forKey: "showsFrontMatter")
        let original = AppearanceSnapshot(defaults)

        PreferencesView.Tab.general.restoreDefaults(in: defaults)
        XCTAssertNil(defaults.object(forKey: "openMode"))
        XCTAssertEqual(defaults.string(forKey: "paragraphSpacing"), "relaxed")
        PreferencesView.Tab.reading.restoreDefaults(in: defaults)
        XCTAssertNil(defaults.object(forKey: "paragraphSpacing"))
        XCTAssertEqual(defaults.integer(forKey: "editorFontSize"), 23)
        PreferencesView.Tab.editor.restoreDefaults(in: defaults)
        XCTAssertNil(defaults.object(forKey: "editorFontSize"))
        XCTAssertEqual(defaults.integer(forKey: "fontSize"), 20)
        PreferencesView.Tab.appearance.restoreDefaults(in: defaults)
        XCTAssertNil(defaults.object(forKey: "fontSize"))
        XCTAssertTrue(defaults.bool(forKey: "showsFrontMatter"))
        PreferencesView.Tab.markdown.restoreDefaults(in: defaults)
        XCTAssertNil(defaults.object(forKey: "showsFrontMatter"))
        original.restore(to: defaults)
        XCTAssertEqual(defaults.integer(forKey: "fontSize"), 20)
        XCTAssertEqual(defaults.string(forKey: "appLanguage"), "ja")
        XCTAssertEqual(defaults.object(forKey: "restoreLastFile") as? Bool, false)
        XCTAssertEqual(defaults.object(forKey: "rememberReadingPosition") as? Bool, false)
        XCTAssertEqual(defaults.stringArray(forKey: "readingPositions"), ["keep"])
    }

    func test_toggleEditorMode_reachesOnlyTheKeyWindow() async throws {
        let (front, _) = try await open("# Front", isKey: true)
        let (back, _) = try await open("# Back", isKey: false)
        XCTAssertNil(editor(in: front))

        choose("Toggle Editor Mode")
        try await waitUntil { self.editor(in: front) != nil }
        XCTAssertNil(editor(in: back))
        XCTAssertTrue(DocumentSession.defaults.bool(forKey: "isEditorMode"))

        choose("Toggle Editor Mode")
        try await waitUntil { self.editor(in: front) == nil }
        XCTAssertFalse(DocumentSession.defaults.bool(forKey: "isEditorMode"))
    }

    func test_save_writesTheKeyWindowsEdits() async throws {
        let (front, url) = try await open("old", isKey: true)
        choose("Toggle Editor Mode")
        try await waitUntil { self.editor(in: front) != nil }
        let textView = try XCTUnwrap(editor(in: front))
        textView.insertText("new", replacementRange: NSRange(location: 0, length: 3))
        try await waitUntil { front.isDocumentEdited }

        front.key = false
        choose("Save")
        XCTAssertEqual(try String(contentsOf: XCTUnwrap(url), encoding: .utf8), "old")

        front.key = true
        choose("Save")
        XCTAssertEqual(try String(contentsOf: XCTUnwrap(url), encoding: .utf8), "new")
        try await waitUntil { !front.isDocumentEdited }
    }

    func test_reload_readsTheFileAgain() async throws {
        let (front, url) = try await open("old", isKey: true)
        choose("Toggle Editor Mode")
        try await waitUntil { self.editor(in: front)?.string == "old" }
        try "from disk".write(to: XCTUnwrap(url), atomically: true, encoding: .utf8)

        choose("Reload")

        try await waitUntil { self.editor(in: front)?.string == "from disk" }
    }

    func test_find_showsTheSearchBar_andReplaceNeedsTheEditor() async throws {
        let (front, _) = try await open("text", isKey: true)
        let before = searchFields(in: front)

        choose("Find and Replace…")
        try await waitUntil { self.searchFields(in: front) == before + 1 }

        choose("Toggle Editor Mode")
        try await waitUntil { self.editor(in: front) != nil }
        choose("Find and Replace…")
        try await waitUntil { self.searchFields(in: front) == before + 2 }

        // Leaving the editor turns the search back to the preview.
        choose("Toggle Editor Mode")
        try await waitUntil { self.searchFields(in: front) == before + 1 }
    }

    func test_replaceUsesTheSelectedOccurrenceAndUndoesIt() async throws {
        let text = "📷 Tripod Tripod Tripod"
        let (front, url) = try await open(text, isKey: true)
        choose("Toggle Editor Mode")
        try await waitUntil { self.editor(in: front)?.string == text }
        let view = try XCTUnwrap(editor(in: front))
        let session = try XCTUnwrap(DocumentSession.session(showing: XCTUnwrap(url)))
        front.makeFirstResponder(view)
        view.setSelectedRange(NSRange(location: 10, length: 6))
        choose("Find and Replace…")
        try await waitUntil { session.editorSearch.status?.current == 2 && self.searchFields(in: front) >= 2 }
        XCTAssertEqual(session.search.text, "Tripod")
        try await waitUntil { session.renderer.search.status?.total == 3 }
        let web = try XCTUnwrap(session.renderer.webView)
        let marked = try await web.evaluateJavaScript("document.querySelectorAll('mark.quikan-search-current').length")
        XCTAssertEqual(marked as? Int, 0, "a passive preview must not select a different occurrence")
        session.editorSearch.replaceCurrent(with: "Camera")
        XCTAssertEqual(view.string, "📷 Tripod Camera Tripod")
        view.undoManager?.undo()
        XCTAssertEqual(view.string, text)
    }

    func test_replaceDoesNotUseMultilineOrInactiveSelections() async throws {
        let (front, url) = try await open("one\ntwo", isKey: true)
        choose("Toggle Editor Mode")
        try await waitUntil { self.editor(in: front)?.string == "one\ntwo" }
        let view = try XCTUnwrap(editor(in: front))
        let session = try XCTUnwrap(DocumentSession.session(showing: XCTUnwrap(url)))
        session.search.text = "keep"
        front.makeFirstResponder(view)
        view.selectAll(nil)
        choose("Find and Replace…")
        XCTAssertEqual(session.search.text, "keep")
        front.makeFirstResponder(nil)
        view.setSelectedRange(NSRange(location: 0, length: 3))
        choose("Find and Replace…")
        XCTAssertEqual(session.search.text, "keep")
    }

    func test_outlineMissSearchesThePreviewAndDoesNotChangeTheReadingAnchor() async throws {
        let (front, url) = try await open("# Night\n\n## Star trails\n\nTripod\n\n## Packing list\n\nTripod", isKey: true)
        let session = try XCTUnwrap(DocumentSession.session(showing: XCTUnwrap(url)))
        try await waitUntil { session.sidebar.tocItems.count == 3 }
        DocumentSession.defaults.set(1, forKey: "outlineMaxLevel")
        XCTAssertEqual(session.sidebar.outline(through: 1).map(\.title), ["Night"])
        let headings = session.sidebar.tocItems
        XCTAssertTrue(TableOfContentsView.tree(headings, matching: "tripod").isEmpty)
        let filtered = TableOfContentsView.tree(headings, matching: "STAR")
        XCTAssertEqual(filtered.first?.item.title, "Night")
        XCTAssertEqual(filtered.first?.children.map(\.item.title), ["Star trails"])
        XCTAssertEqual(TableOfContentsView.tree(headings, matching: "").first?.children.count, 2)
        session.findInPreview("Tripod")
        try await waitUntil { session.renderer.search.status?.section == "Star trails" }
        XCTAssertEqual(session.search.target, .preview)
        XCTAssertTrue(session.search.isVisible)
        let anchor = session.sidebar.currentAnchor
        session.perform(.findNext)
        try await waitUntil { session.renderer.search.status?.section == "Packing list" }
        XCTAssertEqual(session.renderer.search.activeAnchor, headings[2].anchor)
        XCTAssertEqual(session.sidebar.currentAnchor, anchor)
        session.search.isVisible = false
        try await waitUntil { session.renderer.search.activeAnchor == nil }
        XCTAssertTrue(front.isVisible)
    }

    func test_appearanceInspectorKeepsTheLiveDocumentAndRevertsOnlyAppearance() async throws {
        let (front, url) = try await open("# Night\n\nTripod\n\n```\nprint('stars')\n```", isKey: true)
        let session = try XCTUnwrap(DocumentSession.session(showing: XCTUnwrap(url)))
        front.setContentSize(NSSize(width: 960, height: 700))
        try await waitUntil { session.sidebar.tocItems.count == 1 && session.windowWidth <= 960 }
        let web = try XCTUnwrap(session.renderer.webView)
        try await waitUntil { web.bounds.width <= front.frame.width - 170 }
        let originalWidth = web.bounds.width
        let settings = DocumentSession.defaults
        let baseline = AppearanceSnapshot(settings)
        session.appearancePreview = baseline
        try await waitUntil {
            !session.isSidebarVisible && web.bounds.width < originalWidth - 50 && web.bounds.width > front.frame.width - 520
        }
        let width = await WKWebViewRendererBridge.availableWidth(in: web)
        XCTAssertGreaterThan(try XCTUnwrap(width), 500)
        XCTAssertTrue(session.renderer.webView === web)
        XCTAssertTrue(front.isVisible)
        settings.set(500, forKey: PreviewPageWidth.widthKey)
        settings.set("Courier", forKey: PreviewFont.codeKey)
        settings.set(19, forKey: RenderViewModel.fontSizeKey)
        settings.set("letter", forKey: RenderViewModel.pdfPageSizeKey)
        let center = NotificationCenter.default
        center.post(name: .previewPageWidthChanged, object: nil)
        center.post(name: .previewFontsChanged, object: nil)
        center.post(name: .previewFontSizeChanged, object: 19.0)
        func verifyCSS(_ width: String, _ size: Int, courier: Bool) async throws {
            let condition = """
                const style = document.documentElement.style;
                return style.getPropertyValue('--content-max-width') === '\(width)'
                    && style.getPropertyValue('--font-size') === '\(size)px'
                    && style.getPropertyValue('--code-font').includes('Courier') === \(courier)
                    && document.querySelector('pre').textContent.includes('stars');
                """
            for _ in 0..<100 {
                if try await web.callAsyncJavaScript(condition, contentWorld: .page) as? Bool == true { return }
                try await Task.sleep(for: .milliseconds(25))
            }
            XCTFail("Expected live preview at \(width) and \(size) pt")
        }
        try await verifyCSS("500px", 19, courier: true)
        session.comparingWidth = true
        try await waitUntil { web.bounds.width > front.frame.width - 10 }
        XCTAssertNotNil(session.appearancePreview)
        XCTAssertFalse(session.isSidebarVisible)
        session.comparingWidth = false
        try await waitUntil {
            let panel = front.frame.width - web.bounds.width
            return panel >= 345 && panel <= 360
        }
        XCTAssertNotNil(session.appearancePreview)
        let resumedWidth = await WKWebViewRendererBridge.availableWidth(in: web)
        XCTAssertGreaterThan(try XCTUnwrap(resumedWidth), 500)
        try await verifyCSS("500px", 19, courier: true)
        baseline.restore(to: settings)
        try await verifyCSS("760px", 16, courier: false)
        XCTAssertNil(settings.object(forKey: PreviewFont.codeKey))
        XCTAssertEqual(session.renderer.pdfPageSize, .letter)
        session.appearancePreview = nil
        try await waitUntil { session.isSidebarVisible && abs(web.bounds.width - originalWidth) < 4 }
        session.isSidebarVisible = false
        session.appearancePreview = baseline
        session.isSidebarVisible = true
        session.appearancePreview = nil
        XCTAssertFalse(session.isSidebarVisible, "the prior manual choice survives temporary changes")
        XCTAssertFalse(session.document.isDirty)
    }

    func test_outlineFilterStaysAtTheTopAndHandsOffToFind() async throws {
        let (window, file) = try await open("# Night\n\nTripod", isKey: true)
        let session = try XCTUnwrap(DocumentSession.session(showing: XCTUnwrap(file)))
        func field() -> NSTextField? {
            views(NSTextField.self, in: window.contentView).first { $0.isEditable }
        }
        try await waitUntil { field() != nil && session.sidebar.tocItems.count == 1 }
        let filter = try XCTUnwrap(field())
        let y = filter.convert(filter.bounds, to: nil).midY
        window.makeFirstResponder(filter)
        let editor = try XCTUnwrap(filter.currentEditor() as? NSTextView)
        editor.insertText("tripod", replacementRange: editor.selectedRange())
        try await waitUntil { filter.stringValue == "tripod" }
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertEqual(filter.convert(filter.bounds, to: nil).midY, y, accuracy: 2)
        var query = "  tripod "
        let fieldView = SidebarFilter(title: "Filter contents", text: Binding(get: { query }, set: { query = $0 }))
        fieldView.clear(then: session.findInPreview)
        XCTAssertTrue(query.isEmpty)
        XCTAssertEqual(session.search.text, "tripod")
        XCTAssertTrue(session.search.isVisible)
    }

    func test_fileFilterClearRestoresRows() async throws {
        let folder = FolderViewModel()
        let root = try makeTemporaryDirectory()
        try makeFile("doc.md", in: root)
        try makeFile("other.md", in: root)
        folder.open(root)
        folder.filter = "doc"
        await folder.settled()
        XCTAssertEqual(folder.rows.map(\.entry.path), ["doc.md"])
        let field = SidebarFilter(title: "Filter files", text: Binding(
            get: { folder.filter }, set: { folder.filter = $0 }
        ))
        field.clear()
        XCTAssertTrue(folder.filter.isEmpty)
        XCTAssertEqual(folder.rows.map(\.entry.path), ["doc.md", "other.md"])
    }

    func test_findAfterFolderHitUsesTheClickedTermOnly() async throws {
        let (_, file) = try await open("# Gear\nCamera at dusk. Camera at dawn.", isKey: true)
        let url = try XCTUnwrap(file)
        let session = try XCTUnwrap(DocumentSession.session(showing: url))
        session.openFolder(url.deletingLastPathComponent())
        session.search.text = "Tripod"
        session.perform(.findInFolder)
        session.folderSearch.query = "Camera"
        await session.folderSearch.settled()
        let result = try XCTUnwrap(session.folderSearch.results.first)
        XCTAssertEqual(session.search.text, "Tripod")
        session.openFromFolder(result.path, line: try XCTUnwrap(result.hits.first?.line))
        session.perform(.find)
        XCTAssertEqual(session.search.text, "Camera")
        try await waitUntil { session.renderer.search.status?.total == 2 }
    }

    func test_commandsWithoutADocument_doNothing() async throws {
        let (front, _) = try await open(nil, isKey: true)
        let before = searchFields(in: front)

        for id in ["Find…", "Find and Replace…", "Find Next", "Next Section", "Export as HTML…", "Print…", "Save As…"] { choose(id) }
        XCTAssertEqual(posted(.openNewDocumentWindow) { self.choose("Duplicate") }.count, 0)
        try await Task.sleep(for: .milliseconds(200))

        XCTAssertEqual(searchFields(in: front), before)
        XCTAssertNil(front.attachedSheet)
    }

    func test_duplicate_handsOverTheTextAndAName() async throws {
        _ = try await open("# Text", isKey: true)

        let requests = posted(.openNewDocumentWindow) { choose("Duplicate") }

        XCTAssertEqual(requests.count, 1)
        let duplicate = requests.first?.userInfo?["duplicate"] as? DocumentViewModel.Duplicate
        XCTAssertEqual(duplicate?.text, "# Text")
        XCTAssertEqual(duplicate?.suggestedFileName, String(format: NSLocalizedString("%@ copy", comment: ""), "doc") + ".md")
    }

    func test_new_opensAWindow_orStartsInAnEmptyOne() async throws {
        let (document, _) = try await open("# Text", isKey: true)
        XCTAssertEqual(posted(.openNewDocumentWindow) { choose("New") }.count, 1)
        document.key = false

        let (welcome, _) = try await open(nil, isKey: true)
        XCTAssertEqual(posted(.openNewDocumentWindow) { choose("New") }.count, 0)
        try await waitUntil { self.editor(in: welcome) != nil }
    }

    func test_theme_changesOnlyTheKeyWindow() async throws {
        let (front, _) = try await open("text", isKey: true)
        let (back, _) = try await open("text", isKey: false)
        let backBefore = back.appearance?.name

        for theme in try [XCTUnwrap(MarkdownTheme.withId("nord")), XCTUnwrap(MarkdownTheme.withId("one-light"))] {
            DocumentSession.send(.selectTheme(theme))
            try await waitUntil { front.appearance?.name == (theme.isDark ? .darkAqua : .aqua) }
            // The windows update apart, so the back one could follow a little later.
            try await Task.sleep(for: .milliseconds(200))
            XCTAssertEqual(back.appearance?.name, backBefore)
        }
    }

    func test_toggleSidebar_showsAndHidesTheColumn() async throws {
        let (front, _) = try await open("# Heading\n\ntext", isKey: true)
        // SwiftUI adds an outer split for the appearance inspector. Check how much
        // space the sidebar really leaves for the document, independent of nesting.
        let web = try XCTUnwrap(views(WKWebView.self, in: front.contentView).first)
        let isShown = { web.bounds.width > 0 && web.bounds.width <= front.frame.width - 170 }
        try await waitUntil(isShown)

        choose("Toggle Sidebar")
        try await waitUntil { web.bounds.width > front.frame.width - 10 }

        choose("Toggle Sidebar")
        try await waitUntil(isShown)
    }

    func test_commandPalette_opensInTheKeyWindow() async throws {
        let (front, _) = try await open("text", isKey: true)
        let before = searchFields(in: front)

        choose("Command Palette…")

        try await waitUntil { self.searchFields(in: front) == before + 1 }
    }

    func test_duplicate_hasTheLastKeystroke() async throws {
        let (front, _) = try await open("text", isKey: true)
        choose("Toggle Editor Mode")
        try await waitUntil { self.editor(in: front) != nil }
        try XCTUnwrap(editor(in: front)).insertText("7", replacementRange: NSRange(location: 0, length: 0))

        let requests = posted(.openNewDocumentWindow) { choose("Duplicate") }

        XCTAssertEqual((requests.first?.userInfo?["duplicate"] as? DocumentViewModel.Duplicate)?.text, "7text")
    }

    // MARK: - the focus after a palette

    private func press(_ characters: String, _ code: UInt16, in window: NSWindow) throws {
        window.sendEvent(try XCTUnwrap(NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
            windowNumber: window.windowNumber, context: nil, characters: characters,
            charactersIgnoringModifiers: characters, isARepeat: false, keyCode: code)))
    }

    private func openWithFocusedEditor(_ text: String) async throws -> (CommandWindow, NSTextView, DocumentSession) {
        let (front, url) = try await open(text, isKey: true)
        choose("Toggle Editor Mode")
        try await waitUntil { self.editor(in: front) != nil }
        let textView = try XCTUnwrap(editor(in: front))
        XCTAssertTrue(front.makeFirstResponder(textView))
        return (front, textView, try XCTUnwrap(DocumentSession.session(showing: XCTUnwrap(url))))
    }

    /// Opens a palette, then types a command and presses Return, or Escape for nil.
    private func usePalette(_ opener: String = "Command Palette…", for command: String?,
                            in window: NSWindow, _ session: DocumentSession) async throws {
        let before = fieldEditor(in: window)?.delegate
        choose(opener)
        try await waitUntil { self.fieldEditor(in: window).map { $0.delegate !== before } ?? false }
        let field = fieldEditor(in: window)?.delegate as? NSView
        if let command {
            fieldEditor(in: window)?.insertText(command, replacementRange: NSRange(location: NSNotFound, length: 0))
            // Return runs the first row, so the list must be down to this one.
            try await waitUntil {
                self.views(NSScrollView.self, in: window.contentView).contains {
                    $0.frame.width == 480 && ($0.documentView?.frame.height ?? 0) < 60
                }
            }
            try press("\r", 36, in: window)
        } else {
            try press("\u{1b}", 53, in: window)
        }
        // It fades out, and could take the focus with it when it goes.
        try await waitUntil { session.palette == nil && field?.window == nil }
    }

    private func fieldEditor(in window: NSWindow) -> NSTextView? {
        (window.firstResponder as? NSTextView).flatMap { $0.isFieldEditor ? $0 : nil }
    }

    func test_closedPalette_givesTheFocusBack() async throws {
        let (front, textView, session) = try await openWithFocusedEditor("text")
        session.openFolder(try makeTemporaryDirectory())
        front.makeFirstResponder(textView)
        for opener in ["Command Palette…", "Open Quickly…"] {
            try await usePalette(opener, for: nil, in: front, session)
            XCTAssertTrue(front.firstResponder === textView, opener)
        }
        // One palette opened over the other.
        choose("Command Palette…")
        try await waitUntil { self.fieldEditor(in: front) != nil }
        let first = fieldEditor(in: front)?.delegate as? NSView
        try await usePalette("Open Quickly…", for: nil, in: front, session)
        try await waitUntil { first?.window == nil }
        XCTAssertTrue(front.firstResponder === textView, "one palette over the other")
        try press("8", 28, in: front)
        XCTAssertEqual(textView.string, "8text")

        // The Find field shares its text view with the palette's field.
        choose("Find…")
        try await waitUntil { self.fieldEditor(in: front) != nil }
        let field = fieldEditor(in: front)?.delegate as? NSTextField
        session.search.text = "find"
        try await waitUntil { field?.stringValue == "find" }
        // Not Escape, which the Find bar can take as well.
        try await usePalette(for: "Reset Font Size", in: front, session)
        XCTAssertNotNil(field)
        try await waitUntil { self.fieldEditor(in: front)?.delegate === field }
    }

    func test_insertLinkFromThePalette_waitsForTheAddressInTheEditor() async throws {
        let (front, textView, session) = try await openWithFocusedEditor("text")
        textView.setSelectedRange(NSRange(location: 0, length: 4))
        try await usePalette(for: "Insert Link", in: front, session)
        try await waitUntil { textView.string == "[text]()" }
        try press("8", 28, in: front)
        XCTAssertEqual(textView.string, "[text](8)")
    }

    func test_findFromThePalette_searchesTheEditorThatHadTheFocus() async throws {
        let (front, textView, session) = try await openWithFocusedEditor("one two")
        try await usePalette(for: "Find…", in: front, session)
        XCTAssertTrue(session.search.isVisible)
        XCTAssertEqual(session.search.target, .editor)
        // The command's own move of the focus wins.
        try await waitUntil { self.fieldEditor(in: front) != nil }

        session.search = SearchBarState()
        try await waitUntil { self.fieldEditor(in: front) == nil }
        front.makeFirstResponder(textView)
        textView.setSelectedRange(NSRange(location: 4, length: 3))
        try await usePalette(for: "Find and Replace…", in: front, session)
        XCTAssertEqual(session.search.target, .editor)
        XCTAssertEqual(session.search.text, "two")
        try await waitUntil { self.fieldEditor(in: front) != nil }
    }
}
