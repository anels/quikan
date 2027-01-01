import XCTest
@testable import Quikan

/// The folder remembered with each document, and the recent folders.
final class FolderStoreTests: XCTestCase {
    private var defaults: UserDefaults!
    private var root: URL!

    override func setUpWithError() throws {
        try super.setUpWithError()
        defaults = try makeDefaults()
        root = try makeTemporaryDirectory()
    }

    private func makeFolder(_ name: String) throws -> URL {
        let url = root.appendingPathComponent(name, isDirectory: true)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    private func assertSame(_ found: URL?, _ expected: URL, line: UInt = #line) {
        XCTAssertEqual(found.map(DocumentWindowRegistry.key(for:)), DocumentWindowRegistry.key(for: expected), line: line)
    }

    func test_folder_comesBackWithItsDocumentAtTheNextLaunch() throws {
        let (a, b, notes) = (try makeFile("a.md", in: root), try makeFile("b.md", in: root), try makeFolder("notes"))
        let store = OpenDocumentStore(defaults: defaults)
        store.add(url: a)
        store.add(url: b)
        store.setFolder(notes, for: a)

        let next = OpenDocumentStore(defaults: defaults)
        assertSame(next.folder(for: a), notes)
        XCTAssertNil(next.folder(for: b))
        XCTAssertEqual(next.claimLaunchURLs().count, 2, "older versions read the same list")
    }

    func test_folder_closed_isForgotten() throws {
        let (a, notes) = (try makeFile("a.md", in: root), try makeFolder("notes"))
        let store = OpenDocumentStore(defaults: defaults)
        store.add(url: a)
        store.setFolder(notes, for: a)
        store.setFolder(nil, for: a)

        XCTAssertNil(store.folder(for: a))
    }

    func test_folder_goesWithItsDocument() throws {
        let (a, b, notes) = (try makeFile("a.md", in: root), try makeFile("b.md", in: root), try makeFolder("notes"))
        let store = OpenDocumentStore(defaults: defaults)
        store.add(url: a)
        store.add(url: b)
        store.setFolder(notes, for: a)
        store.remove(url: a)
        store.add(url: a)

        XCTAssertNil(store.folder(for: a))
    }

    func test_folder_ofTheLastDocument_isKeptWithIt() throws {
        let (a, notes) = (try makeFile("a.md", in: root), try makeFolder("notes"))
        let store = OpenDocumentStore(defaults: defaults)
        store.add(url: a)
        store.setFolder(notes, for: a)
        store.remove(url: a)

        assertSame(OpenDocumentStore(defaults: defaults).folder(for: a), notes)
    }

    func test_folder_isFollowedThroughARename() throws {
        let (a, notes) = (try makeFile("a.md", in: root), try makeFolder("notes"))
        let store = OpenDocumentStore(defaults: defaults)
        store.add(url: a)
        store.setFolder(notes, for: a)
        let renamed = root.appendingPathComponent("renamed", isDirectory: true)
        try FileManager.default.moveItem(at: notes, to: renamed)

        assertSame(store.folder(for: a), renamed)
    }

    /// The folder that holds the document, and the document itself.
    func test_folder_isFoundWhenItsDocumentWasRenamed() throws {
        let notes = try makeFolder("notes")
        let a = try makeFile("notes/a.md", in: root)
        let store = OpenDocumentStore(defaults: defaults)
        store.add(url: a)
        store.setFolder(notes, for: a)
        let renamed = root.appendingPathComponent("renamed", isDirectory: true)
        try FileManager.default.moveItem(at: notes, to: renamed)

        let next = OpenDocumentStore(defaults: defaults)
        let restored = try XCTUnwrap(next.claimLaunchURLs().first)
        XCTAssertEqual(restored.deletingLastPathComponent().lastPathComponent, "renamed")
        assertSame(next.folder(for: restored), renamed)

        let b = renamed.appendingPathComponent("b.md")
        try FileManager.default.moveItem(at: restored, to: b)
        assertSame(OpenDocumentStore(defaults: defaults).folder(for: b), renamed)
    }

    /// The window opened without it, which is not the reader closing it.
    func test_folder_thatIsAway_isKeptForWhenItIsBack() throws {
        let (a, notes) = (try makeFile("a.md", in: root), try makeFolder("notes"))
        let store = OpenDocumentStore(defaults: defaults)
        store.add(url: a)
        store.setFolder(notes, for: a)
        try FileManager.default.removeItem(at: notes)

        store.setFolder(nil, for: a)
        XCTAssertNil(store.folder(for: a))

        _ = try makeFolder("notes")
        assertSame(store.folder(for: a), notes)
    }

    func test_folder_thatIsGone_isNotOpened() throws {
        let (a, notes) = (try makeFile("a.md", in: root), try makeFolder("notes"))
        let store = OpenDocumentStore(defaults: defaults)
        store.add(url: a)
        store.setFolder(notes, for: a)
        try FileManager.default.removeItem(at: notes)

        XCTAssertNil(store.folder(for: a))
    }

    func test_forgetEarlierSessions_forgetsTheFolders() throws {
        let (a, notes) = (try makeFile("a.md", in: root), try makeFolder("notes"))
        let store = OpenDocumentStore(defaults: defaults)
        store.add(url: a)
        store.setFolder(notes, for: a)

        OpenDocumentStore(defaults: defaults).forgetEarlierSessions()

        XCTAssertNil(OpenDocumentStore(defaults: defaults).folder(for: a))
    }

    // MARK: - Recent folders

    @MainActor
    func test_recentFolders_latestFirstWithoutRepeats() throws {
        let sut = RecentFolders(defaults: defaults)
        for name in ["a", "b", "a"] { sut.note(try makeFolder(name)) }

        XCTAssertEqual(sut.urls.map(\.lastPathComponent), ["a", "b"])
        XCTAssertEqual(RecentFolders(defaults: defaults).urls.map(\.lastPathComponent), ["a", "b"])
    }

    @MainActor
    func test_recentFolders_keepsTen() throws {
        let sut = RecentFolders(defaults: defaults)
        for number in 1...12 { sut.note(try makeFolder("\(number)")) }

        XCTAssertEqual(sut.urls.map(\.lastPathComponent), (3...12).reversed().map(String.init))
    }

    @MainActor
    func test_recentFolders_followARenameWhenTheAppComesBack() throws {
        let center = NotificationCenter()
        let sut = RecentFolders(defaults: defaults, notificationCenter: center)
        let notes = try makeFolder("notes")
        sut.note(notes)
        try FileManager.default.moveItem(at: notes, to: root.appendingPathComponent("renamed", isDirectory: true))

        center.post(name: NSApplication.didBecomeActiveNotification, object: nil)

        XCTAssertEqual(sut.urls.map(\.lastPathComponent), ["renamed"])
    }

    @MainActor
    func test_recentFolders_clear() throws {
        let sut = RecentFolders(defaults: defaults)
        sut.note(try makeFolder("a"))
        sut.clear()

        XCTAssertEqual(sut.urls, [])
        XCTAssertEqual(RecentFolders(defaults: defaults).urls, [])
    }
}

/// A window with a folder: opening its files in place.
@MainActor
final class DocumentSessionFolderTests: XCTestCase {
    private var root: URL!
    private var sut: DocumentSession!

