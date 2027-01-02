import SwiftUI
import XCTest
@testable import Quikan

final class MarkdownEditorViewTests: XCTestCase {
    func testInitialSplitUsesAvailableDetailWidthAndKeepsMinimum() {
        XCTAssertEqual(MarkdownEditorView.initialDivider(in: 1050), 473)
        XCTAssertEqual(MarkdownEditorView.initialDivider(in: 800), 360)
        XCTAssertEqual(MarkdownEditorView.initialDivider(in: 510), 250)
    }

    // MARK: - the editor font size matches the preview body's point size

    func test_editorFontSize_matchesPreviewFontSize() {
        XCTAssertEqual(MarkdownEditorView.editorFontSize(forPreviewFontSize: 16), 16)
        XCTAssertEqual(MarkdownEditorView.editorFontSize(forPreviewFontSize: 10), 10)
        XCTAssertEqual(MarkdownEditorView.editorFontSize(forPreviewFontSize: 32), 32)
    }

    /// The preview receives the value truncated to Int, so even a fractional value renders at the same size
    func test_editorFontSize_fractionalValue_truncatedLikePreview() {
        XCTAssertEqual(MarkdownEditorView.editorFontSize(forPreviewFontSize: 17.9), 17)
    }

    @MainActor
    private func window(with content: NSView) -> NSWindow {
        let window = NSWindow(contentRect: NSRect(x: 80, y: 80, width: 500, height: 300),
                              styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = content
        addTeardownBlock { @MainActor in window.close() }
        window.makeKeyAndOrderFront(nil)
        return window
    }

    /// Runs what the editor has queued on the main queue, and what that queues in turn.
    @MainActor
    private func drain() async {
        for _ in 0..<2 {
            await withCheckedContinuation { done in DispatchQueue.main.async { done.resume() } }
        }
    }

    @MainActor
    private func makeDocument() throws -> DocumentViewModel {
        DocumentViewModel(settings: try makeDefaults())
    }

    private func firstTextView(in view: NSView) -> NSTextView? {
        (view as? NSTextView) ?? view.subviews.lazy.compactMap { self.firstTextView(in: $0) }.first
    }

    // MARK: - a newly opened editor

    private struct EditorHost: View {
        @ObservedObject var documentVM: DocumentViewModel
        let editorSearch: EditorSearchController
        let renderVM: RenderViewModel
        @ObservedObject var state: EditorState

        var body: some View {
            if state.isShown {
                MarkdownEditorView(documentVM: documentVM, previewFontSize: state.size, editorSearch: editorSearch, renderVM: renderVM)
            } else {
                Color.clear
            }
        }
    }

    private final class EditorState: ObservableObject {
        @Published var isShown = true
        @Published var size = 14.0
    }

    @MainActor
    private func host(_ text: String) async throws -> (NSView, DocumentViewModel, RenderViewModel, EditorState, NSWindow) {
        let vm = try makeDocument()
        vm.newDocument()
        vm.text = text
        let state = EditorState()
        let renderVM = RenderViewModel()
        let view = NSHostingView(rootView: EditorHost(
            documentVM: vm, editorSearch: EditorSearchController(), renderVM: renderVM, state: state))
        let window = window(with: view)
        try await waitUntil { self.firstTextView(in: view)?.string == text }
        return (view, vm, renderVM, state, window)
    }

    @MainActor
    func testLiveEditorSettingsKeepSelectionUndoAndUnsavedText() async throws {
        let defaults = try makeDefaults()
        let vm = DocumentViewModel(settings: defaults)
        vm.newDocument()
        let text = String(repeating: "long line ", count: 80)
        vm.text = text
        let state = EditorState()
        let view = NSHostingView(rootView: EditorHost(
            documentVM: vm, editorSearch: EditorSearchController(), renderVM: RenderViewModel(settings: defaults),
            state: state).defaultAppStorage(defaults))
        let window = window(with: view)
        try await waitUntil { self.firstTextView(in: view)?.string == text }
        let editor = try XCTUnwrap(firstTextView(in: view))
        window.makeFirstResponder(editor)
        editor.insertText("typed ", replacementRange: NSRange(location: 0, length: 0))
        try await waitUntil { vm.text == "typed " + text }
        let selection = editor.selectedRange()
        let scroll = try XCTUnwrap(editor.enclosingScrollView)
        XCTAssertFalse(scroll.hasHorizontalScroller)
        defaults.set("Menlo", forKey: "editorFont")
        defaults.set(22, forKey: "editorFontSize")
        defaults.set(false, forKey: "editorWordWrap")
        try await waitUntil { scroll.hasHorizontalScroller && editor.font?.pointSize == 22 }
        XCTAssertEqual(editor.font?.familyName, "Menlo")
        XCTAssertGreaterThan(editor.frame.width, scroll.contentSize.width)
        state.size = 19
        await drain()
        XCTAssertEqual(editor.font?.pointSize, 22)
        PreferencesView.Tab.editor.restoreDefaults(in: defaults)
        try await waitUntil { !scroll.hasHorizontalScroller && editor.font?.pointSize == 19 }
        XCTAssertTrue(firstTextView(in: view) === editor)
        XCTAssertEqual(editor.frame.width, scroll.contentSize.width, accuracy: 1)
        XCTAssertTrue(vm.isDirty)
        XCTAssertEqual(editor.selectedRange(), selection)
        editor.undoManager?.undo()
        try await waitUntil { vm.text == text }
        editor.setMarkedText("に", selectedRange: NSRange(location: 1, length: 0),
                             replacementRange: NSRange(location: 0, length: 0))
        defaults.set(false, forKey: "editorWordWrap")
        defaults.set(21, forKey: "editorFontSize")
        try await waitUntil { scroll.hasHorizontalScroller && editor.font?.pointSize == 21 }
        XCTAssertTrue(editor.hasMarkedText())
        XCTAssertEqual(editor.string, "に" + text)
        editor.unmarkText()
    }

    /// It opens where the preview is, and Next Section goes on from there.
    @MainActor
    func test_openedEditor_startsAtThePreviewsPlace() async throws {
        let text = (0..<200).map { $0 % 50 == 0 ? "# h\($0)" : "line \($0)" }.joined(separator: "\n")
        let (view, _, renderVM, _, _) = try await host(text)
        let textView = try XCTUnwrap(firstTextView(in: view))
        XCTAssertEqual(textView.selectedRange(), NSRange(location: 0, length: 0))

        renderVM.handlePreviewScroll(line: 120)
        let line = { MarkdownFormat.lineIndex(at: textView.selectedRange().location, in: textView.string as NSString) }
        try await waitUntil { line() == 120 }
        EditorHeadingNavigation.move(textView, direction: 1)
        XCTAssertEqual(line(), 150)
        // From then on the caret is the writer's.
        let origin = { textView.enclosingScrollView?.contentView.bounds.origin.y ?? 0 }
        let before = origin()
        renderVM.handlePreviewScroll(line: 10)
        // The view has followed, so the caret has had its chance to.
        try await waitUntil { origin() != before }
        XCTAssertEqual(line(), 150)
    }

    /// A file picked in the folder tree takes over the editor on screen.
    @MainActor
    func test_anotherDocument_startsAtThePreviewsPlaceWithoutTheOldUndo() async throws {
        let text = (0..<200).map { "line \($0)" }.joined(separator: "\n")
        let folder = try makeTemporaryDirectory()
        let (first, other) = (folder.appendingPathComponent("first.md"), folder.appendingPathComponent("other.md"))
        for url in [first, other] { try text.write(to: url, atomically: true, encoding: .utf8) }
        let (view, vm, renderVM, _, window) = try await host("")
        XCTAssertTrue(vm.replace(with: first))
        try await waitUntil { self.firstTextView(in: view)?.string == text }
        let textView = try XCTUnwrap(firstTextView(in: view))
        window.makeFirstResponder(textView)
        // Typed and taken back: both documents have the same text, only the undo steps differ.
        textView.insertText("typed ", replacementRange: NSRange(location: 0, length: 0))
        try await waitUntil { vm.text == "typed " + text }
        textView.undoManager?.undo()
        try await waitUntil { vm.text == text }
        XCTAssertEqual(textView.undoManager?.canRedo, true)
        vm.save()

        XCTAssertTrue(vm.replace(with: other))
        try await waitUntil { textView.undoManager?.canRedo == false }
        XCTAssertEqual(textView.undoManager?.canUndo, false)
        XCTAssertEqual(textView.undoManager?.canRedo, false)
        XCTAssertEqual(textView.selectedRange(), NSRange(location: 0, length: 0))

        renderVM.handlePreviewScroll(line: 120)
        try await waitUntil {
            MarkdownFormat.lineIndex(at: textView.selectedRange().location, in: textView.string as NSString) == 120
        }
    }

    @MainActor
    func test_undo_belongsToTheEditorOnScreen() async throws {
        let (view, vm, _, state, window) = try await host("old")
        let first = try XCTUnwrap(firstTextView(in: view))
        window.makeFirstResponder(first)
        first.insertText("typed ", replacementRange: NSRange(location: 0, length: 0))
        try await waitUntil { vm.text == "typed old" }
        XCTAssertEqual(first.undoManager?.canUndo, true)
        state.isShown = false
        try await waitUntil { self.firstTextView(in: view) == nil }
        state.isShown = true
        try await waitUntil { self.firstTextView(in: view) != nil }

        let second = try XCTUnwrap(firstTextView(in: view))
        XCTAssertFalse(second === first)
        window.makeFirstResponder(second)
        XCTAssertEqual(second.undoManager?.canUndo, false, "undo would change an editor that is gone")
        XCTAssertEqual(window.undoManager?.canUndo ?? false, false)
        second.insertText("more ", replacementRange: NSRange(location: 0, length: 0))
        try await waitUntil { vm.text == "more typed old" }
        second.undoManager?.undo()
        try await waitUntil { vm.text == "typed old" }
    }

    /// Text put in place of Chinese must not go on in the font that draws Chinese.
    @MainActor
    func test_replacedText_isInTheEditorsFont() async throws {
        let (view, _, _, _, _) = try await host("中文 中文 中文\n中文 text")
        let textView = try XCTUnwrap(firstTextView(in: view))
        let storage = try XCTUnwrap(textView.textStorage)
        let font = { (at: Int) in (storage.attribute(.font, at: at, effectiveRange: nil) as? NSFont)?.fontName }
        let expected = NSFont.monospacedSystemFont(ofSize: 14, weight: .regular).fontName
        XCTAssertNotEqual(font(0), expected)

        let search = EditorSearchController()
        search.textView = textView
        search.search("中文", selecting: true)
        search.replaceCurrent(with: "one")
        XCTAssertEqual(textView.string, "one 中文 中文\n中文 text")
        XCTAssertEqual(font(0), expected)
        XCTAssertEqual(search.replaceAll(with: "all"), 3)
        XCTAssertEqual(font(4), expected)
        textView.string = "中文 text"
        textView.setSelectedRange(NSRange(location: 0, length: 0))
        EditorFormatting.apply(textView, MarkdownFormat.toggleHeading(text: textView.string, selectedRange: textView.selectedRange(), level: 1))
        XCTAssertEqual(textView.string, "# 中文 text")
        XCTAssertEqual(font(0), expected)
        XCTAssertEqual(font(6), expected)
    }

    /// The first character of a Chinese text or an emoji is drawn in another font.
    @MainActor
    func test_viewUpdate_setsTheFontOnlyWhenItsSizeChanged() async throws {
        let (view, vm, _, state, _) = try await host(String(repeating: "中文 text\n", count: 50))
        let textView = try XCTUnwrap(firstTextView(in: view))
        let storage = try XCTUnwrap(textView.textStorage)
        var resets = 0
        let token = NotificationCenter.default.addObserver(
            forName: NSTextStorage.didProcessEditingNotification, object: storage, queue: nil
        ) { _ in if storage.editedMask.contains(.editedAttributes) { resets += 1 } }
        defer { NotificationCenter.default.removeObserver(token) }
        for _ in 0..<3 {
            // The update puts this back, which shows that it ran.
            textView.isEditable = false
            vm.objectWillChange.send()
            try await waitUntil { textView.isEditable }
        }
        XCTAssertEqual(resets, 0)
        let size = { (storage.attribute(.font, at: storage.length - 2, effectiveRange: nil) as? NSFont)?.pointSize }
        state.size = 20
        try await waitUntil { size() == 20 }
        XCTAssertGreaterThan(resets, 0, "a font change is not counted")
        // Text from outside is drawn in the editor's font, whatever the old text began with.
        vm.text = "plain"
        try await waitUntil { textView.string == "plain" }
        XCTAssertEqual((storage.attribute(.font, at: 1, effectiveRange: nil) as? NSFont)?.fontName,
                       NSFont.monospacedSystemFont(ofSize: 20, weight: .regular).fontName)
    }

    // MARK: - scroll sync over a source line that wraps

    /// About 40 rows on the first source line, then short lines.
    private static let wrappedText = String(repeating: "word ", count: 440)
        + "\n\n" + (0..<60).map { "line \($0)" }.joined(separator: "\n")

    @MainActor
    private struct SyncedEditor {
        let coordinator: MarkdownEditorView.Coordinator
        let renderVM = RenderViewModel()
        let bridge = RecordingRendererBridge()
        let search = EditorSearchController()
        let scrollView: NSScrollView
        let firstLineHeight: CGFloat

        init(_ text: String, documentVM vm: DocumentViewModel, in window: (NSView) -> NSWindow) throws {
            let (scrollView, textView) = MarkdownEditorView.makeTextView()
            self.scrollView = scrollView
            _ = window(scrollView)
            textView.frame = NSRect(x: 0, y: 0, width: 500, height: 300)
            textView.string = text
            vm.newDocument()
            vm.text = text
            search.textView = textView
            coordinator = MarkdownEditorView.Coordinator(documentVM: vm, editorSearch: search)
            coordinator.observe(scrollView: scrollView, textView: textView)
            renderVM.bridge = bridge
            coordinator.activate(renderVM: renderVM)
            let layoutManager = try XCTUnwrap(textView.layoutManager)
            let container = try XCTUnwrap(textView.textContainer)
            layoutManager.ensureLayout(for: container)
            textView.sizeToFit()
            let line = (text as NSString).lineRange(for: NSRange(location: 0, length: 0))
            firstLineHeight = layoutManager.boundingRect(forGlyphRange: line, in: container).height
        }

        func scroll(to y: CGFloat) {
            scrollView.contentView.scroll(to: NSPoint(x: 0, y: y))
            scrollView.reflectScrolledClipView(scrollView.contentView)
        }
    }

    @MainActor
    func test_scrollingDownAWrappedLine_movesThePreviewOnlyForward() async throws {
        let editor = try SyncedEditor(Self.wrappedText, documentVM: makeDocument(), in: window)
        XCTAssertGreaterThan(editor.firstLineHeight, 300)
        await drain()
        editor.bridge.clear()
        let synced = {
            editor.bridge.commands.compactMap { command -> Double? in
                guard case .syncFromEditor(let line, let fraction) = command else { return nil }
                return Double(line) + fraction
            }
        }
        for step in 1..<25 {
            editor.scroll(to: CGFloat(step) * 7)
            try await waitUntil { abs((synced().last ?? -1) - Double(step) * 7 / editor.firstLineHeight) < 0.01 }
        }
        let positions = synced()
        XCTAssertGreaterThan(positions.count, 10)
        XCTAssertEqual(positions, positions.sorted())
        XCTAssertEqual(try XCTUnwrap(positions.last), 24 * 7 / editor.firstLineHeight, accuracy: 0.05)
        editor.coordinator.teardown()
    }

    @MainActor
    func test_previewPositionInsideAWrappedLine_movesTheEditorThroughIt() async throws {
        let editor = try SyncedEditor(Self.wrappedText, documentVM: makeDocument(), in: window)
        for fraction in [0.0, 0.5, 0.9] {
            editor.renderVM.handlePreviewScroll(line: fraction)
            try await waitUntil {
                abs(editor.scrollView.contentView.bounds.origin.y - editor.firstLineHeight * fraction) <= 20
            }
        }
        editor.coordinator.teardown()
    }

    /// Nothing follows it, so its end is the end of the text.
    @MainActor
    func test_previewPositionInsideAWrappedLastLine_movesTheEditorThroughIt() async throws {
        let paragraph = String(repeating: "word ", count: 880)
        let editor = try SyncedEditor(paragraph, documentVM: makeDocument(), in: window)
        editor.renderVM.handlePreviewScroll(line: 0.5)
        try await waitUntil { abs(editor.scrollView.contentView.bounds.origin.y - editor.firstLineHeight / 2) <= 20 }
        editor.coordinator.teardown()
    }

    /// Markdown is source text: a curly quote or a dash in place of what was
    /// typed breaks HTML attributes, front matter and code.
    @MainActor
    func test_typedQuotesAndDashes_areNotReplaced() {
        // Both are on by default in System Settings.
        let (_, textView) = MarkdownEditorView.makeTextView()

        XCTAssertFalse(textView.isAutomaticQuoteSubstitutionEnabled)
        XCTAssertFalse(textView.isAutomaticDashSubstitutionEnabled)
    }

    /// What the system settings replace, correct or tidy up is not what was typed.
    @MainActor
    func test_sourceText_staysAsTypedAndDeleted() {
        let (_, textView) = MarkdownEditorView.makeTextView()
        XCTAssertFalse(textView.isAutomaticTextReplacementEnabled)
        XCTAssertFalse(textView.isAutomaticSpellingCorrectionEnabled)
        XCTAssertFalse(textView.smartInsertDeleteEnabled)
        // A word chosen with a double click: only the word goes.
        textView.string = "a b  c d"
        textView.setSelectedRange(NSRange(location: 2, length: 1))
        textView.selectionGranularity = .selectByWord
        textView.delete(nil)
        XCTAssertEqual(textView.string, "a   c d")
    }

    /// Key codes and characters as in Apple's layouts: with Command, and without any modifier.
    @MainActor
    func test_formattingKeys_onOtherLayouts() throws {
        let (scrollView, textView) = MarkdownEditorView.makeTextView()
        let window = window(with: scrollView)
        window.makeFirstResponder(textView)
        func press(_ code: UInt16, _ characters: String, _ plain: String, shift: Bool = false) throws -> String {
            textView.string = "word"
            textView.setSelectedRange(NSRange(location: 0, length: 4))
            let event = try XCTUnwrap(NSEvent.keyEvent(
                with: .keyDown, location: .zero, modifierFlags: shift ? [.command, .shift] : .command, timestamp: 0,
                windowNumber: window.windowNumber, context: nil,
                characters: characters, charactersIgnoringModifiers: plain, isARepeat: false, keyCode: code))
            _ = window.performKeyEquivalent(with: event)
            return textView.string
        }
        for (layout, bold, italic) in [("US", "b", "i"), ("Russian", "и", "ш"), ("Greek", "β", "ι"), ("Hebrew", "נ", "ן")] {
            XCTAssertEqual(try press(11, "b", bold), "**word**", layout)
            XCTAssertEqual(try press(34, "i", italic), "*word*", layout)
        }
        for (level, (code, french)) in zip(1..., [(18, "&"), (19, "é"), (20, "\""), (21, "'"), (23, "("), (22, "§")] as [(UInt16, String)]) {
            let heading = String(repeating: "#", count: level) + " word"
            XCTAssertEqual(try press(code, french, french), heading, "French")
            XCTAssertEqual(try press(code, "\(level)", "\(level)"), heading, "US")
        }
        XCTAssertEqual(try press(45, "b", "b"), "**word**", "Dvorak")
        XCTAssertEqual(try press(83, "1", "1"), "# word", "the keypad")

        XCTAssertEqual(try press(45, "n", "b"), "word", "New, on Dvorak with QWERTY shortcuts")
        XCTAssertEqual(try press(22, "-", "-"), "word", "Decrease Font Size, on a French layout with - on the key of 6")
        XCTAssertEqual(try press(18, "+", "+"), "word", "Increase Font Size, on the Czech layout")
        XCTAssertEqual(try press(25, "ç", "ç"), "word", "the key of 9")
        XCTAssertEqual(try press(18, "1", "1", shift: true), "word", "Shift on the French layout")
        XCTAssertEqual(try press(18, "!", "!", shift: true), "word")
        XCTAssertEqual(try press(11, "b", "B", shift: true), "word")
    }

    /// A window offers a key equivalent to every view, whoever has the focus.
    @MainActor
    func test_formattingKeys_onlyWorkWhileTheEditorHasTheFocus() async throws {
        let (scrollView, textView) = MarkdownEditorView.makeTextView()
        let field = NSTextField(frame: NSRect(x: 0, y: 270, width: 200, height: 24))
        scrollView.frame = NSRect(x: 0, y: 0, width: 500, height: 260)
        let content = NSView()
        content.addSubview(scrollView)
        content.addSubview(field)
        let window = window(with: content)
        textView.string = "word"
        textView.setSelectedRange(NSRange(location: 0, length: 4))
        func press(_ key: String, code: UInt16) throws {
            let event = try XCTUnwrap(NSEvent.keyEvent(
                with: .keyDown, location: .zero, modifierFlags: .command, timestamp: 0,
                windowNumber: window.windowNumber, context: nil,
                characters: key, charactersIgnoringModifiers: key, isARepeat: false, keyCode: code))
            _ = window.performKeyEquivalent(with: event)
        }

        window.makeFirstResponder(field)
        try press("b", code: 11)
        try press("i", code: 34)
        try press("1", code: 18)
        XCTAssertEqual(textView.string, "word")

        window.makeFirstResponder(textView)
        try press("b", code: 11)
        XCTAssertEqual(textView.string, "**word**")
    }

    /// Undo ranges recorded against the old text must not be applied to text
    /// that replaced it from outside (a reload).
    @MainActor
    func test_undoAfterExternalReplacement_leavesTheNewText() async throws {
        let vm = try makeDocument()
        vm.newDocument()
        let host = NSHostingView(rootView: MarkdownEditorView(
            documentVM: vm, previewFontSize: 14, editorSearch: EditorSearchController()))
        let window = window(with: host)
        try await waitUntil { self.firstTextView(in: host) != nil }
        let textView = try XCTUnwrap(firstTextView(in: host))
        window.makeFirstResponder(textView)
        textView.insertText("abcdefghijklmnopqrstuvwxyz0123456789", replacementRange: NSRange(location: 0, length: 0))
        try await waitUntil { vm.text.hasPrefix("abc") }
        XCTAssertEqual(textView.undoManager?.canUndo, true)

        vm.text = "EXT"
        try await waitUntil { textView.string == "EXT" }
        // Checked before undo(): a stale range raises NSRangeException and kills the run.
        XCTAssertEqual(textView.undoManager?.canUndo, false)
    }

    /// The caret and the selection stay with their text when the file changes around them.
    @MainActor
    func test_outsideChange_keepsTheSelectionInItsText() async throws {
        let vm = try makeDocument()
        vm.newDocument()
        vm.text = "start"
        let (_, textView) = try await mountedEditor(vm)
        // "[" and "]" mark the selection; "|" is a caret.
        func parse(_ marked: String) -> (String, NSRange) {
            let parts = marked.components(separatedBy: CharacterSet(charactersIn: "[]|"))
            let lengths = parts.map { ($0 as NSString).length }
            return (parts.joined(), NSRange(location: lengths[0], length: parts.count == 3 ? lengths[1] : 0))
        }
        for (name, before, after) in [
            ("lines added above", "one\n\ntwo\n\n|three", "new\nlines\none\n\ntwo\n\n|three"),
            ("lines removed above", "one\n\ntwo\n\n|three", "two\n\n|three"),
            ("a change below", "one |two\nthree", "one |two\nfour\nfive"),
            ("a selection below the change", "one\n[two] three", "one and more\n[two] three"),
            ("a selection around the change", "a [b c d] e", "a [b x y z d] e"),
            ("emoji added above", "one\n|two", "😀😀\none\n|two"),
            ("the end of the text", "one|", "zero one|"),
            ("the whole text", "[one]", "[two three]"),
            ("the same text", "one |two", "one |two"),
            ("a line added right above the caret's", "- one\n|- two", "- one\n- new\n|- two"),
            ("a line added right above the selected one", "- one\n[- two]\n", "- one\n- new\n[- two]\n"),
            ("text added right after the selection", "[one]", "[one] more"),
            ("lines added at the end, where the caret is", "one\n|", "one\n|two\n"),
            ("lines added above the top", "|one", "|new\none"),
            ("a change in the caret's line", "one two| three", "1 two| three"),
            ("the selected line added again below itself", "[- one]", "- one\n|- one"),
        ] {
            let (old, range) = parse(before)
            let (new, expected) = parse(after)
            vm.text = old
            try await waitUntil { textView.string == old }
            textView.setSelectedRange(range)
            vm.text = new
            try await waitUntil { textView.string == new }
            XCTAssertEqual(textView.selectedRange(), expected, name)
        }
        // Emoji that share half a surrogate pair, and a letter that gets an accent.
        for (old, caret, new) in [("a😀b", 3, "a😁b"), ("a😀b", 1, "a😁b"), ("ae b", 2, "ae\u{301} b"), ("ab", 1, "a\u{301}b"), ("x😀", 1, "😁")] {
            vm.text = old
            try await waitUntil { textView.string == old }
            textView.setSelectedRange(NSRange(location: caret, length: 0))
            vm.text = new
            try await waitUntil { Array(textView.string.utf16) == Array(new.utf16) }
            let text = new as NSString
            let found = textView.selectedRange()
            XCTAssertEqual(found.length, 0)
            XCTAssertTrue(found.location == text.length
                || text.rangeOfComposedCharacterSequence(at: found.location).location == found.location,
                "\(old) → \(new): \(found)")
        }
    }

    @MainActor
    private func mountedCoordinator(_ text: String) throws -> (MarkdownEditorView.Coordinator, RenderViewModel, RecordingRendererBridge, NSScrollView) {
        let (scrollView, textView) = MarkdownEditorView.makeTextView()
        _ = window(with: scrollView)
        textView.frame = NSRect(x: 0, y: 0, width: 500, height: 300)
        textView.font = .monospacedSystemFont(ofSize: 14, weight: .regular)
        textView.string = text
        let vm = try makeDocument()
        vm.newDocument()
        vm.text = text
        let search = EditorSearchController()
        search.textView = textView
        let coordinator = MarkdownEditorView.Coordinator(documentVM: vm, editorSearch: search)
        coordinator.observe(scrollView: scrollView, textView: textView)
        let renderVM = RenderViewModel()
        let bridge = RecordingRendererBridge()
        renderVM.bridge = bridge
        coordinator.activate(renderVM: renderVM)
        textView.layoutManager?.ensureLayout(for: textView.textContainer!)
        textView.sizeToFit()
        addTeardownBlock { @MainActor in
            coordinator.teardown()
            _ = search
        }
        return (coordinator, renderVM, bridge, scrollView)
    }

    /// Following the preview must not report the same position back to it.
    @MainActor
    func test_scrollFromPreview_isNotEchoedBack() async throws {
        let (coordinator, renderVM, bridge, scrollView) = try mountedCoordinator(
            (0..<200).map { "line \($0)" }.joined(separator: "\n"))
        await drain()
        bridge.clear()
        let syncedLines = {
            bridge.commands.compactMap { if case .syncFromEditor(let line, _) = $0 { line } else { nil } }
        }
        renderVM.handlePreviewScroll(line: 100.5)
        try await waitUntil { scrollView.contentView.bounds.origin.y > 0 }
        await drain()
        XCTAssertEqual(syncedLines(), [])
        // The writer's own scroll is reported, so the silence above was no broken channel.
        scrollView.contentView.scroll(to: .zero)
        scrollView.reflectScrolledClipView(scrollView.contentView)
        try await waitUntil { syncedLines() == [0] }
        withExtendedLifetime(coordinator) {}
    }

    /// AppKit rounds the position to whole pixels when it first draws the
    /// editor, in a later pass than the scroll. That is no scroll of the writer.
    @MainActor
    func test_lateRoundingOfAPreviewScroll_isNotEchoedBack() async throws {
        let (coordinator, renderVM, bridge, scrollView) = try mountedCoordinator(
            (0..<200).map { "line \($0)" }.joined(separator: "\n"))
        let clip = scrollView.contentView
        let syncedLines = {
            bridge.commands.compactMap { if case .syncFromEditor(let line, _) = $0 { line } else { nil } }
        }
        bridge.clear()
        renderVM.handlePreviewScroll(line: 100.3)
        let asked = clip.bounds.origin.y
        await drain()
        scrollView.window?.displayIfNeeded()
        // Where the display has already done this, it changes nothing.
        clip.setBoundsOrigin(NSPoint(x: 0, y: asked.rounded()))
        let followed = clip.bounds.origin.y
        await drain()
        XCTAssertEqual(syncedLines(), [])
        // The writer's scroll is reported, also one that ends where the preview had put the editor.
        clip.scroll(to: NSPoint(x: 0, y: followed + 40))
        try await waitUntil { syncedLines().count == 1 }
        clip.scroll(to: NSPoint(x: 0, y: followed))
        try await waitUntil { syncedLines().count == 2 }
        XCTAssertEqual(syncedLines().last, 100)
        withExtendedLifetime(coordinator) {}
    }

    /// The preview's end can be past the editor's. AppKit then moves the editor back when its size changes.
    @MainActor
    func test_resizeAfterFollowingThePreviewToTheEnd_isNotEchoedBack() async throws {
        let (coordinator, renderVM, bridge, scrollView) = try mountedCoordinator(
            (0..<200).map { "line \($0)" }.joined(separator: "\n"))
        let window = try XCTUnwrap(scrollView.window)
        renderVM.handlePreviewScroll(line: 199)
        await drain()
        bridge.clear()
        let followed = scrollView.contentView.bounds.minY
        for change: CGFloat in [1, 80, -40] {
            var size = window.frame.size
            size.height += change
            window.setContentSize(size)
            window.displayIfNeeded()
            await drain()
        }
        XCTAssertNotEqual(scrollView.contentView.bounds.minY, followed, accuracy: 1, "the resize moved nothing")
        XCTAssertEqual(bridge.commands.filter { if case .syncFromEditor = $0 { true } else { false } }.count, 0)
        withExtendedLifetime(coordinator) {}
    }

    /// A slow scroll can move by less than a point at a time.
    @MainActor
    func test_smallStepsOfTheWriter_areReported() async throws {
        let (coordinator, renderVM, bridge, scrollView) = try mountedCoordinator(
            (0..<200).map { "line \($0)" }.joined(separator: "\n"))
        let clip = scrollView.contentView
        renderVM.handlePreviewScroll(line: 100)
        await drain()
        bridge.clear()
        let start = clip.bounds.minY
        for step in 1...40 {
            clip.scroll(to: NSPoint(x: 0, y: start + CGFloat(step) / 2))
            await drain()
        }
        try await waitUntil { bridge.commands.contains { if case .syncFromEditor = $0 { true } else { false } } }
        withExtendedLifetime(coordinator) {}
    }

    /// The jump to the top of a new document is not the writer's.
    @MainActor
    func test_newDocument_doesNotSendItsTopToThePreview() async throws {
        let (coordinator, renderVM, bridge, scrollView) = try mountedCoordinator(
            (0..<200).map { "line \($0)" }.joined(separator: "\n"))
        renderVM.handlePreviewScroll(line: 100)
        await drain()
        bridge.clear()
        let textView = try XCTUnwrap(scrollView.documentView as? NSTextView)
        coordinator.startDocument(-1, in: textView)
        await drain()
        XCTAssertEqual(scrollView.contentView.bounds.minY, 0)
        XCTAssertEqual(bridge.commands.filter { if case .syncFromEditor = $0 { true } else { false } }.count, 0)
    }

    /// A preview that was loaded again has lost its place, also when the editor had followed it there.
    @MainActor
    func test_reloadedPreview_getsThePlaceItHadSent() async throws {
        let (coordinator, renderVM, bridge, scrollView) = try mountedCoordinator(
            (0..<200).map { "line \($0)" }.joined(separator: "\n"))
        renderVM.handlePreviewScroll(line: 100.5)
        try await waitUntil { scrollView.contentView.bounds.origin.y > 0 }
        await drain()
        bridge.clear()
        renderVM.onPreviewReloaded?()
        try await waitUntil {
            bridge.commands.contains { if case .syncFromEditor(100, _) = $0 { true } else { false } }
        }
        withExtendedLifetime(coordinator) {}
    }

    @MainActor
    func test_taskClickedInThePreview_changesItsLineOnlyWhileItReadsTheSame() async throws {
        let (coordinator, renderVM, _, scrollView) = try mountedCoordinator("# A\r\n- [ ] one\r\n- [x] two")
        let textView = try XCTUnwrap(scrollView.documentView as? NSTextView)
        textView.setSelectedRange(NSRange(location: 2, length: 0))
        renderVM.toggleTask(TaskToggle(line: 1, text: "- [ ] one", checked: true))
        renderVM.toggleTask(TaskToggle(line: 2, text: "- [x] two", checked: false))
        XCTAssertEqual(textView.string, "# A\r\n- [x] one\r\n- [ ] two")
        XCTAssertEqual(textView.selectedRange(), NSRange(location: 2, length: 0))
        // The line changed since it was drawn, already has that state, or is gone.
        renderVM.toggleTask(TaskToggle(line: 1, text: "- [ ] one", checked: false))
        renderVM.toggleTask(TaskToggle(line: 1, text: "- [x] one", checked: true))
        renderVM.toggleTask(TaskToggle(line: 9, text: "- [x] one", checked: false))
        textView.isEditable = false
        renderVM.toggleTask(TaskToggle(line: 1, text: "- [x] one", checked: false))
        XCTAssertEqual(textView.string, "# A\r\n- [x] one\r\n- [ ] two")
        await drain()
        withExtendedLifetime(coordinator) {}
    }

    /// The renderer treats a lone CR as a line break, so the editor must too.
    func test_lineStarts_countLoneCR() {
        XCTAssertEqual(MarkdownEditorView.Coordinator.lineStarts(of: "a\rb\r\nc\nd\r"), [0, 2, 5, 7, 9])
    }

    /// An edit can join or split a CRLF pair; the incremental table must agree with a rebuild.
    func test_updatedLineStarts_matchesRebuildAroundCR() {
        typealias C = MarkdownEditorView.Coordinator
        for (before, after, editStart) in [("a\rb", "a\r\nb", 2), ("a\r\nb", "a\rb", 2),
                                           ("a\nb", "a\r\nb", 1), ("a\r\nb", "a\nb", 1)] {
            XCTAssertEqual(C.updatedLineStarts(previous: C.lineStarts(of: before), editStart: editStart, text: after),
                           C.lineStarts(of: after), "\(before.debugDescription) → \(after.debugDescription)")
        }
    }

    @MainActor
    func test_normalizationOnlyExternalChange_reachesTheEditor() async throws {
        let vm = try makeDocument()
        vm.newDocument()
        vm.text = "caf\u{00E9}"
        let host = NSHostingView(rootView: MarkdownEditorView(
            documentVM: vm, previewFontSize: 14, editorSearch: EditorSearchController()))
        _ = window(with: host)
        try await waitUntil { self.firstTextView(in: host) != nil }
        let textView = try XCTUnwrap(firstTextView(in: host))
        vm.text = "cafe\u{0301}"
        try await waitUntil { Array(textView.string.utf8) == Array("cafe\u{0301}".utf8) }
    }

    @MainActor
    private func mountedEditor(_ vm: DocumentViewModel) async throws -> (NSView, NSTextView) {
        let host = NSHostingView(rootView: MarkdownEditorView(
            documentVM: vm, previewFontSize: 14, editorSearch: EditorSearchController()))
        let window = window(with: host)
        try await waitUntil { self.firstTextView(in: host)?.string == vm.text }
        let textView = try XCTUnwrap(firstTextView(in: host))
        window.makeFirstResponder(textView)
        return (host, textView)
    }

    /// A SwiftUI update can run before the deferred text change reaches the
    /// view model. It must not put the old text back.
    @MainActor
    func test_viewUpdateBeforeTextChangeLands_keepsTheKeystroke() async throws {
        let vm = try makeDocument()
        vm.newDocument()
        vm.text = "a"
        let (host, textView) = try await mountedEditor(vm)
        textView.insertText("b", replacementRange: NSRange(location: 1, length: 0))
        // Any other published change re-runs updateNSView, which puts this back.
        textView.isEditable = false
        vm.objectWillChange.send()
        host.layoutSubtreeIfNeeded()
        CATransaction.flush()
        try await waitUntil { textView.isEditable && vm.text == "ab" }
        XCTAssertEqual(textView.string, "ab")
        XCTAssertEqual(vm.text, "ab")
    }

    /// An outside change can land before the deferred keystroke does. The
    /// keystroke must not overwrite it.
    @MainActor
    func test_outsideChangeBeforeTextChangeLands_isNotOverwritten() throws {
        let vm = try makeDocument()
        vm.newDocument()
        vm.text = "a"
        let coordinator = MarkdownEditorView.Coordinator(documentVM: vm, editorSearch: EditorSearchController())
        let (_, textView) = MarkdownEditorView.makeTextView()
        textView.string = "ab"
        vm.text = "outside"
        coordinator.textChanged(in: textView)
        XCTAssertEqual(vm.text, "outside")
    }

    /// Reload from the banner while an input method is composing: the commit
    /// must not bring the discarded text back.
    @MainActor
    func test_reloadDuringComposition_commitDoesNotRestoreDiscardedText() async throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("ime-\(UUID().uuidString).md")
        try "old".write(to: url, atomically: true, encoding: .utf8)
        addTeardownBlock { try? FileManager.default.removeItem(at: url) }
        let vm = try makeDocument()
        vm.open(url: url)
        try await waitUntil { vm.text == "old" }
        let (_, textView) = try await mountedEditor(vm)
        textView.setMarkedText("\u{306B}", selectedRange: NSRange(location: 1, length: 0),
                               replacementRange: NSRange(location: 3, length: 0))
        await drain()
        XCTAssertTrue(textView.hasMarkedText())
        try "from disk".write(to: url, atomically: true, encoding: .utf8)
        vm.reload(force: true)
        try await waitUntil { textView.string == "from disk" }
        textView.unmarkText()
        textView.insertText("", replacementRange: textView.selectedRange())
        // A later keystroke lands after anything the commit sent.
        textView.insertText("!", replacementRange: NSRange(location: 9, length: 0))
        try await waitUntil { vm.text.hasSuffix("!") }
        XCTAssertEqual(textView.string, "from disk!")
        XCTAssertEqual(vm.text, "from disk!")
    }
}
