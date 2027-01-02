import AppKit
import XCTest
@testable import Quikan


final class EditorSearchRangesTests: XCTestCase {
    private func found(_ query: String, in text: String) -> [String] {
        EditorSearchController.ranges(of: query, in: text).map { (text as NSString).substring(with: $0) }
    }

    func test_ranges_ignoresCase() {
        XCTAssertEqual(found("swift", in: "Swift and SWIFT and swift"), ["Swift", "SWIFT", "swift"])
    }

    /// Like the preview, whitespace in the query matches a run of whitespace or a single newline
    func test_ranges_spaceMatchesRunOfSpacesAndSingleLineBreak() {
        XCTAssertEqual(
            found("foo bar", in: "foo   bar / foo\nbar / foo \n  bar"),
            ["foo   bar", "foo\nbar", "foo \n  bar"]
        )
    }

    /// Never spans a blank line (a paragraph break), matching the preview
    func test_ranges_doesNotCrossBlankLine() {
        XCTAssertEqual(found("foo bar", in: "foo\n\nbar"), [])
    }

    func test_ranges_spaceRequiresWhitespace() {
        XCTAssertEqual(found("foo bar", in: "foobar"), [])
    }

    func test_ranges_regexCharactersAreLiteral() {
        XCTAssertEqual(found("a.b (c)", in: "a.b (c) axb c"), ["a.b (c)"])
    }

    private struct SearchCase: Decodable {
        let name: String
        let text: String
        let query: String
        let ranges: [[Int]]
    }

    private struct SearchCases: Decodable {
        let shared: [SearchCase]
    }

    /// The preview's findMatches runs the same file in shared/renderer-e2e.js,
    /// so the editor and the preview count the same matches. Read from the
    /// source tree: a file under macos/quikanTests/ would change the generated project.
    func test_ranges_agreeWithTheSharedCases() throws {
        let url = repoFile("shared/fixtures/search-matches.json")
        let cases = try JSONDecoder().decode(SearchCases.self, from: Data(contentsOf: url))
        XCTAssertFalse(cases.shared.isEmpty)
        for vector in cases.shared {
            let ranges = EditorSearchController.ranges(of: vector.query, in: vector.text)
                .map { [$0.location, $0.location + $0.length] }
            XCTAssertEqual(ranges, vector.ranges, vector.name)
        }
    }

    func test_ranges_emptyOrBlankQuery_findsNothing() {
        XCTAssertEqual(found("", in: "text"), [])
        XCTAssertEqual(found("  ", in: "a  b"), [])
    }

    func test_ranges_japaneseAndEmoji_useUTF16Ranges() {
        let text = "😀 検索 と 検索"
        let ranges = EditorSearchController.ranges(of: "検索", in: text)
        XCTAssertEqual(ranges.map(\.location), [3, 8])
    }

    func test_indexAtOrAfter_wrapsToFirst() {
        let matches = [NSRange(location: 2, length: 1), NSRange(location: 10, length: 1)]
        XCTAssertEqual(EditorSearchController.index(atOrAfter: 0, in: matches), 0)
        XCTAssertEqual(EditorSearchController.index(atOrAfter: 3, in: matches), 1)
        XCTAssertEqual(EditorSearchController.index(atOrAfter: 11, in: matches), 0)
    }
}


@MainActor
final class EditorSearchControllerTests: XCTestCase {
    private var window: NSWindow!
    private var textView: NSTextView!
    private var sut: EditorSearchController!

