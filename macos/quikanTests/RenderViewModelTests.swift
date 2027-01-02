import Combine
import WebKit
import SwiftUI
import XCTest
@testable import Quikan

@MainActor
final class RenderViewModelTests: XCTestCase {
    var sut: RenderViewModel!
    var defaults: UserDefaults!

    override func setUp() async throws {
        try await super.setUp()
        defaults = try makeDefaults()
        sut = RenderViewModel(settings: defaults, systemIsDark: false, systemAppearanceChanges: Empty<Bool, Never>().eraseToAnyPublisher())
    }

    func test_jumpHistoryBranchesOnlyOnSuccessfulNavigationAndResetsWithDocument() throws {
        let bridge = RecordingRendererBridge()
        sut.bridge = bridge
        sut.rendererDidLoad()
        let revision = ReadingPosition.revision(of: "one")
        sut.noteRenderSucceeded(revision: revision)
        let first = try XCTUnwrap(ReadingPosition(["anchors": [], "ratio": 0.0] as [String: Any]))
        let second = try XCTUnwrap(ReadingPosition(["anchors": [], "ratio": 0.7] as [String: Any]))
        sut.recordJump(from: first)
        sut.navigateHistory(backward: true)
        XCTAssertTrue(sut.canGoBack, "a failed bridge call must not consume the entry")
        bridge.onReturn = { target, done in
            XCTAssertEqual(target, first)
            done(second)
        }
        sut.navigateHistory(backward: true)
        XCTAssertFalse(sut.canGoBack)
        XCTAssertTrue(sut.canGoForward)
        sut.recordJump(from: second)
        XCTAssertFalse(sut.canGoForward)
        sut.noteRenderSucceeded(revision: revision)
        XCTAssertTrue(sut.canGoBack)
        sut.startDocument("one", at: URL(fileURLWithPath: "/another.md"))
        sut.recordJump(from: first)
        XCTAssertFalse(sut.canGoBack)
        sut.noteRenderSucceeded(revision: revision)
        sut.recordJump(from: first)
        sut.noteRenderSucceeded(revision: ReadingPosition.revision(of: "edited"))
        XCTAssertFalse(sut.canGoBack)
    }

    override func tearDown() async throws {
        sut = nil
        defaults = nil
        try await super.tearDown()
    }


    func testQueuedHeadingLinkIsSentOnceToTheDocumentThatWasAskedFor() {
        let url = URL(fileURLWithPath: "/tmp/a.md")
        sut.showDocument("# Goal", at: url)
        sut.scrollToAnchor("goal")
        let bridge = RecordingRendererBridge()
        sut.bridge = bridge
        sut.rendererDidLoad()
        XCTAssertFalse(bridge.commands.contains(.scrollToAnchor("goal")))
        sut.noteRenderSucceeded()
        sut.noteRenderSucceeded()
        XCTAssertEqual(bridge.commands.filter { $0 == .scrollToAnchor("goal") }.count, 1)

        sut.renderMarkdown("# Goal and another heading")
        sut.scrollToAnchor("another-heading")
        sut.startDocument("# Different", at: URL(fileURLWithPath: "/tmp/b.md"))
        sut.noteRenderSucceeded()
        XCTAssertFalse(bridge.commands.contains(.scrollToAnchor("another-heading")))
    }

    func testReadingStyleChangesAcrossWindowsAndReplaysBeforeContent() async throws {
        let (one, first) = makeRecordingSUT()
        let (two, second) = makeRecordingSUT()
        for model in [one, two] {
            model.renderMarkdown("document")
            model.rendererDidLoad()
        }
        let initial = ReadingStyle(lineHeight: 1.6, paragraphSpacing: .normal, wrapCodeBlocks: false)
        XCTAssertTrue(first.commands.contains(.setReadingStyle(initial)))
        defaults.set(1.8, forKey: "readingLineHeight")
        defaults.set("compact", forKey: "paragraphSpacing")
        defaults.set(true, forKey: "wrapCodeBlocks")
        NotificationCenter.default.post(name: .readingStyleChanged, object: nil)
        let style = ReadingStyle(lineHeight: 1.8, paragraphSpacing: .compact, wrapCodeBlocks: true)
        try await waitUntil { first.commands.last == .setReadingStyle(style) && second.commands.last == .setReadingStyle(style) }
        XCTAssertEqual(first.drawnContent, ["document"])
        first.clear()
        one.rendererDidLoad()
        let index = try XCTUnwrap(first.commands.firstIndex(of: .setReadingStyle(style)))
        XCTAssertLessThan(index, try XCTUnwrap(first.commands.firstIndex(of: .setContent(markdown: "document"))))
        let script = try XCTUnwrap(first.commands[index].scriptCall)
        XCTAssertEqual(script.name, "setReadingStyle")
        let payload = try XCTUnwrap(script.arguments["style"] as? [String: Any])
        XCTAssertEqual(payload["lineHeight"] as? Double, 1.8)
        XCTAssertEqual(payload["paragraphSpacing"] as? String, "compact")
        XCTAssertEqual(payload["wrapCodeBlocks"] as? Bool, true)
    }

    func testDisabledSyncKeepsTaskEditingAndStopsBothDirections() async throws {
        let (model, bridge) = makeRecordingSUT()
        model.setScrollSync(enabled: true)
        model.rendererDidLoad()
        defaults.set(false, forKey: "syncScrolling")
        NotificationCenter.default.post(name: .syncScrollingChanged, object: nil)
        let disabled = RendererCommand.setScrollSyncEnabled(false, tasksEditable: true)
        try await waitUntil { bridge.commands.last == disabled }
        bridge.clear()
        model.onPreviewScroll = { _ in XCTFail("editor followed the preview") }
        model.handlePreviewScroll(line: 5)
        model.syncPreview(toEditorLine: 2, fraction: 0.5)
        XCTAssertTrue(bridge.commands.isEmpty)
        model.rendererDidLoad()
        XCTAssertTrue(bridge.commands.contains(disabled))
        model.setScrollSync(enabled: false)
        XCTAssertEqual(bridge.commands.last, .setScrollSyncEnabled(false, tasksEditable: false))
    }

    func testDisabledHistoryPreservesSavedPlacesAndExplicitJumps() throws {
        let url = URL(fileURLWithPath: "/one.md")
        let revision = ReadingPosition.revision(of: "one")
        let place = try position()
        let history = ReadingHistory(settings: defaults)
        history.setDocument(url)
        _ = history.didRender(revision: revision)
        history.save(place, revision: revision)
        defaults.set(false, forKey: ReadingHistory.rememberKey)
        history.pageReloaded()
        XCTAssertNil(history.didRender(revision: revision))
        history.save(try position(0.8), revision: revision)
        let (model, bridge) = makeRecordingSUT()
        model.showDocument("one", at: URL(string: "file:///one.md#title"))
        model.rendererDidLoad()
        ReadingHistory.cancelPendingSaves(in: defaults)
        model.noteRenderSucceeded(revision: revision)
        XCTAssertEqual(bridge.commands.last, .scrollToAnchor("title"))
        model.recordJump(from: place)
        XCTAssertTrue(model.canGoBack)
        defaults.set(true, forKey: ReadingHistory.rememberKey)
        history.pageReloaded()
        XCTAssertEqual(history.didRender(revision: revision), .restoreReadingPosition(place, trusted: true))
    }

    func testClearPositionsRejectsQueuedReportsAcrossWindowsAndPreservesBack() throws {
        let (one, first) = makeRecordingSUT()
        let (two, second) = makeRecordingSUT()
        let place = try position()
        for model in [one, two] {
            model.showDocument("text", at: URL(fileURLWithPath: "/one.md"))
            model.rendererDidLoad()
            model.noteRenderSucceeded(revision: ReadingPosition.revision(of: "text"))
            model.saveReadingPosition(place)
            model.recordJump(from: place)
        }
        XCTAssertNotNil(defaults.array(forKey: "readingPositions"))
        defaults.set(["keep"], forKey: "recentDocuments")
        first.onCancel = { [weak one] finish in one?.saveReadingPosition(place); finish() }
        second.onCancel = { [weak two] finish in two?.saveReadingPosition(place); finish() }
        ReadingHistory.clear(in: defaults)
        XCTAssertNil(defaults.array(forKey: "readingPositions"))
        XCTAssertEqual(defaults.stringArray(forKey: "recentDocuments"), ["keep"])
        XCTAssertTrue(one.canGoBack && two.canGoBack)
        one.saveReadingPosition(place)
        XCTAssertEqual(defaults.array(forKey: "readingPositions")?.count, 1)
    }

    func testClearDiscardsLateCaptureAndWaitsForTheLatestCancellation() throws {
        let (model, bridge) = makeRecordingSUT()
        let place = try position()
        var capture: (@MainActor (ReadingPosition) -> Void)?
        var pending: [@MainActor () -> Void] = []
        bridge.onReplace = { capture = $0 }
        bridge.onCancel = { pending.append($0) }
        model.showDocument("one", at: URL(fileURLWithPath: "/one.md"))
        model.rendererDidLoad()
        model.noteRenderSucceeded(revision: ReadingPosition.revision(of: "one"))
        model.startDocument("two", at: URL(fileURLWithPath: "/two.md"))
        model.noteRenderSucceeded(revision: ReadingPosition.revision(of: "two"))
        ReadingHistory.clear(in: defaults)
        ReadingHistory.clear(in: defaults)
        try XCTUnwrap(capture)(place)
        XCTAssertNil(defaults.array(forKey: "readingPositions"))
        XCTAssertEqual(pending.count, 2)
        try XCTUnwrap(pending.first)()
        model.saveReadingPosition(place)
        XCTAssertNil(defaults.array(forKey: "readingPositions"))
        try XCTUnwrap(pending.last)()
        model.saveReadingPosition(place)
        XCTAssertEqual(defaults.array(forKey: "readingPositions")?.count, 1)
    }

    func testPageWidthIsAppliedBeforeFirstRender() throws {
        let bridge = RecordingRendererBridge()
        sut.bridge = bridge
        sut.renderMarkdown("text")
        sut.rendererDidLoad()
        let scripts = bridge.commands.compactMap(\.scriptCall)
        let width = try XCTUnwrap(scripts.firstIndex { $0.body.contains("Quikan.setPageWidth") })
        XCTAssertEqual(scripts[width].arguments["width"] as? Int, 760)
        XCTAssertLessThan(width, try XCTUnwrap(scripts.firstIndex { $0.body.contains("Quikan.setContent") }))
    }

