import XCTest
@testable import Quikan

@MainActor
private final class SavePanelStub: DocumentPrompts {
    var saveURL: URL?
    func chooseSaveURL(suggestedName _: String) -> URL? { saveURL }
    func confirmReplacing(_: URL, modified _: Date?) -> Bool { true }
    func askAboutUnsavedChanges(name _: String, folder _: URL?) -> UnsavedChangesChoice { .cancel }
}

/// Saving, renaming and restoring on file systems that differ in what they can do.
@MainActor
final class DocumentFileSystemTests: XCTestCase {
    private var defaults: UserDefaults!
    private var folder: URL!
    private var panel: SavePanelStub!
    private var sut: DocumentViewModel!

    override func setUp() async throws {
        try await super.setUp()
        defaults = try makeDefaults()
        folder = try makeTemporaryDirectory()
        panel = SavePanelStub()
        sut = DocumentViewModel(openDocumentStore: OpenDocumentStore(defaults: defaults), settings: defaults, prompts: panel)
    }

    override func tearDown() async throws {
        sut = nil
        try await super.tearDown()
    }

    // MARK: - Volumes without an exclusive rename

    /// On CI a skip would pass unnoticed.
    private func skip(_ reason: String) -> Error {
        if ProcessInfo.processInfo.environment["CI"] != nil { XCTFail(reason) }
        return XCTSkip(reason)
    }

    private func hdiutil(_ arguments: String...) throws {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/hdiutil")
        process.arguments = arguments
        let output = Pipe()
        process.standardOutput = output
        process.standardError = output
        try process.run()
        let text = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        process.waitUntilExit()
        guard process.terminationStatus == 0 else { throw skip("hdiutil \(arguments): \(text)") }
    }

    /// A small disk image, mounted until the test ends.
    private func makeVolume(_ fileSystem: String) throws -> URL {
        let parent = try makeTemporaryDirectory()
        let image = parent.appendingPathComponent("volume.dmg")
        let mount = parent.appendingPathComponent("mount", isDirectory: true)
        try FileManager.default.createDirectory(at: mount, withIntermediateDirectories: true)
        try hdiutil("create", "-size", "10m", "-fs", fileSystem, "-volname", "QUIKAN", image.path)
        try hdiutil("attach", image.path, "-nobrowse", "-mountpoint", mount.path)
        // Runs before the folder around it is deleted.
        addTeardownBlock { @MainActor in try? self.hdiutil("detach", mount.path, "-force") }
        return mount
    }

    private func documents(in volume: URL) throws -> [String] {
        try FileManager.default.contentsOfDirectory(atPath: volume.path)
            .filter { $0.hasSuffix(".md") && !$0.hasPrefix("._") || $0.hasPrefix(".quikan-") }.sorted()
    }

    private func assertSavesUnderNewNames(onVolume fileSystem: String) throws {
        let volume = try makeVolume(fileSystem)
        let new = volume.appendingPathComponent("new.md")
        sut.newDocument()
        sut.updateText("first")
        panel.saveURL = new
        XCTAssertEqual(sut.save(), .saved, sut.errorMessage ?? "")
        XCTAssertEqual(try String(contentsOf: new, encoding: .utf8), "first")
        sut.updateText("second")
        XCTAssertEqual(sut.save(), .saved, sut.errorMessage ?? "")
        XCTAssertEqual(try String(contentsOf: new, encoding: .utf8), "second")

        let copy = volume.appendingPathComponent("copy.md")
        panel.saveURL = copy
        XCTAssertEqual(sut.saveAs(), .saved, sut.errorMessage ?? "")
        XCTAssertEqual(try String(contentsOf: copy, encoding: .utf8), "second")
        XCTAssertEqual(try documents(in: volume), ["copy.md", "new.md"])

        // The name was free when it was chosen.
        XCTAssertThrowsError(try DiskSnapshot.writeNew(Data("mine".utf8), to: new)) { XCTAssertTrue($0 is SaveVersionChanged, "\($0)") }
        XCTAssertEqual(try String(contentsOf: new, encoding: .utf8), "second")

        // Fits once, but not beside its own draft.
        let large = String(repeating: "Most of the volume. ", count: 300_000)
        sut.updateText(large)
        panel.saveURL = volume.appendingPathComponent("large.md")
        XCTAssertEqual(sut.saveAs(), .saved, sut.errorMessage ?? "")
        try FileManager.default.removeItem(at: volume.appendingPathComponent("large.md"))
        sut.updateText(String(repeating: "More than the volume holds. ", count: 500_000))
        panel.saveURL = volume.appendingPathComponent("big.md")
        XCTAssertEqual(sut.saveAs(), .failed)
        XCTAssertEqual(try documents(in: volume), ["copy.md", "new.md"])
    }

