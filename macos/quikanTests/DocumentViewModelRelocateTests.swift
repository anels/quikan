import XCTest
@testable import Quikan

/// The URL math and real file moves behind File > Duplicate / Rename… / Move To….
@MainActor
final class DocumentViewModelRelocateTests: XCTestCase {
    private var tempDir: URL!
    private var defaults: UserDefaults!
    private var store: OpenDocumentStore!
    private var sut: DocumentViewModel!

    override func setUp() async throws {
        try await super.setUp()
        tempDir = try makeTemporaryDirectory()
        defaults = try makeDefaults()
        store = OpenDocumentStore(defaults: defaults)
        sut = DocumentViewModel(openDocumentStore: store, settings: defaults)
    }

    override func tearDown() async throws {
        sut = nil
        try await super.tearDown()
    }


    func test_renamedURL_keepsFolder() {
        let url = URL(fileURLWithPath: "/tmp/docs/a.md")
        XCTAssertEqual(DocumentViewModel.renamedURL(from: url, newName: "b.markdown")?.path, "/tmp/docs/b.markdown")
    }

    func test_renamedURL_addsOriginalExtensionWhenOmitted() {
        let url = URL(fileURLWithPath: "/tmp/docs/a.markdown")
        XCTAssertEqual(DocumentViewModel.renamedURL(from: url, newName: "  b  ")?.path, "/tmp/docs/b.markdown")
    }

    /// A dot in a version or a date does not start an extension.
    func test_renamedURL_dotBeforeADigit_keepsTheExtension() {
        let url = URL(fileURLWithPath: "/tmp/docs/a.md")
        let names = [
            "v1.2": "v1.2.md", "Meeting 2024.05.01": "Meeting 2024.05.01.md", "Dr. Smith": "Dr. Smith.md",
            "v1.2.md": "v1.2.md", "b.txt": "b.txt", "b.MARKDOWN": "b.MARKDOWN", "b.mdx": "b.mdx",
        ]
        for (name, expected) in names {
            XCTAssertEqual(DocumentViewModel.renamedURL(from: url, newName: name)?.lastPathComponent, expected)
        }
    }

    func test_renamedURL_rejectsEmptyAndPathLikeNames() {
        let url = URL(fileURLWithPath: "/tmp/docs/a.md")
        for name in ["", "   ", ".", "..", "../b.md", "sub/b.md", "b:c.md"] {
            XCTAssertNil(DocumentViewModel.renamedURL(from: url, newName: name), name)
        }
    }

    func test_movedURL_keepsName() {
        let url = URL(fileURLWithPath: "/tmp/docs/a.md")
        let folder = URL(fileURLWithPath: "/tmp/other", isDirectory: true)
        XCTAssertEqual(DocumentViewModel.movedURL(from: url, toFolder: folder).path, "/tmp/other/a.md")
    }


    func test_duplicateFileName_keepsExtension() {
        let name = DocumentViewModel.duplicateFileName(for: URL(fileURLWithPath: "/tmp/notes.markdown"))
        XCTAssertTrue(name.hasPrefix("notes"))
        XCTAssertTrue(name.hasSuffix(".markdown"))
        XCTAssertNotEqual(name, "notes.markdown")
    }

    func test_duplicateFileName_withoutFile_usesMarkdownExtension() {
        XCTAssertTrue(DocumentViewModel.duplicateFileName(for: nil).hasSuffix(".md"))
    }

    func test_newDocumentDuplicating_isUnsavedWithText() {
        sut.newDocument(duplicating: .init(text: "# Copy", suggestedFileName: "a copy.md", format: DiskFormat()))
        XCTAssertNil(sut.fileURL)
        XCTAssertEqual(sut.text, "# Copy")
        XCTAssertTrue(sut.isDirty)
        XCTAssertTrue(sut.hasDocument)
        XCTAssertEqual(sut.suggestedFileName, "a copy.md")
    }


    func test_relocate_rename_movesFileAndUpdatesState() throws {
        let url = try makeFile("a.md", in: tempDir, content: "# A")
        sut.load(url: url)
        let newURL = try XCTUnwrap(DocumentViewModel.renamedURL(from: url, newName: "b"))

        try sut.relocate(to: newURL)

        XCTAssertEqual(sut.fileURL?.path, tempDir.appendingPathComponent("b.md").path)
        XCTAssertFalse(FileManager.default.fileExists(atPath: url.path))
        XCTAssertEqual(try String(contentsOf: newURL, encoding: .utf8), "# A")
        // The restore list keeps exactly one entry, at the new location
        XCTAssertEqual(store.claimLaunchURLs().map(\.lastPathComponent), ["b.md"])
    }