    override func setUp() async throws {
        // Build it the way the app's editor does (TextKit 1)
        let (scrollView, editorTextView) = MarkdownEditorView.makeTextView()
        textView = editorTextView
        // Undos pile onto the window's UndoManager
        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 400, height: 300),
            styleMask: [.titled],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = scrollView
        sut = EditorSearchController()
        sut.textView = textView
    }

    override func tearDown() async throws {
        window.close()
        window = nil
        textView = nil
        sut = nil
    }

    /// The preview never showed ß as a match, so it must not be replaced either.
    func test_replaceAll_leavesLettersThatOnlyFoldToTheQuery() {
        textView.string = "Die Straße ist nass"
        sut.search("ss", selecting: true)
        XCTAssertEqual(sut.replaceAll(with: "SS"), 1)
        XCTAssertEqual(textView.string, "Die Straße ist naSS")
    }

    func test_search_selecting_picksFirstMatchAtOrAfterCaret() {
        textView.string = "one cat, two cat, three cat"
        textView.setSelectedRange(NSRange(location: 6, length: 0))

        sut.search("cat", selecting: true)

        XCTAssertEqual(sut.status, SearchStatus(current: 2, total: 3))
        XCTAssertEqual(textView.selectedRange(), NSRange(location: 13, length: 3))
    }

    /// Non-target: highlights and counts, but leaves the selection alone
    func test_search_notSelecting_leavesSelectionAndReportsTotal() {
        textView.string = "cat cat"
        textView.setSelectedRange(NSRange(location: 1, length: 0))

        sut.search("cat", selecting: false)

        XCTAssertEqual(sut.status, SearchStatus(current: 0, total: 2))
        XCTAssertEqual(sut.matches.count, 2)
        XCTAssertEqual(textView.selectedRange(), NSRange(location: 1, length: 0))
        XCTAssertEqual(sut.replaceAll(with: "dog"), 0)
        XCTAssertEqual(textView.string, "cat cat")
        sut.search("cat", selecting: true)
        XCTAssertEqual(sut.status, SearchStatus(current: 2, total: 2))
        XCTAssertEqual(textView.selectedRange(), NSRange(location: 4, length: 3))
    }

    func test_search_noMatch_reportsZero() {
        textView.string = "dog"

        sut.search("cat", selecting: true)

        XCTAssertEqual(sut.status, SearchStatus(current: 0, total: 0))
    }

    /// A burst of edits is one pass, on the final text: a pass per keystroke
    /// scans the whole document and re-highlights every match each time.
    func test_refreshSoon_coalescesABurstOfEdits() async {
        textView.string = "x x x"
        sut.search("x", selecting: true)

        textView.string = "x x x x"
        sut.refreshSoon()
        textView.string = "x x x x x"
        sut.refreshSoon()
        XCTAssertEqual(sut.matches.count, 3)

        await waitForDebounce()
        XCTAssertEqual(sut.matches.count, 5)
    }

    /// clear() drops a pending pass, so a closed search bar cannot repaint later.
    func test_clear_cancelsAPendingRefresh() async {
        textView.string = "x x"
        sut.search("x", selecting: true)
        textView.string = "x x x"
        sut.refreshSoon()

        sut.clear()
        XCTAssertEqual(sut.matches.count, 0)
        XCTAssertNil(sut.status)

        // Only a pass left over from before would count the text again.
        sut.search("x", selecting: true)
        textView.string = "x x x x"
        await waitForDebounce()
        XCTAssertEqual(sut.matches.count, 3)
    }

    /// Acting on matches runs the pending pass first: after an edit they are
    /// ranges from the text before it.
    func test_findNext_flushesAPendingRefresh() {
        textView.string = "x x"
        sut.search("x", selecting: true)
        textView.string = "xx x"
        sut.refreshSoon()

        sut.findNext()

        XCTAssertEqual(sut.matches.count, 3)
    }

    /// Lets everything that waits for a pause run.
    private func waitForDebounce() async {
        try? await Task.sleep(for: Debounce.typing * 3)
    }

    func test_findNextAndPrevious_wrapAround() {
        textView.string = "a x a x a"
        textView.setSelectedRange(NSRange(location: 0, length: 0))
        sut.search("a", selecting: true)

        sut.findNext()
        XCTAssertEqual(sut.status?.current, 2)
        sut.findNext()
        XCTAssertEqual(sut.status?.current, 3)
        sut.findNext()
        XCTAssertEqual(sut.status?.current, 1)
        sut.findPrevious()
        XCTAssertEqual(sut.status?.current, 3)
        XCTAssertEqual(textView.selectedRange(), NSRange(location: 8, length: 1))
    }

    func test_refresh_afterEdit_recountsAndKeepsIndex() {
        textView.string = "cat cat cat"
        textView.setSelectedRange(NSRange(location: 4, length: 0))
        sut.search("cat", selecting: true)

        textView.string = "cat cat cat cat"
        sut.refresh()

        XCTAssertEqual(sut.status, SearchStatus(current: 2, total: 4))
    }

    private func background(at location: Int) -> NSColor? {
        textView.layoutManager?.temporaryAttribute(.backgroundColor, atCharacterIndex: location, effectiveRange: nil)
            as? NSColor
    }

    func test_highlights_everyMatchAndCurrentDiffers_clearedOnClear() {
        textView.string = "cat dog cat"
        textView.setSelectedRange(NSRange(location: 0, length: 0))

        sut.search("cat", selecting: true)

        let current = background(at: 0)
        let other = background(at: 8)
        XCTAssertNotNil(current)
        XCTAssertNotNil(other)
        XCTAssertNotEqual(current, other)
        XCTAssertNil(background(at: 4))
        sut.clear()
        XCTAssertNil(background(at: 0))
        XCTAssertNil(background(at: 8))
    }

    func test_highlights_notSelecting_stillMarksMatches() {
        textView.string = "cat cat"

        sut.search("cat", selecting: false)

        XCTAssertNotNil(background(at: 0))
        XCTAssertNotNil(background(at: 4))
    }

    func test_clear_dropsMatchesAndStatus() {
        textView.string = "cat"
        sut.search("cat", selecting: true)

        sut.clear()

        XCTAssertNil(sut.status)
        XCTAssertTrue(sut.matches.isEmpty)
    }

    func test_replaceCurrent_replacesSelectedMatchAndMovesToNext() {
        textView.string = "cat cat cat"
        textView.setSelectedRange(NSRange(location: 4, length: 0))
        sut.search("cat", selecting: true)

        sut.replaceCurrent(with: "dog")

        XCTAssertEqual(textView.string, "cat dog cat")
        XCTAssertEqual(sut.status, SearchStatus(current: 2, total: 2))
        XCTAssertEqual(textView.selectedRange(), NSRange(location: 8, length: 3))
    }

    func test_replaceUsesCurrentUTF16OffsetsAfterNormalizationChanges() {
        let before = "ééé cat cat"
        let decomposed = before.decomposedStringWithCanonicalMapping
        textView.string = before
        textView.setSelectedRange(NSRange(location: 0, length: 0))
        sut.search("cat", selecting: true)
        textView.string = decomposed
        sut.refreshSoon()

        sut.replaceCurrent(with: "dog")

        XCTAssertEqual(Array(textView.string.utf16), Array("e\u{0301}e\u{0301}e\u{0301} dog cat".utf16))
    }

    func test_replaceAllChecksTheTextEvenBeforeTheEditorNotifiesSearch() {
        textView.string = "ééé cat cat"
        sut.search("cat", selecting: true)
        textView.string = textView.string.decomposedStringWithCanonicalMapping

        XCTAssertEqual(sut.replaceAll(with: "dog"), 2)
        XCTAssertEqual(Array(textView.string.utf16), Array("e\u{0301}e\u{0301}e\u{0301} dog dog".utf16))
    }

    func test_replaceCurrent_canBeUndone() throws {
        textView.string = "cat cat"
        textView.setSelectedRange(NSRange(location: 0, length: 0))
        sut.search("cat", selecting: true)
        let undoManager = try XCTUnwrap(textView.undoManager)

        sut.replaceCurrent(with: "dog")
        undoManager.undo()

        XCTAssertEqual(textView.string, "cat cat")
    }

    func test_replaceAll_replacesEveryMatchAndUndoesInOneStep() throws {
        textView.string = "Cat cat\ncAt"
        sut.search("cat", selecting: true)
        let undoManager = try XCTUnwrap(textView.undoManager)

        let count = sut.replaceAll(with: "dog")

        XCTAssertEqual(count, 3)
        XCTAssertEqual(textView.string, "dog dog\ndog")
        XCTAssertEqual(sut.status, SearchStatus(current: 0, total: 0))
        undoManager.undo()
        XCTAssertEqual(textView.string, "Cat cat\ncAt")
    }

    /// Tells the editor's delegate (the DocumentViewModel sync) that replace changed the body
    func test_replaceAll_notifiesTextDidChange() {
        textView.string = "cat"
        sut.search("cat", selecting: true)
        let expectation = expectation(forNotification: NSText.didChangeNotification, object: textView)

        sut.replaceAll(with: "dog")

        wait(for: [expectation], timeout: 1)
    }

    func test_replaceAll_replacementContainingQuery_replacesOnce() {
        textView.string = "a a"
        sut.search("a", selecting: true)

        sut.replaceAll(with: "aa")

        XCTAssertEqual(textView.string, "aa aa")
    }
}


