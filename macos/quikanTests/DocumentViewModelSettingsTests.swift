import XCTest
@testable import Quikan

/// Settings > General switches take effect (#18)
@MainActor
final class DocumentViewModelSettingsTests: XCTestCase {
    var defaults: UserDefaults!
    var tempDir: URL!

    override func setUp() async throws {
        try await super.setUp()
        defaults = try makeDefaults()
        tempDir = try makeTemporaryDirectory()
    }

    private func makeViewModel() -> DocumentViewModel {
        DocumentViewModel(openDocumentStore: OpenDocumentStore(defaults: defaults), settings: defaults)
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


    func test_restore_settingOff_staysOnWelcomeScreen() throws {
        let previous = OpenDocumentStore(defaults: defaults)
        try previous.add(url: makeFile("a.md", in: tempDir, content: "# a"))
        try previous.add(url: makeFile("b.md", in: tempDir, content: "# b"))
        defaults.set(false, forKey: DocumentViewModel.restoreOnLaunchKey)
        let sut = makeViewModel()

        let opened = collectOpenInWindowURLs { sut.restoreLastOpened() }

        XCTAssertFalse(sut.hasDocument)
        XCTAssertEqual(opened, [])
    }

    func test_restore_settingOff_keepsRecordsForWhenItIsTurnedBackOn() throws {
        let sut = makeViewModel()
        defaults.set(false, forKey: DocumentViewModel.restoreOnLaunchKey)
        try sut.load(url: makeFile("a.md", in: tempDir, content: "# a"))

        defaults.set(true, forKey: DocumentViewModel.restoreOnLaunchKey)
        let next = makeViewModel()
        next.restoreLastOpened()

        XCTAssertEqual(next.fileURL?.lastPathComponent, "a.md")
    }

    func test_restore_settingNotSet_restores() throws {
        try OpenDocumentStore(defaults: defaults).add(url: makeFile("a.md", in: tempDir, content: "# a"))
        let sut = makeViewModel()

        sut.restoreLastOpened()

        XCTAssertEqual(sut.fileURL?.lastPathComponent, "a.md")
    }


    func test_fileDidChange_autoReloadOff_keepsDisplayedText() throws {
        let url = try makeFile("a.md", in: tempDir, content: "old")
        let sut = makeViewModel()
        sut.load(url: url)
        defaults.set(false, forKey: DocumentViewModel.autoReloadKey)
        try "new".write(to: url, atomically: true, encoding: .utf8)

        sut.fileDidChange()

        XCTAssertEqual(sut.text, "old")
    }

    func test_fileDidChange_autoReloadNotSet_reloads() throws {
        let url = try makeFile("a.md", in: tempDir, content: "old")
        let sut = makeViewModel()
        sut.load(url: url)
        try "new".write(to: url, atomically: true, encoding: .utf8)

        sut.fileDidChange()

        XCTAssertEqual(sut.text, "new")
    }

    func test_reload_autoReloadOff_stillReadsFile() throws {
        let url = try makeFile("a.md", in: tempDir, content: "old")
        let sut = makeViewModel()
        sut.load(url: url)
        defaults.set(false, forKey: DocumentViewModel.autoReloadKey)
        try "new".write(to: url, atomically: true, encoding: .utf8)

        sut.reload()

        XCTAssertEqual(sut.text, "new")
    }
}