    func test_renamingCarriesTheSavedReadingPosition() throws {
        let url = try makeFile("a.md", in: tempDir, content: "text")
        let newURL = tempDir.appendingPathComponent("b.md")
        XCTAssertTrue(sut.load(url: url))
        let history = ReadingHistory(settings: defaults)
        history.setDocument(url)
        let revision = ReadingPosition.revision(of: "text")
        _ = history.didRender(revision: revision)
        let place = try XCTUnwrap(ReadingPosition(["ratio": 0.5, "anchors": []]))
        history.save(place, revision: revision)

        try sut.relocate(to: newURL)
        let reopened = ReadingHistory(settings: defaults)
        reopened.setDocument(newURL)
        XCTAssertEqual(reopened.didRender(revision: revision), .restoreReadingPosition(place, trusted: true))
        let old = ReadingHistory(settings: defaults)
        old.setDocument(url)
        XCTAssertNil(old.didRender(revision: revision))
    }

    func test_relocate_toOtherFolder_movesFile() throws {
        let url = try makeFile("a.md", in: tempDir, content: "# A")
        let folder = tempDir.appendingPathComponent("sub", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        sut.load(url: url)

        try sut.relocate(to: DocumentViewModel.movedURL(from: url, toFolder: folder))

        XCTAssertEqual(sut.fileURL?.path, folder.appendingPathComponent("a.md").path)
        XCTAssertTrue(FileManager.default.fileExists(atPath: folder.appendingPathComponent("a.md").path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: url.path))
    }

    func test_movingARelativeLinkPreservesItsTarget() throws {
        let url = try makeFile("a.md", in: tempDir, content: "original")
        let folder = tempDir.appendingPathComponent("sub", isDirectory: true)
        let link = tempDir.appendingPathComponent("link.md")
        let moved = folder.appendingPathComponent("link.md")
        let files = FileManager.default
        try files.createDirectory(at: folder, withIntermediateDirectories: true)
        try files.createSymbolicLink(atPath: link.path, withDestinationPath: "a.md")
        XCTAssertTrue(sut.load(url: link))

        try "occupied".write(to: moved, atomically: true, encoding: .utf8)
        XCTAssertThrowsError(try sut.relocate(to: moved))
        XCTAssertEqual(try files.destinationOfSymbolicLink(atPath: link.path), "a.md")
        XCTAssertEqual(try String(contentsOf: moved, encoding: .utf8), "occupied")
        try files.removeItem(at: moved)

        try sut.relocate(to: moved)
        XCTAssertFalse(files.fileExists(atPath: link.path))
        XCTAssertEqual(try String(contentsOf: moved, encoding: .utf8), "original")
        sut.updateText("draft")
        XCTAssertEqual(sut.save(), .saved)
        XCTAssertEqual(try String(contentsOf: url, encoding: .utf8), "draft")
    }

    func test_relocate_existingFile_throwsAndKeepsBoth() throws {
        let url = try makeFile("a.md", in: tempDir, content: "A")
        let other = try makeFile("b.md", in: tempDir, content: "B")
        sut.load(url: url)

        XCTAssertThrowsError(try sut.relocate(to: other)) { error in
            XCTAssertEqual(error as? DocumentRelocationError, .alreadyExists("b.md"))
        }
        XCTAssertEqual(sut.fileURL, url)
        XCTAssertEqual(try String(contentsOf: url, encoding: .utf8), "A")
        XCTAssertEqual(try String(contentsOf: other, encoding: .utf8), "B")
    }

    func test_relocate_failedMove_keepsWatchingTheFile() async throws {
        let url = try makeFile("a.md", in: tempDir, content: "# A")
        let locked = tempDir.appendingPathComponent("locked")
        try FileManager.default.createDirectory(at: locked, withIntermediateDirectories: false)
        try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: locked.path)
        addTeardownBlock {
            try? FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: locked.path)
        }
        sut.load(url: url)

        XCTAssertThrowsError(try sut.relocate(to: locked.appendingPathComponent("a.md")))

        try "# Outside".write(to: url, atomically: true, encoding: .utf8)
        try await waitUntil { self.sut.text == "# Outside" }
    }

    func test_relocate_caseOnlyRename_isNotACollision() throws {
        let url = try makeFile("a.md", in: tempDir, content: "# A")
        sut.load(url: url)
        let newURL = tempDir.appendingPathComponent("A.md")

        try sut.relocate(to: newURL)

        XCTAssertEqual(sut.fileURL?.lastPathComponent, "A.md")
        let names = try FileManager.default.contentsOfDirectory(atPath: tempDir.path)
        XCTAssertEqual(names, ["A.md"])
    }

    func test_relocate_sameURL_doesNothing() throws {
        let url = try makeFile("a.md", in: tempDir, content: "# A")
        sut.load(url: url)

        try sut.relocate(to: url)

        XCTAssertEqual(sut.fileURL, url)
        XCTAssertTrue(FileManager.default.fileExists(atPath: url.path))
    }

    func test_relocate_withoutFile_doesNothing() throws {
        sut.newDocument()
        try sut.relocate(to: tempDir.appendingPathComponent("x.md"))
        XCTAssertNil(sut.fileURL)
    }
}