final class SidebarVisibilityTests: XCTestCase {
    func testEmptyOutlineAndCompactEditingRespectManualChoices() {
        var sidebar = SidebarVisibility()
        XCTAssertFalse(sidebar.isVisible(hasContent: false, editing: false, width: 1050))
        XCTAssertTrue(sidebar.isVisible(hasContent: true, editing: false, width: 1050))
        XCTAssertFalse(sidebar.isVisible(hasContent: true, editing: true, width: 1050))
        XCTAssertTrue(sidebar.isVisible(hasContent: true, editing: true, width: 1280))
        sidebar.setVisible(false, editing: false)
        sidebar.setVisible(true, editing: true)
        XCTAssertTrue(sidebar.isVisible(hasContent: false, editing: true, width: 1050))
        XCTAssertFalse(sidebar.isVisible(hasContent: true, editing: false, width: 1050))
        sidebar.setVisible(true, editing: false)
        XCTAssertTrue(sidebar.isVisible(hasContent: false, editing: false, width: 1050))
    }
}

final class SearchCommandTargetTests: XCTestCase {
    func test_target_editorHasFocus_isEditor() {
        XCTAssertEqual(
            DocumentSession.findTarget(editorHasFocus: true, searchFieldHasFocus: false, current: .preview),
            .editor
        )
    }

