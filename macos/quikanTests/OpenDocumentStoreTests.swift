import XCTest
@testable import Quikan

final class OpenDocumentStoreTests: XCTestCase {
    var defaults: UserDefaults!
    var tempDir: URL!
    var sut: OpenDocumentStore!

    override func setUpWithError() throws {
        try super.setUpWithError()
        defaults = try makeDefaults()
        tempDir = try makeTemporaryDirectory()
        sut = OpenDocumentStore(defaults: defaults)
    }

    override func tearDownWithError() throws {
        sut = nil
        try super.tearDownWithError()
    }

    private func claimed(_ store: OpenDocumentStore? = nil) -> [String] {
        (store ?? sut).claimLaunchURLs().map(\.lastPathComponent)
    }

    /// The test host shares the app's bundle id, so writing `.standard` would
    /// fill the developer's own restore list with test files.
    func test_shared_duringTests_leavesTheAppsRestoreListAlone() throws {
        let before = UserDefaults.standard.array(forKey: "openDocumentBookmarks") as? [Data]

        try OpenDocumentStore.shared.add(url: makeFile("shared.md", in: tempDir))

        XCTAssertEqual(UserDefaults.standard.array(forKey: "openDocumentBookmarks") as? [Data], before)
    }

    func test_sharedDefaults_inTheApp_isTheUsersSettings() {
        XCTAssertTrue(OpenDocumentStore.sharedDefaults(isTesting: false) === UserDefaults.standard)
    }

    func test_sharedDefaults_inTests_startsEmpty() throws {
        try OpenDocumentStore.shared.add(url: makeFile("left over.md", in: tempDir))

        let store = OpenDocumentStore(defaults: OpenDocumentStore.sharedDefaults(isTesting: true))

        XCTAssertEqual(claimed(store), [])
    }

    func test_add_multipleFiles_allRestoredInOrder() throws {
        try sut.add(url: makeFile("a.md", in: tempDir))
        try sut.add(url: makeFile("b.md", in: tempDir))
        try sut.add(url: makeFile("c.md", in: tempDir))

        // A new instance = the next launch
        XCTAssertEqual(claimed(OpenDocumentStore(defaults: defaults)), ["a.md", "b.md", "c.md"])
    }

    func test_add_sameFileTwice_recordedOnce() throws {
        let url = try makeFile("a.md", in: tempDir)
        sut.add(url: url)
        sut.add(url: url)

        XCTAssertEqual(claimed(OpenDocumentStore(defaults: defaults)), ["a.md"])
    }


    func test_remove_closedFileNotRestored() throws {
        let a = try makeFile("a.md", in: tempDir)
        sut.add(url: a)
        try sut.add(url: makeFile("b.md", in: tempDir))

        sut.remove(url: a)

        XCTAssertEqual(claimed(OpenDocumentStore(defaults: defaults)), ["b.md"])
    }

    func test_remove_lastRemainingFile_isKept() throws {
        let a = try makeFile("a.md", in: tempDir)
        sut.add(url: a)

        sut.remove(url: a)

        XCTAssertEqual(claimed(OpenDocumentStore(defaults: defaults)), ["a.md"])
    }

    func test_remove_lastFile_thenOpenAnother_closedFileNotRestored() throws {
        let a = try makeFile("a.md", in: tempDir)
        sut.add(url: a)
        sut.remove(url: a)

        try sut.add(url: makeFile("b.md", in: tempDir))

        XCTAssertEqual(claimed(OpenDocumentStore(defaults: defaults)), ["b.md"])
    }

    func test_remove_lastFile_thenReopenSameFile_isRestored() throws {
        let a = try makeFile("a.md", in: tempDir)
        sut.add(url: a)
        sut.remove(url: a)

        sut.add(url: a)
        try sut.add(url: makeFile("b.md", in: tempDir))

        XCTAssertEqual(claimed(OpenDocumentStore(defaults: defaults)), ["a.md", "b.md"])
    }

