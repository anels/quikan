import Combine
import XCTest
@testable import Quikan

@MainActor
final class DocumentViewModelReloadTests: XCTestCase {
    var sut: DocumentViewModel!
    var tempDir: URL!

    override func setUp() async throws {
        try await super.setUp()
        let defaults = try makeDefaults()
        sut = DocumentViewModel(openDocumentStore: OpenDocumentStore(defaults: defaults), settings: defaults)
        tempDir = try makeTemporaryDirectory()
    }

    override func tearDown() async throws {
        sut = nil
        try await super.tearDown()
    }

    func testWriteDuringLoadIsReported() async throws {
        let url = try makeFile("a.md", in: tempDir, content: "original")
        let reloaded = expectation(description: "External write loaded")
        let change = sut.$text.dropFirst().first().sink { _ in
            do {
                try Data("external".utf8).write(to: url)
            } catch {
                XCTFail(error.localizedDescription)
            }
        }
        let observe = sut.$text.filter { $0 == "external" }.first().sink { _ in reloaded.fulfill() }

        XCTAssertTrue(sut.load(url: url))
        await fulfillment(of: [reloaded], timeout: 3)
        withExtendedLifetime((change, observe)) {}
        XCTAssertEqual(sut.text, "external")
    }

    func testContinuousWritesReloadBeforeTheFinalWrite() async throws {
        let url = try makeFile("a.md", in: tempDir, content: "original")
        XCTAssertTrue(sut.load(url: url))
        let partial = expectation(description: "Reloaded while writes were still arriving")
        let final = expectation(description: "Reloaded the final write")
        let observePartial = sut.$text.filter { $0.hasPrefix("update") }.first().sink { _ in partial.fulfill() }
        let observeFinal = sut.$text.filter { $0 == "final" }.first().sink { _ in final.fulfill() }
        let writer = Task.detached {
            for step in 0..<20 {
                try Data("update \(step)".utf8).write(to: url)
                try await Task.sleep(for: .milliseconds(50))
            }
            try Data("final".utf8).write(to: url)
        }
        try await writer.value
        await fulfillment(of: [partial, final], timeout: 3, enforceOrder: true)
        withExtendedLifetime((observePartial, observeFinal)) {}
        XCTAssertEqual(sut.text, "final")
    }

    func test_reload_notDirty_loadsDiskContents() throws {
        let url = try makeFile("a.md", in: tempDir, content: "# old")
        sut.load(url: url)
        try "# new".write(to: url, atomically: true, encoding: .utf8)

        sut.reload()

        XCTAssertEqual(sut.text, "# new")
        XCTAssertFalse(sut.isDirty)
        XCTAssertFalse(sut.externalChangePending)
    }

    func test_reload_dirty_keepsEditsAndRaisesBanner() throws {
        let url = try makeFile("a.md", in: tempDir, content: "# old")
        sut.load(url: url)
        sut.updateText("# my edits")
        try "# external".write(to: url, atomically: true, encoding: .utf8)

        sut.fileDidChange()

        XCTAssertEqual(sut.text, "# my edits")
        XCTAssertTrue(sut.isDirty)
        XCTAssertTrue(sut.externalChangePending)
    }

    /// Nothing here calls `fileDidChange`: the document watches its own file.
    func test_changeOnDisk_reachesTheOpenDocument() async throws {
        let url = try makeFile("a.md", in: tempDir, content: "# old")
        sut.load(url: url)

        try "# new".write(to: url, atomically: true, encoding: .utf8)
        try await waitUntil { self.sut.text == "# new" }

        sut.updateText("# my edits")
        try "# external".write(to: url, atomically: true, encoding: .utf8)
        try await waitUntil { self.sut.externalChangePending }
        XCTAssertEqual(sut.text, "# my edits")
    }

    func test_reload_forceWhileDirty_loadsDiskContents() throws {
        let url = try makeFile("a.md", in: tempDir, content: "# old")
        sut.load(url: url)
        sut.updateText("# my edits")
        try "# external".write(to: url, atomically: true, encoding: .utf8)

        sut.reload(force: true)

        XCTAssertEqual(sut.text, "# external")
        XCTAssertFalse(sut.isDirty)
        XCTAssertFalse(sut.externalChangePending)
    }

    func test_fileDidChange_contentsMatchWhilePending_clearsBanner() throws {
        let url = try makeFile("a.md", in: tempDir, content: "# old")
        sut.load(url: url)
        sut.updateText("# my edits")
        try "# external".write(to: url, atomically: true, encoding: .utf8)
        sut.fileDidChange()
        XCTAssertTrue(sut.externalChangePending)

        try "# my edits".write(to: url, atomically: true, encoding: .utf8)
        sut.fileDidChange()

        XCTAssertFalse(sut.externalChangePending)
        XCTAssertEqual(sut.text, "# my edits")
        XCTAssertTrue(sut.isDirty)
    }

    /// The snapshot stays at the older read while the banner is up, so a
    /// save over the external change still hits the conflict check.
    func test_save_whilePending_hitsConflictCheck() throws {
        let url = try makeFile("a.md", in: tempDir, content: "# old")
        sut.load(url: url)
        sut.updateText("# my edits")
        try "# external".write(to: url, atomically: true, encoding: .utf8)
        sut.fileDidChange()

        sut.save()

        XCTAssertNotNil(sut.errorMessage)
        XCTAssertEqual(sut.text, "# my edits")
        XCTAssertTrue(sut.isDirty)
    }

    func test_save_afterKeepingEdits_overwritesExternalChange() throws {
        let url = try makeFile("a.md", in: tempDir, content: "# old")
        sut.load(url: url)
        sut.updateText("# my edits")
        try "# external".write(to: url, atomically: true, encoding: .utf8)
        sut.fileDidChange()

        sut.keepEditsOverExternalChange()
        sut.save()

        XCTAssertNil(sut.errorMessage)
        XCTAssertEqual(try String(contentsOf: url, encoding: .utf8), "# my edits")
    }
}
