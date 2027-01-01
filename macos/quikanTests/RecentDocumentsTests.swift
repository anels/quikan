import Combine
import XCTest
@testable import Quikan

/// A fake that, like the real NSDocumentController, puts the newest first and merges duplicates into one entry.
@MainActor
private final class FakeRecentDocumentController: RecentDocumentControlling {
    var recentDocumentURLs: [URL] = []
    var clearCount = 0

    func noteNewRecentDocumentURL(_ url: URL) {
        recentDocumentURLs.removeAll { $0 == url }
        recentDocumentURLs.insert(url, at: 0)
    }

    func clearRecentDocuments(_: Any?) {
        clearCount += 1
        recentDocumentURLs = []
    }
}

@MainActor
final class RecentDocumentsTests: XCTestCase {
    private var controller: FakeRecentDocumentController!
    private var tempDir: URL!

    override func setUp() async throws {
        try await super.setUp()
        controller = FakeRecentDocumentController()
        tempDir = try makeTemporaryDirectory()
    }

    override func tearDown() async throws {
        controller = nil
        try await super.tearDown()
    }


    /// A link may lead to a heading; the file itself opens where it was left.
    func test_note_leavesOutTheHeadingALinkLedTo() throws {
        let file = try makeFile("a.md", in: tempDir)
        let sut = RecentDocuments(controller: controller)
        sut.note(url: try XCTUnwrap(URL(string: file.absoluteString + "#install")))
        XCTAssertEqual(sut.urls, [file])
    }

    func test_init_readsExistingEntries() {
        let a = URL(fileURLWithPath: "/tmp/a.md")
        controller.recentDocumentURLs = [a]

        let sut = RecentDocuments(controller: controller)

        XCTAssertEqual(sut.urls, [a])
    }

    func test_note_updatesListWithMostRecentFirst() {
        let sut = RecentDocuments(controller: controller)
        let a = URL(fileURLWithPath: "/tmp/a.md")
        let b = URL(fileURLWithPath: "/tmp/b.md")

        sut.note(url: a)
        sut.note(url: b)

        XCTAssertEqual(sut.urls, [b, a])
    }

    func test_note_publishesChange() {
        let sut = RecentDocuments(controller: controller)
        var changeCount = 0
        let cancellable = sut.objectWillChange.sink { changeCount += 1 }
        defer { cancellable.cancel() }

        sut.note(url: URL(fileURLWithPath: "/tmp/a.md"))

        XCTAssertEqual(changeCount, 1)
    }


    func test_clear_emptiesList() {
        let sut = RecentDocuments(controller: controller)
        sut.note(url: URL(fileURLWithPath: "/tmp/a.md"))

        sut.clear()

        XCTAssertEqual(controller.clearCount, 1)
        XCTAssertTrue(sut.urls.isEmpty)
    }


    func test_didBecomeActive_reloadsListChangedOutsideTheApp() {
        let center = NotificationCenter()
        let sut = RecentDocuments(controller: controller, notificationCenter: center)
        let a = URL(fileURLWithPath: "/tmp/a.md")
        controller.recentDocumentURLs = [a]

        center.post(name: NSApplication.didBecomeActiveNotification, object: nil)

        XCTAssertEqual(sut.urls, [a])
    }

    func test_didBecomeActive_withoutChange_doesNotPublish() {
        let center = NotificationCenter()
        controller.recentDocumentURLs = [URL(fileURLWithPath: "/tmp/a.md")]
        let sut = RecentDocuments(controller: controller, notificationCenter: center)
        var changeCount = 0
        let cancellable = sut.objectWillChange.sink { changeCount += 1 }
        defer { cancellable.cancel() }

        center.post(name: NSApplication.didBecomeActiveNotification, object: nil)

        XCTAssertEqual(changeCount, 0)
    }


    func test_menuTitles_uniqueNames_showFileNameOnly() {
        let urls = [
            URL(fileURLWithPath: "/tmp/docs/README.md"),
            URL(fileURLWithPath: "/tmp/notes/todo.md"),
        ]

        XCTAssertEqual(RecentDocuments.menuTitles(for: urls), ["README.md", "todo.md"])
    }

    func test_menuTitles_sameNameInDifferentFolders_appendParentFolderName() {
        let urls = [
            URL(fileURLWithPath: "/tmp/docs/README.md"),
            URL(fileURLWithPath: "/tmp/notes/todo.md"),
            URL(fileURLWithPath: "/tmp/app/README.md"),
        ]

        XCTAssertEqual(
            RecentDocuments.menuTitles(for: urls),
            ["README.md — docs", "todo.md", "README.md — app"]
        )
    }

    func test_welcomeOffersThreeRecentFilesWithDistinctNamesAndRespectsClear() throws {
        let urls = try ["Lake/a.md", "Ridge/a.md", "b.md", "c.md"].map { try makeFile($0, in: tempDir) }
        controller.recentDocumentURLs = urls
        let recent = RecentDocuments(controller: controller)
        XCTAssertEqual(recent.welcomeItems.map(\.url), Array(urls.prefix(3)))
        XCTAssertEqual(recent.welcomeItems.map(\.title), RecentDocuments.menuTitles(for: Array(urls.prefix(3))))
        let defaults = try makeDefaults()
        let document = DocumentViewModel(openDocumentStore: OpenDocumentStore(defaults: defaults),
                                         settings: defaults, recentDocuments: recent)
        document.open(url: recent.welcomeItems[1].url)
        XCTAssertEqual(document.fileURL, urls[1])
        recent.clear()
        XCTAssertTrue(recent.welcomeItems.isEmpty)
    }

    func test_menuTitles_empty() {
        XCTAssertEqual(RecentDocuments.menuTitles(for: []), [])
    }


    func test_documentLoad_notesURL() throws {
        let recent = RecentDocuments(controller: controller)
        let defaults = try makeDefaults()
        let documentVM = DocumentViewModel(
            openDocumentStore: OpenDocumentStore(defaults: defaults),
            settings: defaults,
            recentDocuments: recent
        )
        let url = try makeFile("a.md", in: tempDir)

        documentVM.load(url: url)

        XCTAssertEqual(recent.urls, [url])
    }

    func test_documentLoad_failure_doesNotNoteURL() throws {
        let recent = RecentDocuments(controller: controller)
        let defaults = try makeDefaults()
        let documentVM = DocumentViewModel(
            openDocumentStore: OpenDocumentStore(defaults: defaults),
            settings: defaults,
            recentDocuments: recent
        )

        documentVM.load(url: tempDir.appendingPathComponent("missing.md"))

        XCTAssertTrue(recent.urls.isEmpty)
        XCTAssertNotNil(documentVM.errorMessage)
    }
}