    func testWidthSettingUpdatesEveryWindowAndSurvivesUnlimitedMode() async throws {
        let (other, bridge) = makeRecordingSUT()
        let first = RecordingRendererBridge()
        sut.bridge = first
        sut.rendererDidLoad()
        other.rendererDidLoad()
        let steps: [(Int?, Bool, Int?)] = [
            (300, false, 480), (0, false, 760), (1800, false, 1400),
            (920, false, 920), (nil, true, nil), (nil, false, 920)
        ]
        for (value, unlimited, expected) in steps {
            if let value { defaults.set(value, forKey: "pageWidth") }
            defaults.set(unlimited, forKey: "pageWidthUnlimited")
            NotificationCenter.default.post(name: .previewPageWidthChanged, object: nil)
            let updated = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                first.commands.last == .setPageWidth(expected) && bridge.commands.last == .setPageWidth(expected)
            }, object: nil)
            await fulfillment(of: [updated], timeout: 2)
            if unlimited {
                let (reopened, commands) = makeRecordingSUT()
                reopened.rendererDidLoad()
                XCTAssertTrue(commands.commands.contains(.setPageWidth(nil)))
                XCTAssertEqual(defaults.integer(forKey: "pageWidth"), 920)
            }
        }
        let (reopened, commands) = makeRecordingSUT()
        reopened.rendererDidLoad()
        XCTAssertTrue(commands.commands.contains(.setPageWidth(920)))
        let unlimited = try XCTUnwrap(RendererCommand.setPageWidth(nil).scriptCall)
        XCTAssertTrue(unlimited.arguments["width"] is NSNull)
    }

    private func position(_ ratio: Double = 0.4) throws -> ReadingPosition {
        try XCTUnwrap(ReadingPosition([
            "ratio": ratio, "anchors": [["at": 4, "nth": 1, "ratio": 0.25, "key": "private text"]]
        ]))
    }

    func testReadingPositionRestoresOnceAfterRenderingAndUsesCurrentContent() throws {
        let url = URL(fileURLWithPath: "/notes/中文.md")
        let place = try position()
        sut.setReadingDocument(url)
        sut.rendererDidLoad()
        sut.renderMarkdown("before")
        sut.saveReadingPosition(place)
        XCTAssertNil(defaults.object(forKey: "readingPositions"))
        sut.noteRenderSucceeded(revision: ReadingPosition.revision(of: "before"))
        sut.saveReadingPosition(place)
        sut.renderMarkdown("after")
        sut.noteRenderSucceeded(revision: ReadingPosition.revision(of: "after"))
        sut.saveReadingPosition(place)
        let stored = try XCTUnwrap(defaults.array(forKey: "readingPositions"))
        XCTAssertEqual(stored.count, 1)
        XCTAssertFalse(String(describing: stored).contains("private text"))

        for (text, trusted) in [("before", false), ("after", true)] {
            let (reader, bridge) = makeRecordingSUT()
            reader.setReadingDocument(url)
            reader.renderMarkdown(text)
            reader.renderMarkdown(text) // Retrying the same revision still restores.
            reader.setReadingDocument(url) // A repeated appearance is still the same open.
            reader.rendererDidLoad()
            let restore = RendererCommand.restoreReadingPosition(place, trusted: trusted)
            XCTAssertFalse(bridge.commands.contains(restore))
            reader.noteRenderSucceeded(revision: ReadingPosition.revision(of: text))
            XCTAssertEqual(bridge.commands.last, restore)
            let payload = try XCTUnwrap(restore.scriptCall?.arguments["position"] as? [String: Any])
            XCTAssertEqual(payload["trusted"] as? Bool, trusted)
            XCTAssertEqual(ReadingPosition(payload), place)
            bridge.clear()
            reader.renderMarkdown("an edit or external reload")
            reader.noteRenderSucceeded(revision: ReadingPosition.revision(of: "an edit or external reload"))
            XCTAssertEqual(bridge.commands, [.setContent(markdown: "an edit or external reload")])
        }
    }

    func testReadingHistoryIgnoresUntitledAndTopAndFollowsSaveAsWithoutJumping() throws {
        let url = URL(fileURLWithPath: "/new.md")
        let place = try position()
        sut.rendererDidLoad()
        sut.renderMarkdown("one")
        sut.noteRenderSucceeded(revision: ReadingPosition.revision(of: "one"))
        sut.saveReadingPosition(place)
        XCTAssertNil(defaults.object(forKey: "readingPositions"))
        sut.setReadingDocument(url)
        sut.saveReadingPosition(try XCTUnwrap(ReadingPosition(["anchors": [], "ratio": 0.0])))
        XCTAssertNil(defaults.object(forKey: "readingPositions"))
        sut.saveReadingPosition(place)
        let (reader, bridge) = makeRecordingSUT()
        reader.setReadingDocument(URL(fileURLWithPath: "/other.md"))
        reader.rendererDidLoad()
        reader.renderMarkdown("two")
        reader.noteRenderSucceeded(revision: ReadingPosition.revision(of: "two"))
        reader.saveReadingPosition(try position(0.8))
        reader.setReadingDocument(url)
        reader.noteRenderSucceeded(revision: ReadingPosition.revision(of: "two"))
        XCTAssertFalse(bridge.commands.contains { if case .restoreReadingPosition = $0 { true } else { false } })
        let history = ReadingHistory(settings: defaults)
        history.setDocument(url)
        XCTAssertEqual(history.didRender(revision: ReadingPosition.revision(of: "one")), .restoreReadingPosition(place, trusted: true))
    }

    func testChangingPathBeforeFirstRenderCancelsRestoreButKeepsSaving() throws {
        let target = URL(fileURLWithPath: "/target.md")
        let original = try position()
        let updated = try position(0.7)
        let seed = ReadingHistory(settings: defaults)
        seed.setDocument(target)
        _ = seed.didRender(revision: ReadingPosition.revision(of: "text"))
        seed.save(original, revision: ReadingPosition.revision(of: "text"))

        for source in [nil, URL(fileURLWithPath: "/source.md")] {
            let (reader, bridge) = makeRecordingSUT()
            reader.setReadingDocument(source)
            reader.renderMarkdown("text")
            reader.rendererDidLoad()
            reader.setReadingDocument(target)
            bridge.clear()
            reader.noteRenderSucceeded(revision: ReadingPosition.revision(of: "text"))
            XCTAssertTrue(bridge.commands.isEmpty)
            reader.saveReadingPosition(updated)
            let next = ReadingHistory(settings: defaults)
            next.setDocument(target)
            XCTAssertEqual(next.didRender(revision: ReadingPosition.revision(of: "text")), .restoreReadingPosition(updated, trusted: true))
        }
    }

    func testEditingBeforeInitialRenderCancelsSavedPosition() throws {
        let url = URL(fileURLWithPath: "/queued.md")
        let place = try position()
        let seed = ReadingHistory(settings: defaults)
        seed.setDocument(url)
        _ = seed.didRender(revision: ReadingPosition.revision(of: "before"))
        seed.save(place, revision: ReadingPosition.revision(of: "before"))

        for ready in [false, true] {
            let (reader, bridge) = makeRecordingSUT()
            reader.setReadingDocument(url)
            if ready { reader.rendererDidLoad() }
            reader.renderMarkdown("before")
            reader.renderIfChanged("after")
            if !ready { reader.rendererDidLoad() }
            bridge.clear()
            reader.noteRenderSucceeded(revision: ReadingPosition.revision(of: "after"))
            XCTAssertTrue(bridge.commands.isEmpty, "\(bridge.commands)")
        }
    }

    func testPasteImmediatelyAfterOpeningEmptyFileDoesNotRestoreOldPosition() throws {
        let url = URL(fileURLWithPath: "/empty.md")
        let paste = String(repeating: "New text.\n\n", count: 200)
        let old = try position()
        let updated = try position(0.7)
        let seed = ReadingHistory(settings: defaults)
        seed.setDocument(url)
        _ = seed.didRender(revision: ReadingPosition.revision(of: "previous"))
        seed.save(old, revision: ReadingPosition.revision(of: "previous"))

        let (reader, bridge) = makeRecordingSUT()
        reader.showDocument("", at: url)
        reader.documentTextChanged(paste)
        reader.show(paste, folder: url.deletingLastPathComponent())
        reader.rendererDidLoad()
        bridge.clear()
        let revision = ReadingPosition.revision(of: paste)
        reader.noteRenderSucceeded(revision: revision)
        XCTAssertTrue(bridge.commands.isEmpty, "\(bridge.commands)")
        reader.saveReadingPosition(updated)
        let reopened = ReadingHistory(settings: defaults)
        reopened.setDocument(url)
        XCTAssertEqual(reopened.didRender(revision: revision), .restoreReadingPosition(updated, trusted: true))
    }

    func testEditCancelsRestoreBeforeDebouncedRenderStarts() throws {
        let url = URL(fileURLWithPath: "/debounced.md")
        let seed = ReadingHistory(settings: defaults)
        seed.setDocument(url)
        _ = seed.didRender(revision: ReadingPosition.revision(of: "original"))
        seed.save(try position(), revision: ReadingPosition.revision(of: "original"))
        let (reader, bridge) = makeRecordingSUT()
        reader.setReadingDocument(url)
        reader.rendererDidLoad()
        reader.renderMarkdown("original")
        bridge.clear()
        reader.documentTextChanged("changed")
        reader.noteRenderSucceeded(revision: ReadingPosition.revision(of: "original"))
        XCTAssertTrue(bridge.commands.isEmpty)
    }

    func testFailedRenderKeepsSavingTheVisibleRevisionOnly() throws {
        let url = URL(fileURLWithPath: "/visible.md")
        let place = try position()
        sut.setReadingDocument(url)
        sut.rendererDidLoad()
        sut.renderMarkdown("visible")
        sut.renderMarkdown("<!-- nothing to show -->")
        sut.noteRenderSucceeded(revision: ReadingPosition.revision(of: "visible"))
        func checkVisibleRevision(_ ratio: Double) throws {
            let scroll = try position(ratio)
            sut.saveReadingPosition(scroll)
            let next = ReadingHistory(settings: defaults)
            next.setDocument(url)
            XCTAssertEqual(next.didRender(revision: ReadingPosition.revision(of: "visible")), .restoreReadingPosition(scroll, trusted: true))
        }

        try checkVisibleRevision(0.2) // Still drawing.
        sut.noteRenderSucceeded(revision: nil)
        try checkVisibleRevision(0.3) // The renderer retained the previous page.
        sut.renderMarkdown("broken")
        sut.noteRenderFailed(reason: "test")
        try checkVisibleRevision(0.4)

        // A native reload can retry the failed revision without renderMarkdown.
        sut.rendererDidLoad()
        sut.noteRenderSucceeded(revision: ReadingPosition.revision(of: "broken"))
        sut.saveReadingPosition(place)
        let reopened = ReadingHistory(settings: defaults)
        reopened.setDocument(url)
        XCTAssertEqual(reopened.didRender(revision: ReadingPosition.revision(of: "broken")), .restoreReadingPosition(place, trusted: true))
    }

    func testBracketMathChangeInvalidatesSavedBlockIndexes() throws {
        let url = URL(fileURLWithPath: "/math.md")
        let text = "\\[\n# Heading\n\\]\n\nTarget"
        let place = try position()
        for enabled in [true, false] {
            defaults.set(enabled, forKey: RenderViewModel.mathBracketDelimitersKey)
            let (reader, bridge) = makeRecordingSUT()
            reader.showDocument(text, at: url)
            reader.rendererDidLoad()
            let call = try XCTUnwrap(bridge.commands.compactMap(\.scriptCall).last { $0.body.contains("Quikan.setContent") })
            reader.noteRenderSucceeded(revision: try XCTUnwrap(RendererPayload.decodeRevision(call.arguments)))
            if enabled {
                reader.saveReadingPosition(place)
            } else {
                XCTAssertEqual(bridge.commands.last, .restoreReadingPosition(place, trusted: false))
            }
        }
    }

    func testEditAfterCrashLoopResetDoesNotRestoreTheOpeningPosition() throws {
        let url = URL(fileURLWithPath: "/interrupted.md")
        let seed = ReadingHistory(settings: defaults)
        seed.setDocument(url)
        let revision = ReadingPosition.revision(of: "original")
        _ = seed.didRender(revision: revision)
        seed.save(try position(), revision: revision)

        let (reader, bridge) = makeRecordingSUT()
        reader.rendererDidLoad()
        reader.showDocument("original", at: url)
        for _ in 0..<4 { _ = reader.rendererDidFail() }
        XCTAssertTrue(reader.isPreviewInterrupted)
        reader.rendererDidLoad()
        reader.renderMarkdown("repaired")
        bridge.clear()
        reader.noteRenderSucceeded(revision: ReadingPosition.revision(of: "repaired"))
        XCTAssertTrue(bridge.commands.isEmpty, "\(bridge.commands)")
    }

    func testChangingBracketMathDuringOpenCancelsPendingJump() async throws {
        let url = URL(fileURLWithPath: "/math.md")
        let seed = ReadingHistory(settings: defaults)
        seed.setDocument(url)
        let revision = ReadingPosition.revision(of: "opening")
        _ = seed.didRender(revision: revision)
        seed.save(try position(), revision: revision)

        let (reader, bridge) = makeRecordingSUT()
        reader.rendererDidLoad()
        reader.showDocument("opening", at: url)
        let (linked, linkedBridge) = makeRecordingSUT()
        linked.rendererDidLoad()
        linked.showDocument("opening", at: try XCTUnwrap(URL(string: "file:///math.md#target")))
        defaults.set(true, forKey: RenderViewModel.mathBracketDelimitersKey)
        NotificationCenter.default.post(name: .mathOptionsChanged, object: nil)
        let redraw = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            let command = RendererCommand.setContent(markdown: "opening", bracketDelimiters: true)
            return bridge.commands.last == command && linkedBridge.commands.last == command
        }, object: nil)
        await fulfillment(of: [redraw], timeout: 3)
        bridge.clear()
        linkedBridge.clear()
        reader.noteRenderSucceeded(revision: revision)
        linked.noteRenderSucceeded(revision: revision)
        XCTAssertTrue(linkedBridge.commands.isEmpty)
        let replacement = ReadingPosition.revision(of: "opening", bracketDelimiters: true)
        reader.noteRenderSucceeded(revision: replacement)
        linked.noteRenderSucceeded(revision: replacement)
        linked.noteRenderSucceeded(revision: replacement)
        XCTAssertTrue(bridge.commands.isEmpty)
        XCTAssertEqual(linkedBridge.commands, [.scrollToAnchor("target")])
    }

    func testStartingAnotherDocumentUsesItsOwnReadingPosition() throws {
        let place = try position()
        let (one, two) = (URL(fileURLWithPath: "/one.md"), URL(fileURLWithPath: "/notes/two.md"))
        let seed = ReadingHistory(settings: defaults)
        seed.setDocument(two)
        _ = seed.didRender(revision: ReadingPosition.revision(of: "two"))
        seed.save(place, revision: ReadingPosition.revision(of: "two"))
        let (reader, bridge) = makeRecordingSUT()
        reader.rendererDidLoad()
        reader.showDocument("one", at: one)
        reader.noteRenderSucceeded(revision: ReadingPosition.revision(of: "one"))
        bridge.clear()

        reader.startDocument("two", at: two)

        // The page starts over before it gets the new folder and text.
        XCTAssertEqual(bridge.commands.first, .newDocument)
        XCTAssertEqual(bridge.commands.last, .setContent(markdown: "two"))
        // What the window's views say afterwards adds nothing.
        let count = bridge.commands.count
        reader.showDocument("two", at: two)
        XCTAssertEqual(bridge.commands.count, count)

        // A late render of the old text is not the new document, nor is its place.
        reader.noteRenderSucceeded(revision: ReadingPosition.revision(of: "one"))
        reader.saveReadingPosition(try position(0.9))
        XCTAssertEqual(bridge.commands.count, count)
        XCTAssertEqual((defaults.array(forKey: "readingPositions") ?? []).count, 1)

        reader.noteRenderSucceeded(revision: ReadingPosition.revision(of: "two"))
        XCTAssertEqual(bridge.commands.last, .restoreReadingPosition(place, trusted: true))
    }

    func testStartingAnotherDocumentAtALineShowsItOnce() throws {
        let (reader, bridge) = makeRecordingSUT()
        // The page can still be loading, as in a new tab.
        reader.startDocument("two", at: URL(fileURLWithPath: "/two.md"), line: 7)
        var editorLines: [Double] = []
        reader.onPreviewScroll = { editorLines.append($0) }
        reader.rendererDidLoad()
        XCTAssertTrue(bridge.commands.contains(.setContent(markdown: "two", line: 7)))
        XCTAssertEqual(editorLines, [])

        // The page reports no scroll for a jump, so the editor is told here.
        reader.noteRenderSucceeded(revision: ReadingPosition.revision(of: "two"))
        XCTAssertEqual(editorLines, [6])

        reader.renderMarkdown("two, edited")
        XCTAssertEqual(bridge.commands.last, .setContent(markdown: "two, edited"))
        reader.noteRenderSucceeded(revision: ReadingPosition.revision(of: "two, edited"))
        XCTAssertEqual(editorLines, [6])
    }

    func testALineAskedForGoesBeforeTheReadingPosition() throws {
        let two = URL(fileURLWithPath: "/two.md")
        let seed = ReadingHistory(settings: defaults)
        seed.setDocument(two)
        _ = seed.didRender(revision: ReadingPosition.revision(of: "two"))
        seed.save(try position(), revision: ReadingPosition.revision(of: "two"))
        let (reader, bridge) = makeRecordingSUT()
        reader.rendererDidLoad()

        reader.startDocument("two", at: two, line: 7)
        reader.noteRenderSucceeded(revision: ReadingPosition.revision(of: "two"))

        XCTAssertEqual(bridge.commands.last, .scrollToLine(7))
        XCTAssertFalse(bridge.commands.contains { if case .restoreReadingPosition = $0 { return true } else { return false } })
    }

    /// The page would look for the line in the text it still shows, or is not there yet.
    func testALineAskedForWhileThePageIsBusyShowsOnceTheTextIsDrawn() {
        let (reader, bridge) = makeRecordingSUT()
        reader.startDocument("two", at: URL(fileURLWithPath: "/two.md"), line: 7)
        reader.scrollToLine(50)
        reader.rendererDidLoad()
        XCTAssertTrue(bridge.commands.contains(.setContent(markdown: "two", line: 50)))

        reader.scrollToLine(60)
        XCTAssertFalse(bridge.commands.contains(.scrollToLine(60)))
        reader.noteRenderSucceeded(revision: ReadingPosition.revision(of: "two"))
        XCTAssertEqual(bridge.commands.last, .scrollToLine(60))

        reader.scrollToLine(70)
        XCTAssertEqual(bridge.commands.last, .scrollToLine(70))
    }

    /// Two files picked before the page has drawn the first.
    func testLateRendersOfEveryEarlierDocumentAreIgnored() throws {
        let place = try position()
        let three = URL(fileURLWithPath: "/three.md")
        let seed = ReadingHistory(settings: defaults)
        seed.setDocument(three)
        _ = seed.didRender(revision: ReadingPosition.revision(of: "three"))
        seed.save(place, revision: ReadingPosition.revision(of: "three"))
        let (reader, bridge) = makeRecordingSUT()
        reader.rendererDidLoad()
        reader.showDocument("one", at: URL(fileURLWithPath: "/one.md"))
        reader.startDocument("two", at: URL(fileURLWithPath: "/two.md"))
        reader.startDocument("three", at: three)
        var editorLines: [Double] = []
        reader.onPreviewScroll = { editorLines.append($0) }
        let count = bridge.commands.count

        for text in ["one", "two"] {
            reader.noteRenderSucceeded(revision: ReadingPosition.revision(of: text))
            reader.saveReadingPosition(try position(0.9))
            reader.handlePreviewScroll(line: 12)
        }
        XCTAssertEqual(bridge.commands.count, count)
        XCTAssertEqual(editorLines, [], "the page still shows another document")

        reader.noteRenderSucceeded(revision: ReadingPosition.revision(of: "three"))
        XCTAssertEqual(bridge.commands.last, .restoreReadingPosition(place, trusted: true))
        reader.handlePreviewScroll(line: 12)
        XCTAssertEqual(editorLines, [12])
    }

    /// A file picked in the welcome window comes before the web view does.
    func testAWebViewThatComesLaterServesTheDocumentsFolder() {
        let handler = LocalSchemeHandler()
        sut.startDocument("text", at: URL(fileURLWithPath: "/notes/two.md"))

        sut.schemeHandler = handler

        XCTAssertEqual(handler.baseDirectory?.path, "/notes")
    }

    func testStartingAnotherDocumentWithTheSameTextDrawsIt() throws {
        let (reader, bridge) = makeRecordingSUT()
        reader.rendererDidLoad()
        reader.showDocument("same", at: URL(fileURLWithPath: "/one.md"))
        bridge.clear()

        reader.startDocument("same", at: URL(fileURLWithPath: "/two.md"))
        XCTAssertEqual(bridge.drawnContent, ["same"])
        reader.noteRenderSucceeded(revision: ReadingPosition.revision(of: "same"))
        reader.saveReadingPosition(try position())
        XCTAssertEqual((defaults.array(forKey: "readingPositions") ?? []).count, 1)
    }

    func testShowingFrontMatterDrawsTheDocumentAgain() async throws {
        let (reader, bridge) = makeRecordingSUT()
        reader.rendererDidLoad()
        reader.showDocument("opening", at: URL(fileURLWithPath: "/notes.md"))
        bridge.clear()
        defaults.set(true, forKey: RenderViewModel.showsFrontMatterKey)
        NotificationCenter.default.post(name: .frontMatterChanged, object: nil)
        let redraw = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            bridge.commands.last == .setContent(markdown: "opening")
        }, object: nil)
        await fulfillment(of: [redraw], timeout: 3)
        XCTAssertEqual(bridge.commands.first, .setFrontMatterShown(true))
    }

    func testReadingProgressWithoutAnchorsSurvivesReopen() throws {
        let url = URL(fileURLWithPath: "/progress.md")
        let revision = ReadingPosition.revision(of: "plain")
        let progress = try XCTUnwrap(ReadingPosition(["anchors": [], "ratio": 0.6]))
        let history = ReadingHistory(settings: defaults)
        history.setDocument(url)
        _ = history.didRender(revision: revision)
        history.save(progress, revision: revision)
        let reopened = ReadingHistory(settings: defaults)
        reopened.setDocument(url)
        XCTAssertEqual(reopened.didRender(revision: revision), .restoreReadingPosition(progress, trusted: true))
    }

    func testHistoryEvictsLeastRecentlyUpdatedDocuments() throws {
        let place = try position()
        let history = ReadingHistory(settings: defaults)
        _ = history.didRender(revision: ReadingPosition.revision(of: "text"))
        for index in Array(0..<200) + [0, 200] {
            history.setDocument(URL(fileURLWithPath: "/\(index).md"))
            history.save(place, revision: ReadingPosition.revision(of: "text"))
        }
        let paths = try XCTUnwrap(defaults.array(forKey: "readingPositions") as? [[String: Any]])
            .compactMap { $0["path"] as? String }
        XCTAssertEqual(paths.count, 200)
        XCTAssertEqual(Array(paths.prefix(2)), ["/200.md", "/0.md"])
        XCTAssertFalse(paths.contains("/1.md"))
    }

    /// A crash or the context menu's Reload brings an empty page, at its top.
    func testReloadedPageGoesBackToTheSavedPosition() throws {
        let bridge = RecordingRendererBridge()
        sut.bridge = bridge
        let place = try position()
        let top = try XCTUnwrap(ReadingPosition(["anchors": [], "ratio": 0.0]))
        let revision = ReadingPosition.revision(of: "same")
        // The heading a link led to counts once, at the opening.
        sut.setReadingDocument(try XCTUnwrap(URL(string: "file:///a.md#intro")))
        sut.rendererDidLoad()
        sut.renderMarkdown("same")
        sut.noteRenderSucceeded(revision: revision)
        sut.saveReadingPosition(place)

        for crash in [true, false] {
            if crash { sut.rendererDidFail() }
            sut.rendererDidLoad()
            sut.saveReadingPosition(top)
            sut.noteRenderSucceeded(revision: revision)
            XCTAssertEqual(bridge.commands.last, .restoreReadingPosition(place, trusted: true), "crash: \(crash)")
        }
        // An ordinary redraw moves nothing.
        bridge.clear()
        sut.noteRenderSucceeded(revision: revision)
        XCTAssertEqual(bridge.commands, [])
    }

    /// In the split view the editor stays where the writer is, and leads the empty page there.
    func testReloadedPageFollowsAnOpenEditor() throws {
        let bridge = RecordingRendererBridge()
        sut.bridge = bridge
        let revision = ReadingPosition.revision(of: "same")
        sut.setReadingDocument(URL(fileURLWithPath: "/a.md"))
        sut.rendererDidLoad()
        sut.renderMarkdown("same")
        sut.noteRenderSucceeded(revision: revision)
        sut.saveReadingPosition(try position())
        var redraws = 0
        sut.onPreviewScroll = { _ in }
        sut.onPreviewReloaded = { redraws += 1 }

        sut.rendererDidLoad()
        XCTAssertEqual(redraws, 0, "nothing is drawn yet")
        bridge.clear()
        sut.noteRenderSucceeded(revision: revision)
        sut.noteRenderSucceeded(revision: revision)
        XCTAssertEqual(redraws, 1)
        XCTAssertEqual(bridge.commands, [])
    }

    func testSaveAsForgetsThePlaceInTheFileItReplaced() throws {
        let revision = ReadingPosition.revision(of: "text")
        let replaced = URL(fileURLWithPath: "/replaced.md")
        let seed = ReadingHistory(settings: defaults)
        seed.setDocument(replaced)
        _ = seed.didRender(revision: revision)
        seed.save(try position(), revision: revision)

        let history = ReadingHistory(settings: defaults)
        history.setDocument(URL(fileURLWithPath: "/a.md"))
        _ = history.didRender(revision: revision)
        history.setDocument(replaced)
        history.pageReloaded()
        XCTAssertNil(history.didRender(revision: revision))
    }

    func testExplicitFragmentTakesPrecedenceOverSavedPosition() throws {
        let history = ReadingHistory(settings: defaults)
        history.setDocument(URL(fileURLWithPath: "/a.md"))
        _ = history.didRender(revision: ReadingPosition.revision(of: "same"))
        history.save(try position(), revision: ReadingPosition.revision(of: "same"))
        sut.setReadingDocument(try XCTUnwrap(URL(string: "file:///a.md#caf%C3%A9")))
        let bridge = RecordingRendererBridge()
        sut.bridge = bridge
        sut.rendererDidLoad()
        sut.renderMarkdown("same")
        sut.noteRenderSucceeded(revision: ReadingPosition.revision(of: "same"))
        XCTAssertEqual(bridge.commands.last, .scrollToAnchor("café"))
    }

    func testMalformedReadingPositionsAreIgnored() throws {
        XCTAssertNil(ReadingPosition("bad"))
        XCTAssertNil(ReadingPosition(["ratio": Double.nan, "anchors": []]))
        XCTAssertNil(ReadingPosition(["ratio": 0.4, "anchors": [1, 2, 3, 4]]))
        let decoded = try XCTUnwrap(ReadingPosition(["ratio": 1.1, "anchors": [
            ["at": -1, "nth": 0, "ratio": 0.1], ["at": 1, "nth": -1, "ratio": 0.2],
            ["at": 2, "nth": 0, "ratio": 1.2]
        ]]))
        XCTAssertTrue(decoded.anchors.isEmpty)
        XCTAssertEqual(decoded.ratio, 1)
        defaults.set(["bad"], forKey: "readingPositions")
        let history = ReadingHistory(settings: defaults)
        history.setDocument(URL(fileURLWithPath: "/a.md"))
        XCTAssertNil(history.didRender(revision: ReadingPosition.revision(of: "same")))
    }

    /// The page sends a digest of the block. Anything else could be the text itself.
    func testReadingPositionKeepsOnlyADigestAsTheSignature() throws {
        func stored(_ signature: Any?) throws -> Any? {
            var anchor: [String: Any] = ["at": 2, "nth": 0, "ratio": 0.5]
            anchor["signature"] = signature
            let position = try XCTUnwrap(ReadingPosition(["ratio": 0.4, "anchors": [anchor]]))
            XCTAssertEqual(position.anchors.count, 1)
            let payload = try XCTUnwrap(position.payload["anchors"] as? [[String: Any]])
            return payload[0]["signature"]
        }
        XCTAssertEqual(try stored("1z141z3.0.12345") as? String, "1z141z3.0.12345")
        XCTAssertNil(try stored(nil))
        for bad: Any in ["A paragraph of text.", "1z141z3.0.12345\n", "a.b.c", "a.b.1.2", "", 7,
                         "a.b." + String(repeating: "1", count: 500)] {
            XCTAssertNil(try stored(bad), "\(bad)")
        }
    }

    private func makeRecordingSUT() -> (RenderViewModel, RecordingRendererBridge) {
        let viewModel = RenderViewModel(
            settings: defaults, systemIsDark: false,
            systemAppearanceChanges: Empty<Bool, Never>().eraseToAnyPublisher()
        )
        let bridge = RecordingRendererBridge()
        viewModel.bridge = bridge
        return (viewModel, bridge)
    }

    /// A freshly loaded page knows nothing, and the editor can be on screen
    /// before the first load finishes.
    func test_rendererDidLoad_replaysScrollSync() {
        let (viewModel, bridge) = makeRecordingSUT()
        viewModel.setScrollSync(enabled: true)
        bridge.clear()

        viewModel.rendererDidLoad()

        XCTAssertTrue(bridge.contains { $0 == .setScrollSyncEnabled(true, tasksEditable: true) })
    }

    func test_rendererDidLoad_sendsTheRendererStringsInTheUILanguage() {
        let (viewModel, bridge) = makeRecordingSUT()

        viewModel.rendererDidLoad()

        let copy = NSLocalizedString("renderer_copy", comment: "")
        XCTAssertNotEqual(copy, "renderer_copy")
        XCTAssertTrue(bridge.contains {
            if case .setUILanguage(let strings) = $0 { return strings.count == 16 && strings["copy"] == copy }
            return false
        })
    }

    /// Move To and Save As keep the text but change where images resolve.
    func test_show_sameTextNewFolder_redraws() {
        let (viewModel, bridge) = makeRecordingSUT()
        let schemeHandler = LocalSchemeHandler()
        viewModel.schemeHandler = schemeHandler
        viewModel.rendererDidLoad()
        viewModel.show("text", folder: URL(fileURLWithPath: "/tmp/a", isDirectory: true))
        bridge.clear()

        viewModel.show("text", folder: URL(fileURLWithPath: "/tmp/b", isDirectory: true))

        XCTAssertEqual(schemeHandler.baseDirectory?.lastPathComponent, "b")
        XCTAssertEqual(bridge.drawnContent, ["text"])
    }

    func test_show_sameTextSameFolder_doesNotRedraw() {
        let (viewModel, bridge) = makeRecordingSUT()
        let folder = URL(fileURLWithPath: "/tmp/a", isDirectory: true)
        viewModel.rendererDidLoad()
        viewModel.show("text", folder: folder)
        bridge.clear()

        viewModel.show("text", folder: folder)

        XCTAssertEqual(bridge.commands, [])
    }


    func test_setFontSize_withinRange_setsExactValue() {
        sut.setFontSize(18)

        XCTAssertEqual(sut.fontSize, 18)
    }

    func test_setFontSize_belowMinimum_clampedTo10() {
        sut.setFontSize(5)

        XCTAssertEqual(sut.fontSize, 10)
    }

    func test_setFontSize_aboveMaximum_clampedTo32() {
        sut.setFontSize(100)

        XCTAssertEqual(sut.fontSize, 32)
    }

    func test_setFontSize_exactMinimum_acceptedAsIs() {
        sut.setFontSize(10)

        XCTAssertEqual(sut.fontSize, 10)
    }

    func test_setFontSize_exactMaximum_acceptedAsIs() {
        sut.setFontSize(32)

        XCTAssertEqual(sut.fontSize, 32)
    }

    func test_setFontSize_negativeValue_clampedTo10() {
        sut.setFontSize(-1)

        XCTAssertEqual(sut.fontSize, 10)
    }

    func test_setFontSize_zero_clampedTo10() {
        sut.setFontSize(0)

        XCTAssertEqual(sut.fontSize, 10)
    }

    func test_setFontSize_sendsTheClampedSizeToThePage() {
        let (viewModel, bridge) = makeRecordingSUT()

        viewModel.setFontSize(18)
        viewModel.setFontSize(100)

        XCTAssertEqual(bridge.commands, [.setFontSize(18), .setFontSize(32)])
    }

    func test_search_sendsEachStepToThePage() {
        let (viewModel, bridge) = makeRecordingSUT()
        viewModel.rendererDidLoad()
        bridge.clear()

        viewModel.search.search("word")
        viewModel.search.findNext()
        viewModel.search.findPrevious()
        viewModel.search.clear()

        XCTAssertEqual(bridge.commands, [
            .search(query: "word", scroll: true), .searchNext, .searchPrevious, .clearSearch
        ])
    }

    func test_increaseFontSize_incrementsByTwo() {
        sut.setFontSize(16)

        sut.increaseFontSize()

        XCTAssertEqual(sut.fontSize, 18)
    }

    func test_decreaseFontSize_decrementsByTwo() {
        sut.setFontSize(16)

        sut.decreaseFontSize()

        XCTAssertEqual(sut.fontSize, 14)
    }

    func test_resetFontSize_setsTo16() {
        sut.setFontSize(28)

        sut.resetFontSize()

        XCTAssertEqual(sut.fontSize, 16)
    }

    func test_increaseFontSize_atMaximum_staysAt32() {
        sut.setFontSize(32)

        sut.increaseFontSize()

        XCTAssertEqual(sut.fontSize, 32)
    }

    func test_decreaseFontSize_atMinimum_staysAt10() {
        sut.setFontSize(10)

        sut.decreaseFontSize()

        XCTAssertEqual(sut.fontSize, 10)
    }


    func test_renderMarkdown_beforeThePageLoads_waitsForIt() {
        let (viewModel, bridge) = makeRecordingSUT()

        viewModel.renderMarkdown("Hello World")
        XCTAssertEqual(bridge.drawnContent, [])

        viewModel.rendererDidLoad()
        XCTAssertEqual(bridge.drawnContent, ["Hello World"])
    }

    func test_rendererDidLoad_setsRendererReady() {
        sut.rendererDidLoad()

        XCTAssertTrue(sut.isRendererReady)
    }


    private func makeVM(
        systemIsDark: Bool,
        changes: AnyPublisher<Bool, Never> = Empty<Bool, Never>().eraseToAnyPublisher()
    ) -> RenderViewModel {
        RenderViewModel(settings: defaults, systemIsDark: systemIsDark, systemAppearanceChanges: changes)
    }


    func test_initialThemeScriptSource_nord() throws {
        let nord = try XCTUnwrap(MarkdownTheme.withId("nord"))
        XCTAssertEqual(
            RenderViewModel.initialThemeScriptSource(for: nord),
            "window.QuikanInitialTheme = { css: 'nord', isDark: true };"
        )
    }

    func test_setTheme_replacesInitialThemeUserScript() throws {
        let wv = WKWebView()
        sut.webView = wv

        sut.setTheme(try XCTUnwrap(MarkdownTheme.withId("nord")))
        sut.setTheme(try XCTUnwrap(MarkdownTheme.withId("dracula")))

        let scripts = wv.configuration.userContentController.userScripts
        XCTAssertEqual(scripts.count, 1)
        XCTAssertTrue(scripts[0].source.contains("'dracula'"))
        XCTAssertEqual(scripts[0].injectionTime, .atDocumentStart)
    }

    func test_needsRerenderForThemeChange() {
        XCTAssertTrue(RenderViewModel.needsRerenderForThemeChange(
            from: .githubLight, to: .githubDark, hasDiagrams: true, isRenderInFlight: false))
        XCTAssertTrue(RenderViewModel.needsRerenderForThemeChange(
            from: .githubDark, to: .githubLight, hasDiagrams: false, isRenderInFlight: true))
        XCTAssertFalse(RenderViewModel.needsRerenderForThemeChange(
            from: .githubLight, to: .githubLight, hasDiagrams: true, isRenderInFlight: true))
        XCTAssertFalse(RenderViewModel.needsRerenderForThemeChange(
            from: .githubDark, to: .githubLight, hasDiagrams: false, isRenderInFlight: false))
    }

    func test_systemAppearanceFlip_withDiagramOnScreen_rendersAgainAfterTheme() throws {
        let (vm, bridge) = makeRecordingSUT()
        vm.rendererDidLoad()
        vm.renderMarkdown("```mermaid\ngraph TD; A-->B\n```")
        vm.noteRenderSucceeded(hasDiagrams: true)
        bridge.clear()

        vm.applySystemAppearance(isDark: true)

        let themeIndex = try XCTUnwrap(bridge.firstIndex { if case .setTheme = $0 { true } else { false } })
        let renderIndex = try XCTUnwrap(bridge.commands.lastIndex { if case .setContent = $0 { true } else { false } })
        XCTAssertGreaterThan(renderIndex, themeIndex)
    }

    func test_systemAppearanceFlip_withoutDiagram_doesNotRenderAgain() {
        let (vm, bridge) = makeRecordingSUT()
        vm.rendererDidLoad()
        vm.renderMarkdown("# Title")
        vm.noteRenderSucceeded(hasDiagrams: false)
        bridge.clear()

        vm.applySystemAppearance(isDark: true)

        XCTAssertTrue(bridge.contains { if case .setTheme = $0 { true } else { false } })
        XCTAssertFalse(!bridge.drawnContent.isEmpty)
    }

    func test_systemAppearanceFlip_wordMermaidWithoutDiagram_doesNotRenderAgain() {
        let (vm, bridge) = makeRecordingSUT()
        vm.rendererDidLoad()
        vm.renderMarkdown("Notes about `mermaid` and Mermaid syntax.")
        vm.noteRenderSucceeded(hasDiagrams: false)
        bridge.clear()

        vm.applySystemAppearance(isDark: true)

        XCTAssertFalse(!bridge.drawnContent.isEmpty)
    }

    /// Two edits in a row: the first render lands while the second is still in flight.
    func test_systemAppearanceFlip_afterOlderRenderLands_stillRendersAgain() {
        let (vm, bridge) = makeRecordingSUT()
        vm.rendererDidLoad()
        let first = "# Title"
        let second = "```mermaid\ngraph TD; A-->B\n```"
        vm.renderMarkdown(first)
        vm.renderMarkdown(second)
        vm.noteRenderSucceeded(hasDiagrams: false, revision: ReadingPosition.revision(of: first))
        bridge.clear()

        vm.applySystemAppearance(isDark: true)
        vm.noteRenderSucceeded(hasDiagrams: true, revision: ReadingPosition.revision(of: second))

        XCTAssertEqual(bridge.drawnContent, [second])
    }

    func test_systemAppearanceFlip_whileRenderInFlight_rendersAgain() {
        let (vm, bridge) = makeRecordingSUT()
        vm.rendererDidLoad()
        vm.renderMarkdown("# Title")
        vm.noteRenderSucceeded(hasDiagrams: false)
        vm.renderMarkdown("```mermaid\ngraph TD; A-->B\n```")
        bridge.clear()

        vm.applySystemAppearance(isDark: true)

        // The re-render is queued behind the in-flight render, not stacked on it.
        XCTAssertFalse(!bridge.drawnContent.isEmpty)

        vm.noteRenderSucceeded(hasDiagrams: true)

        XCTAssertTrue(!bridge.drawnContent.isEmpty)
    }

    func test_setTheme_sameAsResolvedTheme_stillPins() {
        let vm = makeVM(systemIsDark: true)
        XCTAssertEqual(vm.theme, .githubDark)

        vm.setTheme(.githubDark)
        vm.applySystemAppearance(isDark: false)

        XCTAssertEqual(vm.theme, .githubDark)
        XCTAssertEqual(vm.windowThemeOverride, .githubDark)
    }

    func test_init_followOn_darkSystem_usesDarkSlot() {
        defaults.set("nord", forKey: "darkThemeId")

        let vm = makeVM(systemIsDark: true)

        XCTAssertEqual(vm.theme.id, "nord")
    }

    func test_init_followOff_ignoresSystem() {
        defaults.set(false, forKey: "followSystemAppearance")
        defaults.set("solarized-light", forKey: "selectedThemeId")

        let vm = makeVM(systemIsDark: true)

        XCTAssertEqual(vm.theme.id, "solarized-light")
    }

    func test_applySystemAppearance_followOn_switchesSlot() {
        defaults.set(true, forKey: "followSystemAppearance")
        defaults.set("solarized-light", forKey: "lightThemeId")
        defaults.set("dracula", forKey: "darkThemeId")
        let vm = makeVM(systemIsDark: false)
        XCTAssertEqual(vm.theme.id, "solarized-light")

        vm.applySystemAppearance(isDark: true)
        XCTAssertEqual(vm.theme.id, "dracula")

        vm.applySystemAppearance(isDark: false)
        XCTAssertEqual(vm.theme.id, "solarized-light")
    }

    func test_applySystemAppearance_followOff_keepsFixedTheme() {
        defaults.set(false, forKey: "followSystemAppearance")
        defaults.set("solarized-light", forKey: "selectedThemeId")
        let vm = makeVM(systemIsDark: false)

        vm.applySystemAppearance(isDark: true)

        XCTAssertEqual(vm.theme.id, "solarized-light")
    }

    func test_systemAppearancePublisher_appliesChange() {
        let subject = PassthroughSubject<Bool, Never>()
        let vm = makeVM(systemIsDark: false, changes: subject.eraseToAnyPublisher())

        subject.send(true)

        let applied = XCTNSPredicateExpectation(
            predicate: NSPredicate { _, _ in vm.theme.isDark },
            object: nil
        )
        wait(for: [applied], timeout: 2)
    }

    func test_setTheme_pinsWindow_ignoresAppearanceChange() {
        let vm = makeVM(systemIsDark: false)

        vm.setTheme(.githubLight)
        vm.applySystemAppearance(isDark: true)

        XCTAssertEqual(vm.theme, .githubLight)
    }

    func test_setTheme_pinsWindow_ignoresPreviewThemeChanged() {
        let vm = makeVM(systemIsDark: false)
        // Follows the settings, so it shows that the notification has arrived.
        let following = makeVM(systemIsDark: false)
        vm.setTheme(.githubLight)

        defaults.set("solarized-light", forKey: "lightThemeId")
        NotificationCenter.default.post(name: .previewThemeChanged, object: nil)
        wait(for: [XCTNSPredicateExpectation(
            predicate: NSPredicate { _, _ in following.theme.id == "solarized-light" }, object: nil
        )], timeout: 2)

        XCTAssertEqual(vm.theme, .githubLight)
    }

    func test_useSettingsTheme_afterAppearanceChangedWhilePinned_usesCurrentAppearance() throws {
        defaults.set(true, forKey: "followSystemAppearance")
        defaults.set("dracula", forKey: "darkThemeId")
        let vm = makeVM(systemIsDark: false)

        try vm.setTheme(XCTUnwrap(MarkdownTheme.withId("solarized-light")))
        vm.applySystemAppearance(isDark: true)
        XCTAssertEqual(vm.theme.id, "solarized-light")

        vm.useSettingsTheme()

        XCTAssertEqual(vm.theme.id, "dracula")
        XCTAssertNil(vm.windowThemeOverride)
    }

    func test_previewThemeChanged_followTurnedOn_appliesSlotForCurrentAppearance() {
        defaults.set(false, forKey: "followSystemAppearance")
        defaults.set("github-light", forKey: "selectedThemeId")
        let vm = makeVM(systemIsDark: true)
        XCTAssertEqual(vm.theme, .githubLight)

        defaults.set(true, forKey: "followSystemAppearance")
        defaults.set("dracula", forKey: "darkThemeId")
        NotificationCenter.default.post(name: .previewThemeChanged, object: nil)

        let applied = XCTNSPredicateExpectation(
            predicate: NSPredicate { _, _ in vm.theme.id == "dracula" },
            object: nil
        )
        wait(for: [applied], timeout: 2)
    }


    /// A crash caused from outside — the process being killed, a system memory
    /// kill — is followed by a successful render, which clears the counter. The
    /// guard must stay out of the way there.
    func test_rendererDidFail_withSuccessfulRenderInBetween_neverTripsTheGuard() {
        let start = ContinuousClock.now

        for step in 1 ... 5 {
            let shouldReload = sut.rendererDidFail(now: start + .seconds(Double(step) * 2.5))
            sut.noteRenderSucceeded()

            XCTAssertTrue(shouldReload)
            XCTAssertNil(sut.renderFailureMessage)
            XCTAssertFalse(sut.isPreviewInterrupted)
        }
    }

    /// When the content itself is what kills the renderer, no render ever
    /// completes, so the failures accumulate and the guard has to stop the loop.
    func test_rendererDidFail_repeatedlyWithoutSuccess_stopsReloadingContent() {
        let start = ContinuousClock.now

        for step in 1 ... 3 {
            let shouldReload = sut.rendererDidFail(now: start + .seconds(Double(step) * 0.5))

            XCTAssertTrue(shouldReload)
            XCTAssertNil(sut.renderFailureMessage)
        }

        let reloadsOnceMore = sut.rendererDidFail(now: start + .seconds(2))

        // Reloads a final time, but empty, and explains why
        XCTAssertTrue(reloadsOnceMore)
        XCTAssertNotNil(sut.renderFailureMessage)

        // Beyond that it stops reloading altogether
        let keepsReloading = sut.rendererDidFail(now: start + .seconds(2.5))

        XCTAssertFalse(keepsReloading)
    }

    func test_rendererDidFail_failuresFurtherApartThanTheWindow_doNotAccumulate() {
        let start = ContinuousClock.now

        sut.rendererDidFail(now: start)
        sut.rendererDidFail(now: start + .seconds(30))
        sut.rendererDidFail(now: start + .seconds(60))

        XCTAssertNil(sut.renderFailureMessage)
    }

    func test_noteRenderSucceeded_afterTheGuardTripped_clearsTheMessage() {
        let start = ContinuousClock.now
        for step in 1 ... 4 {
            sut.rendererDidFail(now: start + .seconds(Double(step) * 0.5))
        }
        XCTAssertNotNil(sut.renderFailureMessage)

        XCTAssertTrue(sut.isPreviewInterrupted)

        sut.noteRenderSucceeded()

        XCTAssertNil(sut.renderFailureMessage)
        XCTAssertFalse(sut.isPreviewInterrupted)
    }

    /// The reset the guard announces must be real: the reload that follows it
    /// may not draw the content that kept crashing, or the loop starts again.
    func test_rendererDidFail_guardTripped_leavesNothingToRestore() {
        // A ready renderer showing content
        let start = ContinuousClock.now
        sut.rendererDidLoad()
        sut.renderMarkdown("# content that crashes the renderer")

        for step in 1 ... 4 {
            sut.rendererDidFail(now: start + .seconds(Double(step) * 0.5))
        }

        XCTAssertNotNil(sut.renderFailureMessage)
        XCTAssertNil(sut.lastRenderedMarkdown)
    }

    func test_rendererDidFail_belowTheThreshold_restoresTheContent() {
        sut.rendererDidLoad()
        sut.renderMarkdown("# hello")

        sut.rendererDidFail(now: .now)

        XCTAssertEqual(sut.lastRenderedMarkdown, "# hello")
    }

    func test_renderMarkdown_afterTheGuardTripped_restoresTheNewContent() {
        let start = ContinuousClock.now
        sut.rendererDidLoad()
        sut.renderMarkdown("# content that crashes the renderer")
        for step in 1 ... 4 {
            sut.rendererDidFail(now: start + .seconds(Double(step) * 0.5))
        }

        sut.renderMarkdown("# fixed content")

        XCTAssertEqual(sut.lastRenderedMarkdown, "# fixed content")
    }


    /// Drives the guard past its last reload: four failures reset the preview,
    /// the fifth inside the window stops reloading altogether.
    private func haltRecovery(from start: ContinuousClock.Instant) {
        for step in 1 ... 5 {
            sut.rendererDidFail(now: start + .seconds(Double(step) * 0.5))
        }
    }

    /// Once the guard has stopped, new content is the user trying again. It
    /// reloads the renderer once, however many edits follow before the reload
    /// finishes, and the latest one is what gets drawn.
    func test_renderMarkdown_afterRecoveryHalted_reloadsTheRendererOnce() {
        haltRecovery(from: .now)
        var reloads = 0
        sut.reloadRenderer = { reloads += 1; return true }

        sut.renderMarkdown("# a")
        sut.renderMarkdown("# ab")
        sut.renderMarkdown("# abc")

        XCTAssertEqual(reloads, 1)
        XCTAssertFalse(sut.isRecoveryHalted)
        XCTAssertEqual(sut.lastRenderedMarkdown, "# abc")
        XCTAssertNotNil(sut.renderFailureMessage)
    }

    /// A renderer that is loading — the first load, or a recovery in flight —
    /// is not stuck, and after the fourth failure the guard still reloads
    /// once. Neither may trigger a second load.
    func test_renderMarkdown_whileNotHalted_neverReloadsTheRenderer() {
        let start = ContinuousClock.now
        var reloads = 0
        sut.reloadRenderer = { reloads += 1; return true }

        // Before the first load finishes
        sut.renderMarkdown("# first")
        // After the guard reset the preview, without giving up
        for step in 1 ... 4 {
            sut.rendererDidFail(now: start + .seconds(Double(step) * 0.5))
        }
        sut.renderMarkdown("# second")

        XCTAssertEqual(reloads, 0)
        XCTAssertFalse(sut.isRecoveryHalted)
    }

    /// A retry gets the same budget as any other content: if it keeps
    /// crashing the guard stops it again, and the next edit may retry again.
    func test_rendererDidFail_afterARetry_haltsAgainAfterTheSameBudget() {
        let start = ContinuousClock.now
        haltRecovery(from: start)
        var reloads = 0
        sut.reloadRenderer = { reloads += 1; return true }
        sut.renderMarkdown("# still crashing")
        sut.rendererDidLoad()  // the retried page loads, then the content crashes it
        let retry = start + .seconds(3)

        var results: [Bool] = []
        for step in 1 ... 5 {
            results.append(sut.rendererDidFail(now: retry + .seconds(Double(step) * 0.5)))
        }

        XCTAssertEqual(results, [true, true, true, true, false])
        XCTAssertTrue(sut.isRecoveryHalted)
        XCTAssertNil(sut.lastRenderedMarkdown)

        // The user tries again
        sut.renderMarkdown("# fixed")

        XCTAssertEqual(reloads, 2)
        XCTAssertEqual(sut.lastRenderedMarkdown, "# fixed")
    }

    /// Any page that finishes loading means the renderer is back, with a
    /// fresh budget: a crash right after must be reloaded, not counted as the
    /// sixth failure of the budget that was already used up.
    func test_rendererDidLoad_afterRecoveryHalted_clearsTheHaltWithAFreshBudget() {
        let start = ContinuousClock.now
        haltRecovery(from: start)
        XCTAssertTrue(sut.isRecoveryHalted)
        var reloads = 0
        sut.reloadRenderer = { reloads += 1; return true }

        sut.rendererDidLoad()
        sut.renderMarkdown("# drawn directly")
        let reloadsAfterCrash = sut.rendererDidFail(now: start + .seconds(3))

        XCTAssertEqual(reloads, 0)
        XCTAssertTrue(reloadsAfterCrash)
        XCTAssertFalse(sut.isRecoveryHalted)
    }

    /// With no renderer on screen nothing is reloaded, so the halt must stay
    /// for the next attempt to retry.
    func test_renderMarkdown_haltedWithoutARenderer_staysHalted() {
        haltRecovery(from: .now)
        var available = false
        var reloads = 0
        sut.reloadRenderer = { reloads += 1; return available }

        sut.renderMarkdown("# nowhere to draw")

        XCTAssertTrue(sut.isRecoveryHalted)

        // The renderer is back on screen
        available = true
        sut.renderMarkdown("# drawn")

        XCTAssertFalse(sut.isRecoveryHalted)
        XCTAssertEqual(reloads, 2)
    }


    func test_rendererDidFail_fourthFailureInTheWindow_interruptsThePreview() {
        let start = ContinuousClock.now
        for step in 1 ... 3 {
            sut.rendererDidFail(now: start + .seconds(Double(step) * 0.5))
            XCTAssertFalse(sut.isPreviewInterrupted)
        }

        sut.rendererDidFail(now: start + .seconds(2))

        XCTAssertTrue(sut.isPreviewInterrupted)
    }

    func test_rendererDidFail_belowTheThreshold_doesNotInterruptThePreview() {
        let start = ContinuousClock.now

        for step in 1 ... 3 {
            sut.rendererDidFail(now: start + .seconds(Double(step) * 0.5))
        }

        XCTAssertFalse(sut.isPreviewInterrupted)
    }

    /// The alert is shown once and dismissed; the preview is still showing the
    /// reset (or halted) renderer, so the interruption must outlive it.
    func test_isPreviewInterrupted_afterTheAlertIsDismissed_staysSet() {
        let start = ContinuousClock.now
        for step in 1 ... 4 {
            sut.rendererDidFail(now: start + .seconds(Double(step) * 0.5))
        }

        // Alert OK after the reset
        sut.renderFailureMessage = nil

        XCTAssertTrue(sut.isPreviewInterrupted)

        // Halt, alert OK again, then the empty page loads
        sut.rendererDidFail(now: start + .seconds(2.5))
        sut.renderFailureMessage = nil
        sut.rendererDidLoad()

        XCTAssertTrue(sut.isPreviewInterrupted)
    }

    /// The page that loads after a halt zeroes the budget and the alert has
    /// been dismissed, so the interruption is the only thing left to clear:
    /// a successful render must still clear it, or the banner stays forever.
    func test_noteRenderSucceeded_afterHaltLoadAndDismissedAlert_clearsTheInterruption() {
        haltRecovery(from: .now)
        sut.rendererDidLoad()
        sut.renderFailureMessage = nil
        XCTAssertTrue(sut.isPreviewInterrupted)

        sut.noteRenderSucceeded()

        XCTAssertFalse(sut.isPreviewInterrupted)
    }

    /// A failure after the window restarts the count, but the preview is
    /// still the reset one: nothing has rendered since.
    func test_rendererDidFail_afterTheWindowWhileInterrupted_staysInterrupted() {
        let start = ContinuousClock.now
        for step in 1 ... 4 {
            sut.rendererDidFail(now: start + .seconds(Double(step) * 0.5))
        }

        sut.rendererDidFail(now: start + .seconds(30))

        XCTAssertTrue(sut.isPreviewInterrupted)
    }

    /// Try Again after the reset gets a fresh budget: the next failures inside
    /// the window of the fourth are recovered from instead of halting.
    func test_retryRendering_afterTheReset_givesAFreshBudgetAndRestoresTheText() {
        let start = ContinuousClock.now
        sut.rendererDidLoad()
        sut.renderMarkdown("# content that crashes the renderer")
        for step in 1 ... 4 {
            sut.rendererDidFail(now: start + .seconds(Double(step) * 0.5))
        }
        var reloads = 0
        sut.reloadRenderer = { reloads += 1; return true }

        sut.retryRendering("# try again")

        XCTAssertEqual(reloads, 0)
        XCTAssertEqual(sut.lastRenderedMarkdown, "# try again")
        XCTAssertTrue(sut.isPreviewInterrupted)

        // It crashes again, inside the window of the fourth failure
        let retry = start + .seconds(3)
        var results: [Bool] = []
        for step in 1 ... 3 {
            results.append(sut.rendererDidFail(now: retry + .seconds(Double(step) * 0.5)))
        }

        XCTAssertEqual(results, [true, true, true])
        XCTAssertFalse(sut.isRecoveryHalted)
    }

    func test_retryRendering_whenHalted_reloadsOnceAndKeepsTheLatestText() {
        haltRecovery(from: .now)
        var reloads = 0
        sut.reloadRenderer = { reloads += 1; return true }

        sut.retryRendering("# a")
        sut.retryRendering("# ab")

        XCTAssertEqual(reloads, 1)
        XCTAssertFalse(sut.isRecoveryHalted)
        XCTAssertEqual(sut.lastRenderedMarkdown, "# ab")
        XCTAssertTrue(sut.isPreviewInterrupted)
    }

    func test_retryRendering_haltedWithoutARenderer_staysHaltedAndInterrupted() {
        haltRecovery(from: .now)

        // No reloadRenderer at all
        sut.retryRendering("# nowhere to draw")

        XCTAssertTrue(sut.isRecoveryHalted)
        XCTAssertTrue(sut.isPreviewInterrupted)

        // A renderer that cannot reload
        sut.reloadRenderer = { false }
        sut.retryRendering("# nowhere to draw")
        sut.retryRendering("# nowhere to draw")

        XCTAssertTrue(sut.isRecoveryHalted)
        XCTAssertTrue(sut.isPreviewInterrupted)
    }

    /// Mid crash-loop, before any reset, Try Again is not on screen; a call
    /// anyway must not hand the crashing content a fresh budget.
    func test_retryRendering_whenNotInterrupted_leavesTheBudgetAlone() {
        let start = ContinuousClock.now
        var reloads = 0
        sut.reloadRenderer = { reloads += 1; return true }
        for step in 1 ... 3 {
            sut.rendererDidFail(now: start + .seconds(Double(step) * 0.5))
        }

        sut.retryRendering("# not now")
        sut.rendererDidFail(now: start + .seconds(2))

        // The fourth failure still resets the preview
        XCTAssertNotNil(sut.renderFailureMessage)
        XCTAssertTrue(sut.isPreviewInterrupted)
        XCTAssertEqual(reloads, 0)
    }

    func test_rendererDidFail_resetAndHalt_callOnPreviewResetEachTime() {
        let start = ContinuousClock.now
        var resets = 0
        sut.onPreviewReset = { resets += 1 }

        for step in 1 ... 3 {
            sut.rendererDidFail(now: start + .seconds(Double(step) * 0.5))
        }

        XCTAssertEqual(resets, 0)

        sut.rendererDidFail(now: start + .seconds(2))

        XCTAssertEqual(resets, 1)

        sut.rendererDidFail(now: start + .seconds(2.5))

        XCTAssertEqual(resets, 2)
    }

    /// The user scenario end to end: halted, alert dismissed, Try Again
    /// reloads the renderer and the retried content renders.
    func test_retryRendering_haltedThenRenderSucceeds_clearsTheInterruption() {
        haltRecovery(from: .now)
        sut.renderFailureMessage = nil
        sut.reloadRenderer = { true }

        sut.retryRendering("# fixed")
        sut.rendererDidLoad()
        sut.noteRenderSucceeded()

        XCTAssertFalse(sut.isPreviewInterrupted)
        XCTAssertNil(sut.renderFailureMessage)
    }


    /// Off when nothing is stored; keeps documents written with \[ as a bracket escape displaying as before
    func test_mathBracketDelimiters_noSavedSetting_isOff() {
        XCTAssertFalse(sut.mathBracketDelimiters)
    }

    func test_mathBracketDelimiters_savedOn_isOn() {
        defaults.set(true, forKey: RenderViewModel.mathBracketDelimitersKey)

        XCTAssertTrue(sut.mathBracketDelimiters)
    }


    func test_previewFontSizeChanged_aboveMaximum_clampedTo32() {
        NotificationCenter.default.post(name: .previewFontSizeChanged, object: 100.0)

        let applied = XCTNSPredicateExpectation(
            predicate: NSPredicate { _, _ in self.sut.fontSize == 32 },
            object: nil
        )
        wait(for: [applied], timeout: 2)
    }

    func test_previewFontSizeChanged_belowMinimum_clampedTo10() {
        NotificationCenter.default.post(name: .previewFontSizeChanged, object: 5.0)

        let applied = XCTNSPredicateExpectation(
            predicate: NSPredicate { _, _ in self.sut.fontSize == 10 },
            object: nil
        )
        wait(for: [applied], timeout: 2)
    }

    func test_previewFontSizeChanged_nonNumberObject_keepsCurrentSize() {
        sut.setFontSize(18)
        var sizes: [Double] = []
        let token = sut.$fontSize.sink { sizes.append($0) }
        defer { token.cancel() }

        NotificationCenter.default.post(name: .previewFontSizeChanged, object: "20")
        // A number sent after it arrives after it.
        NotificationCenter.default.post(name: .previewFontSizeChanged, object: 24.0)
        wait(for: [XCTNSPredicateExpectation(
            predicate: NSPredicate { _, _ in self.sut.fontSize == 24 }, object: nil
        )], timeout: 2)

        XCTAssertEqual(sizes, [18, 24])
    }


    func test_setTheme_doesNotWriteSelectedThemeIdToSettings() throws {
        let key = "selectedThemeId"
        defaults.set("github-light", forKey: key)

        try sut.setTheme(XCTUnwrap(MarkdownTheme.all.first(where: { $0.id == "nord" })))

        XCTAssertEqual(sut.theme.id, "nord")
        XCTAssertEqual(defaults.string(forKey: key), "github-light")
    }


    func test_init_readsThemeAndFontSizeFromGivenSettings() {
        defaults.set("nord", forKey: "selectedThemeId")
        defaults.set(20.0, forKey: "fontSize")

        let vm = RenderViewModel(settings: defaults, systemIsDark: true, systemAppearanceChanges: Empty<Bool, Never>().eraseToAnyPublisher())

        XCTAssertEqual(vm.theme.id, "nord")
        XCTAssertEqual(vm.fontSize, 20)
    }

    func test_init_withoutSavedValues_usesDefaults() {
        XCTAssertEqual(sut.theme, .githubLight)
        XCTAssertEqual(sut.fontSize, 16)
        XCTAssertEqual(sut.pdfPageSize, .a4)
    }

    /// Passed by launch argument (-fontSize 20), it arrives as a string
    func test_init_fontSizeStoredAsString_isRead() {
        defaults.set("20", forKey: "fontSize")

        let vm = RenderViewModel(settings: defaults, systemIsDark: false, systemAppearanceChanges: Empty<Bool, Never>().eraseToAnyPublisher())

        XCTAssertEqual(vm.fontSize, 20)
    }

    /// double(forKey:) returns 0 for a value that cannot be read numerically; at 0pt the text disappears
    func test_init_unreadableFontSize_usesDefault() {
        defaults.set("abc", forKey: "fontSize")

        let vm = RenderViewModel(settings: defaults, systemIsDark: false, systemAppearanceChanges: Empty<Bool, Never>().eraseToAnyPublisher())

        XCTAssertEqual(vm.fontSize, 16)
    }

    func test_init_zeroFontSize_usesDefault() {
        defaults.set(0.0, forKey: "fontSize")

        let vm = RenderViewModel(settings: defaults, systemIsDark: false, systemAppearanceChanges: Empty<Bool, Never>().eraseToAnyPublisher())

        XCTAssertEqual(vm.fontSize, 16)
    }

    func test_init_fontSizeOutOfRange_clamped() {
        defaults.set(100.0, forKey: "fontSize")
        XCTAssertEqual(RenderViewModel(settings: defaults, systemIsDark: false, systemAppearanceChanges: Empty<Bool, Never>().eraseToAnyPublisher()).fontSize, 32)

        defaults.set(4.0, forKey: "fontSize")
        XCTAssertEqual(RenderViewModel(settings: defaults, systemIsDark: false, systemAppearanceChanges: Empty<Bool, Never>().eraseToAnyPublisher()).fontSize, 10)
    }

    /// Toolbar and ⌘+ changes act on that window only; they never spread to other windows sharing the store
    func test_setFontSize_doesNotChangeOtherWindowSharingSettings() {
        let other = RenderViewModel(settings: defaults, systemIsDark: false, systemAppearanceChanges: Empty<Bool, Never>().eraseToAnyPublisher())

        sut.setFontSize(20)
        RunLoop.main.run(until: Date().addingTimeInterval(0.2))

        XCTAssertEqual(sut.fontSize, 20)
        XCTAssertEqual(other.fontSize, 16)

        // Confirm a slider notification arrives under the same wait, so a false negative from a lost notification cannot pass
        NotificationCenter.default.post(name: .previewFontSizeChanged, object: 24.0)
        RunLoop.main.run(until: Date().addingTimeInterval(0.2))

        XCTAssertEqual(other.fontSize, 24)
    }

    func test_setFontSize_writesToGivenSettingsOnly() {
        let standardBefore = UserDefaults.standard.object(forKey: "fontSize") as? NSObject

        sut.setFontSize(23)

        XCTAssertEqual(defaults.double(forKey: "fontSize"), 23)
        XCTAssertEqual(UserDefaults.standard.object(forKey: "fontSize") as? NSObject, standardBefore)
    }

    func test_pdfPageSize_comesFromTheGivenSettings() {
        XCTAssertEqual(sut.pdfPageSize, .a4)

        defaults.set(PDFPageSize.letter.rawValue, forKey: RenderViewModel.pdfPageSizeKey)

        XCTAssertEqual(sut.pdfPageSize, .letter)
    }


    func test_search_clearsStatusUntilResultsArrive() {
        sut.search.search("old")
        sut.search.resultsChanged(SearchStatus(current: 2, total: 5))

        sut.search.search("new")

        XCTAssertNil(sut.search.status)

        sut.search.resultsChanged(SearchStatus(current: 1, total: 3))

        XCTAssertEqual(sut.search.status, SearchStatus(current: 1, total: 3))
    }

    /// A result arriving after the search closed (a re-render's re-count and the like) must not refresh the count.
    func test_clearSearch_ignoresLateResults() {
        sut.search.search("word")

        sut.search.clear()
        sut.search.resultsChanged(SearchStatus(current: 1, total: 1))

        XCTAssertNil(sut.search.status)
    }

    func test_search_emptyQuery_clearsStatus() {
        sut.search.search("word")
        sut.search.resultsChanged(SearchStatus(current: 1, total: 4))

        sut.search.search("")

        XCTAssertNil(sut.search.status)
    }


    func test_searchAsTyped_waitsBeforeSearching() async throws {
        sut.search.search("old")
        sut.search.resultsChanged(SearchStatus(current: 2, total: 5))

        sut.search.searchAsTyped("n", delay: .milliseconds(50))
        sut.search.searchAsTyped("ne", delay: .milliseconds(50))
        sut.search.searchAsTyped("new", delay: .milliseconds(50))

        XCTAssertEqual(sut.search.status, SearchStatus(current: 2, total: 5))
        XCTAssertEqual(sut.search.pendingQuery, "new")

        try await Task.sleep(for: .milliseconds(300))

        XCTAssertNil(sut.search.pendingQuery)
        XCTAssertNil(sut.search.status)
    }

    /// Return or an arrow right after typing searches that query without waiting.
    func test_findNext_afterTyping_searchesImmediately() {
        sut.search.search("old")
        sut.search.resultsChanged(SearchStatus(current: 2, total: 5))
        sut.search.searchAsTyped("new", delay: .seconds(10))

        sut.search.findNext()

        XCTAssertNil(sut.search.pendingQuery)
        XCTAssertNil(sut.search.status)
    }

    func test_searchAsTyped_empty_clearsImmediately() {
        sut.search.search("word")
        sut.search.resultsChanged(SearchStatus(current: 1, total: 4))
        sut.search.searchAsTyped("words", delay: .seconds(10))

        sut.search.searchAsTyped("")

        XCTAssertNil(sut.search.pendingQuery)
        XCTAssertNil(sut.search.status)
    }

    func test_clearSearch_cancelsPendingSearch() async throws {
        sut.search.searchAsTyped("word", delay: .milliseconds(50))

        sut.search.clear()
        try await Task.sleep(for: .milliseconds(300))
        sut.search.resultsChanged(SearchStatus(current: 1, total: 1))

        XCTAssertNil(sut.search.pendingQuery)
        XCTAssertNil(sut.search.status)
    }

    func test_rendererDidLoad_whileTyping_searchesThePendingQuery() {
        sut.search.search("old")
        sut.search.searchAsTyped("new", delay: .seconds(10))

        sut.rendererDidLoad()

        XCTAssertEqual(sut.search.query, "new")
        XCTAssertNil(sut.search.pendingQuery)
    }
}