    override func setUp() async throws {
        try await super.setUp()
        DocumentSession.defaults = try makeDefaults()
        root = try makeTemporaryDirectory()
        for name in ["a.md", "b.md", "notes/c.md"] { try write(name, "# \(name)") }
        sut = DocumentSession()
        sut.windowWidth = 1000
    }

    override func tearDown() async throws {
        sut = nil
        DocumentSession.defaults = .standard
        try await super.tearDown()
    }

    @discardableResult
    private func write(_ name: String, _ text: String) throws -> URL {
        let url = root.appendingPathComponent(name)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try text.write(to: url, atomically: true, encoding: .utf8)
        return url
    }

    func test_openFolder_showsTheFilesTab() async {
        XCTAssertFalse(sut.commandState.hasFolder)
        XCTAssertFalse(sut.isSidebarVisible)

        sut.openFolder(root)
        await sut.folder.settled()

        XCTAssertTrue(sut.commandState.hasFolder)
        XCTAssertTrue(sut.isSidebarVisible)
        XCTAssertEqual(sut.sidebarTab, .files)
        XCTAssertFalse(sut.isOutlineVisible, "digit keys would jump in the document")

        sut.sidebarTab = .outline
        XCTAssertTrue(sut.isOutlineVisible)
    }

    /// A recent folder can be gone by the time it is chosen.
    func test_openFolder_thatIsGone_keepsTheOneThatIsOpen() {
        sut.openFolder(root)

        sut.openFolder(root.appendingPathComponent("gone", isDirectory: true))

        XCTAssertNotNil(sut.folder.errorMessage)
        XCTAssertEqual(sut.folder.index, FolderIndex(root: root.standardizedFileURL))
    }