    func test_remove_lastFile_thenOpenAnotherAndClose_onlyLastClosedIsRestored() throws {
        let a = try makeFile("a.md", in: tempDir)
        let b = try makeFile("b.md", in: tempDir)
        sut.add(url: a)
        sut.remove(url: a)
        sut.add(url: b)

        sut.remove(url: b)

        XCTAssertEqual(claimed(OpenDocumentStore(defaults: defaults)), ["b.md"])
    }

    func test_remove_whenTerminating_keepsAll() throws {
        let a = try makeFile("a.md", in: tempDir)
        sut.add(url: a)
        try sut.add(url: makeFile("b.md", in: tempDir))
        sut.isTerminating = true

        sut.remove(url: a)

        XCTAssertEqual(claimed(OpenDocumentStore(defaults: defaults)), ["a.md", "b.md"])
    }


    /// Quitting closes every window; without the flag those closes would empty the restore list.
    func test_applicationWillTerminate_marksTheStoreTerminating() {
        let saved = OpenDocumentStore.shared.isTerminating
        defer { OpenDocumentStore.shared.isTerminating = saved }
        OpenDocumentStore.shared.isTerminating = false

        AppDelegate().applicationWillTerminate(Notification(name: NSApplication.willTerminateNotification))

        XCTAssertTrue(OpenDocumentStore.shared.isTerminating)
    }

    func test_claim_skipsDeletedFiles() throws {
        let a = try makeFile("a.md", in: tempDir)
        sut.add(url: a)
        try sut.add(url: makeFile("b.md", in: tempDir))
        try FileManager.default.removeItem(at: a)

        XCTAssertEqual(claimed(OpenDocumentStore(defaults: defaults)), ["b.md"])
    }

    func test_claim_allFilesDeleted_returnsEmpty() throws {
        let a = try makeFile("a.md", in: tempDir)
        sut.add(url: a)
        try FileManager.default.removeItem(at: a)

        XCTAssertTrue(claimed(OpenDocumentStore(defaults: defaults)).isEmpty)
    }

    func test_claim_returnsValuesOnlyOncePerLaunch() throws {
        try sut.add(url: makeFile("a.md", in: tempDir))
        let next = OpenDocumentStore(defaults: defaults)

        XCTAssertEqual(claimed(next), ["a.md"])
        XCTAssertTrue(claimed(next).isEmpty)
    }

    func test_claim_noRecords_returnsEmpty() {
        XCTAssertTrue(claimed().isEmpty)
    }


    func test_claim_legacySingleBookmark_isRestored() throws {
        let url = try makeFile("legacy.md", in: tempDir)
        let data = try url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil)
        defaults.set(data, forKey: "lastOpenedBookmark")

        XCTAssertEqual(claimed(), ["legacy.md"])
    }

    /// A file that is away for a while must survive other writes to the list.
    func test_add_keepsAnUnresolvableBookmark() throws {
        sut.add(url: try makeFile("a.md", in: tempDir))
        let away = try makeFile("away.md", in: tempDir)
        sut.add(url: away)
        try FileManager.default.removeItem(at: away)

        OpenDocumentStore(defaults: defaults).add(url: try makeFile("c.md", in: tempDir))
        _ = try makeFile("away.md", in: tempDir) // back before the next launch

        XCTAssertEqual(claimed(OpenDocumentStore(defaults: defaults)), ["a.md", "away.md", "c.md"])
    }

    /// A closed window must drop its entry even though the deleted file's bookmark no longer resolves.
    func test_remove_deletedFile_notRestoredWhenItComesBack() throws {
        try sut.add(url: makeFile("a.md", in: tempDir))
        let b = try makeFile("b.md", in: tempDir)
        sut.add(url: b)
        try FileManager.default.removeItem(at: b)

        sut.remove(url: b)
        _ = try makeFile("b.md", in: tempDir)

        XCTAssertEqual(claimed(OpenDocumentStore(defaults: defaults)), ["a.md"])
    }
}