@MainActor
final class ReadingHistoryTopTests: XCTestCase {
    func test_returningToTheTopForgetsTheOlderPlace() throws {
        let settings = try makeDefaults()
        let history = ReadingHistory(settings: settings)
        history.setDocument(URL(fileURLWithPath: "/tmp/a.md"))
        history.cancelPendingRestore()
        let revision = Data([1])

        history.save(try XCTUnwrap(ReadingPosition(["anchors": [Any](), "ratio": 0.3])), revision: revision)
        history.save(try XCTUnwrap(ReadingPosition(["anchors": [Any](), "ratio": 0.0])), revision: revision)

        XCTAssertEqual(settings.array(forKey: "readingPositions")?.count, 0)
    }
}

/// Move To and Save As keep the text but change where its pictures are.
@MainActor
final class MovedDocumentImagesTests: XCTestCase {
    func test_sameTextInAnotherFolder_showsThatFoldersPicture() async throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("MovedDocumentImagesTests-\(UUID().uuidString)")
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        func folder(_ name: String, pictureWidth: Int) throws -> URL {
            let folder = root.appendingPathComponent(name, isDirectory: true)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try #"<svg xmlns="http://www.w3.org/2000/svg" width="\#(pictureWidth)" height="5"/>"#
                .write(to: folder.appendingPathComponent("pic.svg"), atomically: true, encoding: .utf8)
            return folder
        }
        let first = try folder("a", pictureWidth: 10)
        let second = try folder("b", pictureWidth: 20)

        let renderVM = RenderViewModel()
        let window = NSWindow(contentRect: NSRect(x: 80, y: 80, width: 700, height: 500),
                              styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: WebRendererView(renderVM: renderVM, sidebarVM: SidebarViewModel()))
        window.orderFront(nil)
        defer { window.close() }
        func width() async -> Int {
            let value = try? await renderVM.webView?.callAsyncJavaScript(
                "return document.querySelector('#content img')?.naturalWidth || 0;", contentWorld: .page)
            return (value as? NSNumber)?.intValue ?? 0
        }
        func wait(for expected: Int) async throws {
            for _ in 0..<100 {
                if await width() == expected { return }
                try await Task.sleep(for: .milliseconds(50))
            }
        }
        for _ in 0..<100 where !renderVM.isRendererReady { try await Task.sleep(for: .milliseconds(50)) }

        renderVM.show("hello\n\n![p](pic.svg)\n", folder: first)
        try await wait(for: 10)
        let before = await width()
        XCTAssertEqual(before, 10)
        renderVM.show("hello\n\n![p](pic.svg)\n", folder: second)
        try await wait(for: 20)

        let after = await width()
        XCTAssertEqual(after, 20)
    }
}