    /// With input in the field (pressed again while open), the target stays
    func test_target_searchFieldHasFocus_keepsCurrent() {
        XCTAssertEqual(
            DocumentSession.findTarget(editorHasFocus: false, searchFieldHasFocus: true, current: .editor),
            .editor
        )
    }

    func test_target_elsewhere_isPreview() {
        XCTAssertEqual(
            DocumentSession.findTarget(editorHasFocus: false, searchFieldHasFocus: false, current: .editor),
            .preview
        )
    }
}


@MainActor
final class MarkdownEditorCoordinatorTests: XCTestCase {
    func test_textChanged_updatesDocumentAndRecountsSearch() async throws {
        let documentVM = DocumentViewModel(settings: try makeDefaults())
        let editorSearch = EditorSearchController()
        let textView = NSTextView()
        editorSearch.textView = textView
        textView.string = "cat"
        editorSearch.search("cat", selecting: true)
        let coordinator = MarkdownEditorView.Coordinator(documentVM: documentVM, editorSearch: editorSearch)

        textView.string = "cat cat"
        coordinator.textChanged(in: textView)

        XCTAssertEqual(documentVM.text, "cat cat")
        XCTAssertTrue(documentVM.isDirty)
        try await Task.sleep(for: Debounce.typing * 3)
        XCTAssertEqual(editorSearch.status?.total, 2)
    }

    /// Even an undone replacement syncs the post-undo body into
    /// DocumentViewModel (the delegate's textDidChange is not called on undo)
    func test_undoReplace_updatesDocument() async throws {
        let (scrollView, textView) = MarkdownEditorView.makeTextView()
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 400, height: 300),
            styleMask: [.titled],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = scrollView
        defer { window.close() }
        let documentVM = DocumentViewModel(settings: try makeDefaults())
        let editorSearch = EditorSearchController()
        let coordinator = MarkdownEditorView.Coordinator(documentVM: documentVM, editorSearch: editorSearch)
        textView.string = "cat cat"
        coordinator.observe(scrollView: scrollView, textView: textView)
        editorSearch.textView = textView
        editorSearch.search("cat", selecting: true)
        let undoManager = try XCTUnwrap(textView.undoManager)

        editorSearch.replaceCurrent(with: "dog")
        try await Task.sleep(nanoseconds: 50_000_000)
        let afterReplace = documentVM.text
        undoManager.undo()
        try await Task.sleep(nanoseconds: 50_000_000)

        XCTAssertEqual(afterReplace, "dog cat")
        XCTAssertEqual(documentVM.text, "cat cat")
        withExtendedLifetime(coordinator) {}
    }
}

@MainActor
final class EditorSearchPendingQueryTests: XCTestCase {
    private func makeSearch() -> (EditorSearchController, NSTextView) {
        let textView = NSTextView(frame: NSRect(x: 0, y: 0, width: 400, height: 300))
        textView.string = "alpha beta alpha beta gamma"
        let search = EditorSearchController()
        search.textView = textView
        search.search("alpha", selecting: true)
        search.searchAsTyped("gamma", selecting: true)
        return (search, textView)
    }

    func test_findNextBeforeTheDebounce_usesTheTypedQuery() {
        let (search, textView) = makeSearch()
        search.findNext()
        XCTAssertEqual(textView.selectedRange(), NSRange(location: 22, length: 5))
    }

    func test_replaceAllBeforeTheDebounce_usesTheTypedQuery() {
        let (search, textView) = makeSearch()
        search.replaceAll(with: "x")
        XCTAssertEqual(textView.string, "alpha beta alpha beta x")
    }
}
