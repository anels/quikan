import XCTest
@testable import Quikan

@MainActor
final class DocumentViewModelRestoreTests: XCTestCase {
    /// The stores for the restore list and settings; without the settings store, restore tests fail when the user has launch restore off
    var defaults: UserDefaults!
    var tempDir: URL!

    override func setUp() async throws {
        try await super.setUp()
        defaults = try makeDefaults()
        tempDir = try makeTemporaryDirectory()
    }

    private func makeRelaunchedViewModel(previouslyOpen urls: [URL]) -> DocumentViewModel {
        let previous = OpenDocumentStore(defaults: defaults)
        urls.forEach { previous.add(url: $0) }
        return DocumentViewModel(openDocumentStore: OpenDocumentStore(defaults: defaults), settings: defaults)
    }

    private func collectOpenInWindowURLs(_ body: () -> Void) -> [URL] {
        var received: [URL] = []
        let token = NotificationCenter.default.addObserver(
            forName: .openDocumentInWindow, object: nil, queue: nil
        ) { if let url = $0.object as? URL { received.append(url) } }
        defer { NotificationCenter.default.removeObserver(token) }
        body()
        return received
    }


    func test_load_recordsFileForNextLaunch() throws {
        let url = try makeFile("a.md", in: tempDir)
        let sut = DocumentViewModel(openDocumentStore: OpenDocumentStore(defaults: defaults), settings: defaults)

        sut.load(url: url)

        let next = OpenDocumentStore(defaults: defaults)
        XCTAssertEqual(next.claimLaunchURLs().map(\.lastPathComponent), ["a.md"])
    }


    func test_load_throughALinkToAHeading_recordsTheFileAlone() throws {
        let url = try XCTUnwrap(URL(string: makeFile("a.md", in: tempDir).absoluteString + "#install"))
        let sut = DocumentViewModel(openDocumentStore: OpenDocumentStore(defaults: defaults), settings: defaults)

        sut.load(url: url)

        XCTAssertEqual(OpenDocumentStore(defaults: defaults).claimLaunchURLs().map(\.fragment), [nil])
    }

    /// The list only ever holds the last session's files, also while they are not reopened.
    func test_restoreOff_forgetsTheLastSession() throws {
        defaults.set(false, forKey: DocumentViewModel.restoreOnLaunchKey)
        let nextLaunch = { OpenDocumentStore(defaults: self.defaults).claimLaunchURLs().map(\.lastPathComponent) }

        let launched = try makeRelaunchedViewModel(previouslyOpen: [makeFile("a.md", in: tempDir)])
        XCTAssertEqual(collectOpenInWindowURLs { launched.restoreLastOpened() }, [])
        XCTAssertFalse(launched.hasDocument)
        launched.load(url: try makeFile("b.md", in: tempDir))
        XCTAssertEqual(nextLaunch(), ["b.md"])

        // Launched by opening a file, no window asks for the list.
        let store = OpenDocumentStore(defaults: defaults)
        for name in ["c.md", "d.md"] {
            DocumentViewModel(openDocumentStore: store, settings: defaults).load(url: try makeFile(name, in: tempDir))
        }
        XCTAssertEqual(nextLaunch(), ["c.md", "d.md"])
    }

    func test_restore_bringsBackTheFolderOfEachWindow() throws {
        let files = try [makeFile("a.md", in: tempDir), makeFile("b.md", in: tempDir)]
        let folders = try [makeTemporaryDirectory(), makeTemporaryDirectory()]
        let previous = OpenDocumentStore(defaults: defaults)
        for (url, folder) in zip(files, folders) {
            previous.add(url: url)
            previous.setFolder(folder, for: url)
        }
        let sut = DocumentViewModel(openDocumentStore: OpenDocumentStore(defaults: defaults), settings: defaults)
        var other: URL?
        let token = NotificationCenter.default.addObserver(forName: .openDocumentInWindow, object: nil, queue: nil) {
            other = $0.userInfo?["folder"] as? URL
        }
        defer { NotificationCenter.default.removeObserver(token) }

        var first: URL?
        sut.restoreLastOpened { first = $0 }

        XCTAssertEqual(first?.lastPathComponent, folders[0].lastPathComponent)
        XCTAssertEqual(other?.lastPathComponent, folders[1].lastPathComponent)
    }