    func testNewNamesCanBeSavedOnExFAT() throws { try assertSavesUnderNewNames(onVolume: "ExFAT") }
    func testNewNamesCanBeSavedOnFAT() throws { try assertSavesUnderNewNames(onVolume: "MS-DOS FAT16") }

    // MARK: - Renames by letter case alone

    private func skipIfCaseMatters() throws {
        let values = try folder.resourceValues(forKeys: [.volumeSupportsCaseSensitiveNamesKey])
        if values.volumeSupportsCaseSensitiveNames != false { throw skip("the temporary folder's volume tells letter case apart") }
    }

    func testCaseOnlyRenameIsFollowed() async throws {
        try skipIfCaseMatters()
        let original = try makeFile("Camera.md", in: folder, content: "old")
        sut.load(url: original)
        let renamed = folder.appendingPathComponent("camera.md")
        try FileManager.default.moveItem(at: original, to: renamed)
        // The watcher reports it.
        try await waitUntil { self.sut.fileURL?.lastPathComponent == "camera.md" || self.sut.externalChangePending }
        XCTAssertNil(sut.externalChange)
        XCTAssertEqual(sut.fileURL?.path, renamed.path)
        XCTAssertEqual(sut.unchangedTarget?.path, renamed.path)
        sut.updateText("edited")
        XCTAssertEqual(sut.save(), .saved, sut.errorMessage ?? "")
        XCTAssertEqual(try String(contentsOf: renamed, encoding: .utf8), "edited")
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: folder.path), ["camera.md"])
    }

    func testRenameInTheAppAfterACaseOnlyRenameKeepsSaving() throws {
        try skipIfCaseMatters()
        let original = try makeFile("Camera.md", in: folder, content: "old")
        sut.load(url: original)
        try FileManager.default.moveItem(at: original, to: folder.appendingPathComponent("camera.md"))
        let renamed = folder.appendingPathComponent("Foo.md")
        try sut.relocate(to: renamed)
        sut.updateText("edited")
        XCTAssertEqual(sut.save(), .saved, sut.errorMessage ?? "")
        XCTAssertEqual(try String(contentsOf: renamed, encoding: .utf8), "edited")
    }

    func testCaseOnlyRenameOfTheFolderIsFollowed() throws {
        try skipIfCaseMatters()
        sut.load(url: try makeFile("Notes/Camera.md", in: folder, content: "old"))
        try FileManager.default.moveItem(at: folder.appendingPathComponent("Notes"), to: folder.appendingPathComponent("notes"))
        // Without a reload first, as when automatic reloads are off.
        XCTAssertNotNil(sut.unchangedTarget)
        sut.updateText("edited")
        XCTAssertEqual(sut.save(), .saved, sut.errorMessage ?? "")
        let renamed = folder.appendingPathComponent("notes/Camera.md")
        XCTAssertEqual(sut.fileURL?.path, renamed.path)
        XCTAssertEqual(try String(contentsOf: renamed, encoding: .utf8), "edited")
    }

    /// Another program saves atomically under the new spelling, so the file is a new one too.
    func testCaseOnlyRenameWithNewContentsIsAnOrdinaryExternalChange() throws {
        try skipIfCaseMatters()
        let original = try makeFile("Camera.md", in: folder, content: "old")
        sut.load(url: original)
        sut.updateText("mine")
        try FileManager.default.removeItem(at: original)
        let renamed = try makeFile("camera.md", in: folder, content: "theirs")
        sut.fileDidChange()
        XCTAssertEqual(sut.externalChange, .contents)
        XCTAssertEqual(sut.save(), .failed)
        XCTAssertEqual(try String(contentsOf: renamed, encoding: .utf8), "theirs")
        sut.keepEditsOverExternalChange()
        sut.errorMessage = nil
        XCTAssertEqual(sut.save(), .saved, sut.errorMessage ?? "")
        XCTAssertEqual(try String(contentsOf: renamed, encoding: .utf8), "mine")
    }

    /// The banner was up before the rename, and Keep is pressed before anything else is read.
    func testKeepAfterACaseOnlyRenameUsesTheOfferedVersion() throws {
        try skipIfCaseMatters()
        let original = try makeFile("Camera.md", in: folder, content: "old")
        sut.load(url: original)
        sut.updateText("mine")
        try makeFile("Camera.md", in: folder, content: "theirs")
        sut.fileDidChange()
        XCTAssertEqual(sut.externalChange, .contents)
        try FileManager.default.moveItem(at: original, to: folder.appendingPathComponent("camera.md"))
        sut.keepEditsOverExternalChange()
        XCTAssertNil(sut.externalChange)
        XCTAssertEqual(sut.save(), .saved, sut.errorMessage ?? "")
    }

    func testLinkKeepsItsNameWhenItsTargetIsRenamedByCase() throws {
        try skipIfCaseMatters()
        let original = try makeFile("files/Camera.md", in: folder, content: "old")
        let link = folder.appendingPathComponent("camera.md")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: original)
        sut.load(url: link)
        try FileManager.default.moveItem(at: original, to: folder.appendingPathComponent("files/CAMERA.md"))
        sut.updateText("edited")
        XCTAssertEqual(sut.save(), .saved, sut.errorMessage ?? "")
        XCTAssertEqual(sut.fileURL, link)
        XCTAssertEqual(try String(contentsOf: original, encoding: .utf8), "edited")
    }

    /// Where letter case matters, the other spelling is another file.
    func testLinkMovedToANameThatDiffersByCaseIsRefusedWhereCaseMatters() throws {
        let volume = try makeVolume("Case-sensitive APFS")
        let upper = try makeFile("Camera.md", in: volume, content: "old")
        let lower = try makeFile("camera.md", in: volume, content: "old")
        let link = volume.appendingPathComponent("alias.md")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: upper)
        sut.load(url: link)
        try FileManager.default.removeItem(at: link)
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: lower)
        sut.fileDidChange()
        XCTAssertEqual(sut.externalChange, .target)
        sut.updateText("mine")
        XCTAssertEqual(sut.save(), .failed)
        XCTAssertEqual(try String(contentsOf: lower, encoding: .utf8), "old")
    }

    // MARK: - The Trash

    private func restoredNames() -> [String] {
        OpenDocumentStore(defaults: defaults).claimLaunchURLs().map(\.lastPathComponent)
    }

    func testFileInTheTrashIsNotReopenedUntilItIsPutBack() throws {
        let note = try makeFile("quikan-test-\(UUID().uuidString).md", in: folder)
        OpenDocumentStore(defaults: defaults).add(url: note)
        var trashed: NSURL?
        try FileManager.default.trashItem(at: note, resultingItemURL: &trashed)
        let inTrash = try XCTUnwrap(trashed as URL?)
        addTeardownBlock { try? FileManager.default.removeItem(at: inTrash) }

        XCTAssertEqual(restoredNames(), [])
        try FileManager.default.moveItem(at: inTrash, to: note)
        XCTAssertEqual(restoredNames(), [note.lastPathComponent])
    }

    /// Another volume has its Trash in .Trashes, with a folder for each user.
    func testFileInTheTrashOfAnotherVolumeIsNotReopened() throws {
        let volume = try makeVolume("APFS")
        let note = try makeFile("note.md", in: volume)
        OpenDocumentStore(defaults: defaults).add(url: note)
        var trashed: NSURL?
        try FileManager.default.trashItem(at: note, resultingItemURL: &trashed)
        let inTrash = try XCTUnwrap(trashed as URL?)
        XCTAssertTrue(inTrash.path.contains("/mount/.Trashes/"), inTrash.path)
        XCTAssertEqual(restoredNames(), [])
    }

    /// A trashed file in the list cannot be reopened, so it must not push out the last one that can.
    func testLastClosedFileIsKeptBesideATrashedOne() throws {
        let trashed = try makeFile("trashed.md", in: folder)
        let note = try makeFile("note.md", in: folder)
        let store = OpenDocumentStore(defaults: defaults)
        store.add(url: trashed)
        store.add(url: note)
        try FileManager.default.createDirectory(at: folder.appendingPathComponent(".Trash"), withIntermediateDirectories: true)
        try FileManager.default.moveItem(at: trashed, to: folder.appendingPathComponent(".Trash/trashed.md"))
        store.remove(url: note)
        XCTAssertEqual(restoredNames(), ["note.md"])
    }
}