    func test_openFolder_isRememberedWithTheDocument() async throws {
        sut.openFolder(root)
        sut.openFromFolder("a.md")
        let url = try XCTUnwrap(sut.document.fileURL)
        let remembered = { OpenDocumentStore.shared.folder(for: url).map(DocumentWindowRegistry.key(for:)) }
        for _ in 0..<100 where remembered() == nil { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(remembered(), DocumentWindowRegistry.key(for: root))

        sut.perform(.closeFolder)
        for _ in 0..<100 where remembered() != nil { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertNil(remembered())
    }

    /// The session of a closed window can live on for a while.
    func test_lookups_findOnlyWindowsThatAreOpen() throws {
        sut.openFolder(root)
        sut.openFromFolder("a.md")
        let url = try XCTUnwrap(sut.document.fileURL)
        let window = NSWindow()
        window.isReleasedWhenClosed = false
        sut.window = window
        XCTAssertNil(DocumentSession.window(showing: root))
        XCTAssertNil(DocumentSession.session(showing: url))

        DocumentWindowRegistry.shared.register(window: window, url: url)
        defer { DocumentWindowRegistry.shared.register(window: window, url: nil) }
        XCTAssertTrue(DocumentSession.window(showing: root) === window)
        XCTAssertTrue(DocumentSession.session(showing: url) === sut)
    }

    func test_closeFolder_goesBackToTheOutline() {
        sut.openFolder(root)
        sut.perform(.closeFolder)

        XCTAssertFalse(sut.commandState.hasFolder)
        XCTAssertEqual(sut.sidebarTab, .outline)
    }

    func test_openFromFolder_replacesTheDocumentInTheWindow() async throws {
        sut.openFolder(root)
        sut.openFromFolder("a.md")
        XCTAssertEqual(sut.document.text, "# a.md")
        XCTAssertEqual(sut.pathInFolder, "a.md")

        sut.openFromFolder("notes/c.md")

        XCTAssertEqual(sut.document.text, "# notes/c.md")
        XCTAssertEqual(sut.pathInFolder, "notes/c.md")
        XCTAssertEqual(sut.renderer.lastRenderedMarkdown, "# notes/c.md")
        XCTAssertTrue(sut.commandState.hasFolder)
    }

    func test_openFromFolder_opensTheNewTargetOfARetargetedLink() throws {
        let link = root.appendingPathComponent("link.md")
        let first = root.appendingPathComponent("a.md")
        let second = root.appendingPathComponent("b.md")
        let files = FileManager.default
        try files.createSymbolicLink(at: link, withDestinationURL: first)
        sut.openFolder(root)
        XCTAssertTrue(sut.document.load(url: link))

        try files.removeItem(at: link)
        try files.createSymbolicLink(at: link, withDestinationURL: second)
        sut.openFromFolder("b.md")

        XCTAssertEqual(sut.document.fileURL?.lastPathComponent, "b.md")
        XCTAssertEqual(sut.document.text, try String(contentsOf: second, encoding: .utf8))
    }

    func test_openFromFolder_theFileOnScreen_keepsItsEdits() {
        sut.openFolder(root)
        sut.openFromFolder("a.md")
        sut.document.updateText("# edited")

        sut.openFromFolder("a.md")

        XCTAssertEqual(sut.document.text, "# edited")
        XCTAssertTrue(sut.document.isDirty)
    }

    func test_saveRefreshesCountsAndExcerptsInEverySearchingWindow() async throws {
        try write("a.md", "Tripod Tripod Tripod")
        try write("b.md", "Tripod Tripod Tripod")
        let other = DocumentSession()
        let sessions = [try XCTUnwrap(sut), other]
        for session in sessions {
            session.openFolder(root)
            session.perform(.findInFolder)
            session.folderSearch.query = "Tripod"
        }
        sut.openFromFolder("a.md")
        sut.document.updateText("Tripod Lens Tripod")
        for session in sessions {
            await session.folderSearch.settled()
            XCTAssertEqual(session.folderSearch.hitCount, 6)
        }
        sut.perform(.save)
        XCTAssertFalse(sut.document.isDirty)
        XCTAssertTrue(sut.folderSearch.isSearching)
        XCTAssertEqual(sut.folderSearch.results.count, 2, "keep the list in place during refresh")
        for session in sessions {
            let search = session.folderSearch
            await search.settled()
            XCTAssertEqual(search.query, "Tripod")
            XCTAssertEqual(search.hitCount, 5)
            let row = try XCTUnwrap(search.results.first { $0.path == "a.md" }?.hits.first)
            XCTAssertEqual(row.matchCount, 2)
            XCTAssertEqual(row.after, " Lens Tripod")
        }
        sut.folderSearch.query = "Lens"
        sut.document.updateText("Tripod Tripod")
        sut.perform(.save)
        await sut.folderSearch.settled()
        XCTAssertTrue(sut.folderSearch.results.isEmpty)
        XCTAssertFalse(sut.folderSearch.isSearching)
    }

    func test_findInFolder_showsTheSearchTab() {
        sut.perform(.findInFolder)
        XCTAssertEqual(sut.sidebarTab, .outline, "there is no folder to search")

        sut.openFolder(root)
        sut.perform(.findInFolder)

        XCTAssertEqual(sut.sidebarTab, .search)
        XCTAssertTrue(sut.isSidebarVisible)
        XCTAssertTrue(sut.folderSearch.wantsFocus)
    }

    func test_openQuickly_opensWithoutAFolderAndGoesWithIt() {
        sut.perform(.openQuickly)
        XCTAssertEqual(sut.palette, .files, "it says that a folder is needed")

        sut.openFolder(root)
        XCTAssertEqual(sut.palette, .files)

        sut.perform(.closeFolder)
        XCTAssertNil(sut.palette)
    }

    func test_openFromFolder_aLineOfTheFileOnScreen_movesBothPanes() {
        sut.openFolder(root)
        sut.openFromFolder("a.md")
        sut.renderer.noteRenderSucceeded(revision: ReadingPosition.revision(of: sut.document.text))
        sut.document.updateText("# edited")
        var shown: Double?
        sut.renderer.onPreviewScroll = { shown = $0 }

        sut.openFromFolder("a.md", line: 3)

        XCTAssertEqual(shown, 2, "the editor counts from 0")
        XCTAssertEqual(sut.document.text, "# edited")
    }

    func test_openFromFolder_keepsNavigationWhenFrontingAnEditedFile() throws {
        let other = DocumentSession()
        let window = NSWindow()
        window.isReleasedWhenClosed = false
        defer {
            DocumentWindowRegistry.shared.register(window: window, url: nil)
            window.close()
        }
        other.window = window
        other.windowWidth = 900
        other.startNewDocument()
        let url = root.appendingPathComponent("notes/c.md")
        XCTAssertTrue(other.document.load(url: url))
        other.document.updateText("Unsaved")
        DocumentWindowRegistry.shared.register(window: window, url: url)

        sut.openFolder(root)
        sut.openFromFolder("a.md")
        sut.folder.toggle("notes")
        sut.folder.filter = "c.md"
        sut.openFromFolder("notes/c.md")

        XCTAssertTrue(other.isSidebarVisible)
        XCTAssertEqual(other.sidebarTab, .files)
        XCTAssertEqual(other.folder.filter, "c.md")
        XCTAssertTrue(other.folder.expanded.contains("notes"))
        XCTAssertEqual(other.pathInFolder, "notes/c.md")
        XCTAssertEqual(other.document.text, "Unsaved")
        XCTAssertTrue(other.document.isDirty)
        XCTAssertEqual(sut.pathInFolder, "a.md")

        sut.perform(.findInFolder)
        sut.folderSearch.query = "notes"
        sut.openFromFolder("notes/c.md", line: 1)
        XCTAssertEqual(other.sidebarTab, .search)
        XCTAssertEqual(other.folderSearch.query, "notes")
        XCTAssertEqual(other.search.text, "notes")
        XCTAssertFalse(other.search.isVisible)
    }

    func test_folderNavigationDoesNotReplaceADifferentWorkspace() throws {
        let other = DocumentSession()
        let otherRoot = root.appendingPathComponent("notes")
        other.openFolder(otherRoot)
        other.folder.filter = "stay"
        sut.openFolder(root)
        other.showFolderNavigation(from: sut)
        XCTAssertEqual(other.folder.index, FolderIndex(root: otherRoot))
        XCTAssertEqual(other.folder.filter, "stay")
    }

    func test_openFromFolder_inANewTab_leavesTheWindowAlone() throws {
        sut.openFolder(root)
        sut.openFromFolder("a.md")
        var posted: [URL] = []
        let token = NotificationCenter.default.addObserver(forName: .openLocalDocument, object: nil, queue: nil) {
            if let url = $0.object as? URL { posted.append(url) }
        }
        defer { NotificationCenter.default.removeObserver(token) }

        sut.openFromFolder("b.md", inNewTab: true)

        XCTAssertEqual(posted.map(\.lastPathComponent), ["b.md"])
        XCTAssertEqual(sut.document.text, "# a.md")
    }

    func test_openFromFolder_aFileThatIsGone_saysSo() throws {
        sut.openFolder(root)
        sut.openFromFolder("a.md")
        try FileManager.default.removeItem(at: root.appendingPathComponent("b.md"))

        sut.openFromFolder("b.md")

        XCTAssertNotNil(sut.folder.errorMessage)
        XCTAssertEqual(sut.document.text, "# a.md")
    }
}