    func test_restoreTurnedOffAndOnAgain_keepsTheFilesOpenedBefore() throws {
        let store = OpenDocumentStore(defaults: defaults)
        for (name, isOn) in [("a.md", true), ("b.md", false)] {
            defaults.set(isOn, forKey: DocumentViewModel.restoreOnLaunchKey)
            DocumentViewModel(openDocumentStore: store, settings: defaults).load(url: try makeFile(name, in: tempDir))
        }
        let next = OpenDocumentStore(defaults: defaults).claimLaunchURLs()
        XCTAssertEqual(next.map(\.lastPathComponent), ["a.md", "b.md"])
    }

    func test_restore_multipleFiles_firstLoadsHere_restOpenInNewWindows() throws {
        let a = try makeFile("a.md", in: tempDir)
        let b = try makeFile("b.md", in: tempDir)
        let c = try makeFile("c.md", in: tempDir)
        let sut = makeRelaunchedViewModel(previouslyOpen: [a, b, c])

        let opened = collectOpenInWindowURLs { sut.restoreLastOpened() }

        XCTAssertEqual(sut.fileURL?.lastPathComponent, "a.md")
        XCTAssertEqual(sut.text, "# a.md")
        XCTAssertEqual(opened.map(\.lastPathComponent), ["b.md", "c.md"])
    }

    func test_restore_singleFile_doesNotOpenExtraWindows() throws {
        let sut = try makeRelaunchedViewModel(previouslyOpen: [makeFile("a.md", in: tempDir)])

        let opened = collectOpenInWindowURLs { sut.restoreLastOpened() }

        XCTAssertEqual(sut.fileURL?.lastPathComponent, "a.md")
        XCTAssertTrue(opened.isEmpty)
    }

    func test_restore_noRecords_staysOnWelcomeScreen() {
        let sut = makeRelaunchedViewModel(previouslyOpen: [])

        let opened = collectOpenInWindowURLs { sut.restoreLastOpened() }

        XCTAssertFalse(sut.hasDocument)
        XCTAssertNil(sut.fileURL)
        XCTAssertTrue(opened.isEmpty)
    }

    func test_restore_firstFileDeleted_loadsNextExistingFile() throws {
        let a = try makeFile("a.md", in: tempDir)
        let b = try makeFile("b.md", in: tempDir)
        let sut = makeRelaunchedViewModel(previouslyOpen: [a, b])
        try FileManager.default.removeItem(at: a)

        sut.restoreLastOpened()

        XCTAssertEqual(sut.fileURL?.lastPathComponent, "b.md")
    }

    func test_restore_allFilesDeleted_staysOnWelcomeScreen() throws {
        let a = try makeFile("a.md", in: tempDir)
        let sut = makeRelaunchedViewModel(previouslyOpen: [a])
        try FileManager.default.removeItem(at: a)

        sut.restoreLastOpened()

        XCTAssertFalse(sut.hasDocument)
    }

    func test_restore_secondWelcomeWindow_doesNotRestoreAgain() throws {
        let a = try makeFile("a.md", in: tempDir)
        let store = OpenDocumentStore(defaults: defaults)
        store.add(url: a)
        let launchStore = OpenDocumentStore(defaults: defaults)
        let first = DocumentViewModel(openDocumentStore: launchStore, settings: defaults)
        let second = DocumentViewModel(openDocumentStore: launchStore, settings: defaults)

        first.restoreLastOpened()
        second.restoreLastOpened()

        XCTAssertEqual(first.fileURL?.lastPathComponent, "a.md")
        XCTAssertFalse(second.hasDocument)
    }
}
