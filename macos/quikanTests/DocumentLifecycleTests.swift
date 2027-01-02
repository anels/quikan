import AppKit
import SwiftUI
import XCTest
@testable import Quikan

@MainActor
private final class FakePrompts: DocumentPrompts {
    var saveURL: URL?
    var choice = UnsavedChangesChoice.cancel
    private(set) var questionCount = 0
    var replace: (URL) -> Bool = { _ in true }

    func chooseSaveURL(suggestedName _: String) -> URL? { saveURL }
    func confirmReplacing(_ target: URL, modified _: Date?) -> Bool { replace(target) }

    private(set) var askedName: String?
    private(set) var askedFolder: URL?

    func askAboutUnsavedChanges(name: String, folder: URL?) -> UnsavedChangesChoice {
        askedName = name
        askedFolder = folder
        questionCount += 1
        return choice
    }
}

/// Save, close and disk-conflict rules, driven through DocumentViewModel with
/// a disposable settings store and temp files.
@MainActor
final class DocumentLifecycleTests: XCTestCase {
    private var defaults: UserDefaults!
    private var tempDir: URL!
    private var sut: DocumentViewModel!
    private var prompts: FakePrompts!

    override func setUp() async throws {
        try await super.setUp()
        defaults = try makeDefaults()
        tempDir = try makeTemporaryDirectory()
        prompts = FakePrompts()
        sut = DocumentViewModel(
            openDocumentStore: OpenDocumentStore(defaults: defaults),
            settings: defaults,
            prompts: prompts
        )
    }

    override func tearDown() async throws {
        sut = nil
        try await super.tearDown()
    }

    private func loadFile(_ content: String) throws -> URL {
        let url = tempDir.appendingPathComponent("a.md")
        try content.write(to: url, atomically: true, encoding: .utf8)
        sut.load(url: url)
        return url
    }

    func testUndoAfterMatchingExternalWriteStillAsksBeforeClosing() throws {
        let file = try loadFile("A")
        sut.updateText("B")
        try "B".write(to: file, atomically: true, encoding: .utf8)
        sut.fileDidChange()
        sut.updateText("A")
        XCTAssertTrue(sut.isDirty)
        XCTAssertFalse(sut.confirmClose())
        XCTAssertEqual(prompts.questionCount, 1)
        XCTAssertEqual(sut.text, "A")
        XCTAssertEqual(try String(contentsOf: file, encoding: .utf8), "B")
    }

    func test_closeIdentifiesTheFileAndItsFolderWithoutDiscardingEdits() throws {
        let file = try loadFile("original")
        sut.updateText("unsaved")
        XCTAssertFalse(sut.confirmClose())
        XCTAssertEqual(prompts.askedName, file.lastPathComponent)
        XCTAssertEqual(prompts.askedFolder, file.deletingLastPathComponent())
        XCTAssertEqual(sut.text, "unsaved")
        XCTAssertTrue(sut.isDirty)
    }

    func test_closeUsesLocalizedSaveNameForNewAndDuplicatedDocuments() {
        sut.newDocument()
        sut.updateText("draft")
        XCTAssertFalse(sut.confirmClose())
        XCTAssertEqual(prompts.askedName, NSLocalizedString("Untitled", comment: "") + ".md")
        XCTAssertNil(prompts.askedFolder)
        sut.suggestedFileName = "Lake copy.md"
        XCTAssertFalse(sut.confirmClose())
        XCTAssertEqual(prompts.askedName, "Lake copy.md")
    }

    func testSaveThroughSymlinkPreservesLinkAndUpdatesTarget() throws {
        let target = try loadFile("original")
        let link = tempDir.appendingPathComponent("alias.md")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: target)
        sut.load(url: link)
        sut.updateText("edited")
        XCTAssertEqual(sut.save(), .saved)
        XCTAssertEqual(try String(contentsOf: target, encoding: .utf8), "edited")
        XCTAssertEqual(try FileManager.default.destinationOfSymbolicLink(atPath: link.path), target.path)
        XCTAssertEqual(sut.fileURL, link)
        XCTAssertFalse(sut.isDirty)
    }

    func testDuplicateKeepsTheByteOrderMarkAndLineEndings() throws {
        _ = try loadFile("\u{FEFF}a\r\nb\r\n")
        let original = sut.duplicate
        sut.newDocument(duplicating: original)
        // The editor types a bare line feed.
        sut.updateText(sut.text + "c\n")
        let copy = tempDir.appendingPathComponent("copy.md")
        prompts.saveURL = copy
        XCTAssertEqual(sut.save(), .saved)
        XCTAssertEqual(try Data(contentsOf: copy), Data("\u{FEFF}a\r\nb\r\nc\r\n".utf8))

        sut.newDocument()
        sut.updateText("a\n")
        prompts.saveURL = tempDir.appendingPathComponent("new.md")
        XCTAssertEqual(sut.save(), .saved)
        XCTAssertEqual(try Data(contentsOf: tempDir.appendingPathComponent("new.md")), Data("a\n".utf8))
    }

    func testSaveRejectsRetargetedLinkEvenWhenContentsMatch() throws {
        let target = try loadFile("old")
        let link = tempDir.appendingPathComponent("alias.md")
        let other = tempDir.appendingPathComponent("other.md")
        try "old".write(to: other, atomically: true, encoding: .utf8)
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: target)
        sut.load(url: link)
        sut.updateText("mine")
        try FileManager.default.removeItem(at: link)
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: other)
        sut.reload()
        XCTAssertEqual(sut.save(), .failed)
        XCTAssertTrue(sut.isDirty)
        XCTAssertTrue(sut.externalChangePending)
        XCTAssertEqual(try String(contentsOf: other, encoding: .utf8), "old")
        XCTAssertEqual(try FileManager.default.destinationOfSymbolicLink(atPath: link.path), other.path)
    }

    func testRetargetToReadOnlyFileReportsChangedLinkInsteadOfAskingToUnlock() throws {
        defaults.set(false, forKey: DocumentViewModel.autoReloadKey)
        let original = try loadFile("original")
        let link = tempDir.appendingPathComponent("alias.md")
        let other = tempDir.appendingPathComponent("other.md")
        try "other".write(to: other, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o444], ofItemAtPath: other.path)
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: original)
        sut.load(url: link)
        sut.updateText("mine")
        try FileManager.default.removeItem(at: link)
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: other)
        sut.fileDidChange()
        XCTAssertFalse(sut.isReadOnly)
        prompts.choice = .save
        XCTAssertFalse(sut.confirmClose())
        XCTAssertEqual(sut.externalChange, .target)
        XCTAssertEqual(sut.errorMessage, NSLocalizedString("save_target_changed", comment: ""))
        XCTAssertTrue(sut.isDirty)
        XCTAssertEqual(try String(contentsOf: other, encoding: .utf8), "other")
        sut.reload(force: true)
        XCTAssertTrue(sut.isReadOnly)
    }

    func testWatcherAndKeepCannotAdoptAnUnseenLinkTarget() throws {
        let target = try loadFile("old")
        let link = tempDir.appendingPathComponent("alias.md")
        let other = tempDir.appendingPathComponent("other.md")
        try "old".write(to: other, atomically: true, encoding: .utf8)
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: target)
        sut.load(url: link)
        let window = NSWindow()
        let registry = DocumentWindowRegistry.shared
        sut.registerWindow(window)
        defer { registry.register(window: window, url: nil) }
        try FileManager.default.removeItem(at: link)
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: other)
        sut.fileDidChange()
        XCTAssertEqual(sut.externalChange, .target)
        XCTAssertFalse(sut.isDirty)
        XCTAssertTrue(registry.window(for: target) === window)
        XCTAssertNil(registry.window(for: other))
        sut.updateText("mine")
        XCTAssertEqual(sut.save(), .failed)
        try "unseen".write(to: target, atomically: true, encoding: .utf8)
        sut.keepEditsOverExternalChange()
        XCTAssertEqual(sut.save(), .failed)
        XCTAssertTrue(sut.isDirty)
        XCTAssertEqual(sut.text, "mine")
        XCTAssertEqual(try String(contentsOf: other, encoding: .utf8), "old")
        try FileManager.default.removeItem(at: link)
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: target)
        XCTAssertEqual(sut.save(), .failed)
        XCTAssertEqual(try String(contentsOf: target, encoding: .utf8), "unseen")
        try FileManager.default.removeItem(at: link)
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: other)
        sut.reload(force: true)
        XCTAssertNil(registry.window(for: target))
        XCTAssertTrue(registry.window(for: other) === window)
    }

    func testKeepTargetWarningCannotAuthorizeChangesAfterRestoringLink() throws {
        defaults.set(false, forKey: DocumentViewModel.autoReloadKey)
        let original = try loadFile("original")
        let link = tempDir.appendingPathComponent("alias.md")
        let other = tempDir.appendingPathComponent("other.md")
        try "other".write(to: other, atomically: true, encoding: .utf8)
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: original)
        sut.load(url: link)
        sut.updateText("mine")
        try FileManager.default.removeItem(at: link)
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: other)
        XCTAssertEqual(sut.save(), .failed)
        XCTAssertEqual(sut.externalChange, .target)
        try "unseen".write(to: original, atomically: true, encoding: .utf8)
        try FileManager.default.removeItem(at: link)
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: original)
        sut.keepEditsOverExternalChange()
        XCTAssertFalse(sut.externalChangePending)
        XCTAssertEqual(sut.save(), .failed)
        XCTAssertEqual(try String(contentsOf: original, encoding: .utf8), "unseen")
        XCTAssertTrue(sut.isDirty)
    }

    func testRegistryDoesNotFollowReplacementOfLoadedFileWithLink() throws {
        let original = try loadFile("original")
        let other = tempDir.appendingPathComponent("other.md")
        try "other".write(to: other, atomically: true, encoding: .utf8)
        let window = NSWindow()
        let registry = DocumentWindowRegistry.shared
        sut.registerWindow(window)
        defer { registry.register(window: window, url: nil) }
        try FileManager.default.removeItem(at: original)
        try FileManager.default.createSymbolicLink(at: original, withDestinationURL: other)
        sut.fileDidChange()
        XCTAssertEqual(sut.text, "original")
        XCTAssertNil(registry.window(for: other))
        sut.reload(force: true)
        XCTAssertEqual(sut.text, "other")
        XCTAssertTrue(registry.window(for: other) === window)
    }

    func testManualReloadHonorsCancelDiscardAndSave() throws {
        let url = try loadFile("old")
        sut.updateText("mine")
        prompts.choice = .cancel
        sut.requestReload()
        XCTAssertEqual(sut.text, "mine")
        XCTAssertTrue(sut.isDirty)
        prompts.choice = .discard
        sut.requestReload()
        XCTAssertEqual(sut.text, "old")
        XCTAssertFalse(sut.isDirty)
        sut.updateText("saved")
        prompts.choice = .save
        sut.requestReload()
        XCTAssertEqual(try String(contentsOf: url, encoding: .utf8), "saved")
        XCTAssertFalse(sut.isDirty)
        sut.requestReload()
        XCTAssertEqual(prompts.questionCount, 3)
    }

    func testManualReloadKeepsEditsAfterFailedSaveAndIgnoresUntitled() throws {
        sut.newDocument()
        sut.updateText("draft")
        sut.requestReload()
        XCTAssertEqual(prompts.questionCount, 0)
        let url = try loadFile("old")
        sut.updateText("mine")
        try "theirs".write(to: url, atomically: true, encoding: .utf8)
        prompts.choice = .save
        sut.requestReload()
        XCTAssertEqual(sut.text, "mine")
        XCTAssertTrue(sut.isDirty)
        XCTAssertTrue(sut.externalChangePending)
    }

    func testSaveAsCreatesNewFileInsideLinkedDirectory() throws {
        let folder = tempDir.appendingPathComponent("folder")
        let link = tempDir.appendingPathComponent("alias")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: folder)
        _ = try loadFile("original")
        prompts.saveURL = link.appendingPathComponent("new.md")
        sut.updateText("first")
        XCTAssertEqual(sut.saveAs(), .saved)
        sut.updateText("second")
        XCTAssertEqual(sut.save(), .saved)
        XCTAssertEqual(try String(contentsOf: folder.appendingPathComponent("new.md"), encoding: .utf8), "second")
    }

    func testSaveAsThroughLinkFollowsTargetOnSubsequentSave() throws {
        let target = try loadFile("old")
        let link = tempDir.appendingPathComponent("alias.md")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: target)
        sut.newDocument()
        sut.updateText("first")
        prompts.saveURL = link
        XCTAssertEqual(sut.saveAs(), .saved)
        XCTAssertEqual(try String(contentsOf: target, encoding: .utf8), "first")
        sut.updateText("second")
        XCTAssertEqual(sut.save(), .saved)
        XCTAssertEqual(try String(contentsOf: target, encoding: .utf8), "second")
    }

    func testSaveAsDoesNotReplaceDanglingLink() throws {
        let missing = tempDir.appendingPathComponent("missing.md")
        let link = tempDir.appendingPathComponent("alias.md")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: missing)
        sut.newDocument()
        sut.updateText("draft")
        prompts.saveURL = link
        XCTAssertEqual(sut.saveAs(), .failed)
        XCTAssertTrue(sut.isDirty)
        XCTAssertEqual(try FileManager.default.destinationOfSymbolicLink(atPath: link.path), missing.path)
    }

    func testSaveAsThroughLinkHonorsTargetPermissions() throws {
        let target = try loadFile("original")
        let link = tempDir.appendingPathComponent("alias.md")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: target)
        try FileManager.default.setAttributes([.posixPermissions: 0o444], ofItemAtPath: target.path)
        sut.newDocument()
        sut.updateText("draft")
        prompts.saveURL = link
        XCTAssertEqual(sut.saveAs(), .failed)
        XCTAssertTrue(sut.isDirty)
        XCTAssertEqual(try String(contentsOf: target, encoding: .utf8), "original")
    }

    func testKeepAfterRenameUsesTheOfferedVersion() throws {
        let url = try loadFile("A")
        sut.updateText("draft")
        try "B".write(to: url, atomically: true, encoding: .utf8)
        sut.fileDidChange()
        let moved = tempDir.appendingPathComponent("moved.md")
        try sut.relocate(to: moved)
        sut.keepEditsOverExternalChange()
        XCTAssertFalse(sut.externalChangePending)
        XCTAssertTrue(sut.isDirty)
        try "C".write(to: moved, atomically: true, encoding: .utf8)
        XCTAssertEqual(sut.save(), .failed)
        XCTAssertEqual(try String(contentsOf: moved, encoding: .utf8), "C")
    }

    func testSaveAsCatchesAWriteBeforeTheWatcherStarts() throws {
        _ = try loadFile("A")
        let destination = tempDir.appendingPathComponent("copy.md")
        prompts.saveURL = destination
        let observer = sut.$fileURL.sink { url in
            guard url == destination else { return }
            do { try "external".write(to: destination, atomically: true, encoding: .utf8) }
            catch { XCTFail(error.localizedDescription) }
        }
        defer { observer.cancel() }
        XCTAssertEqual(sut.saveAs(), .saved)
        XCTAssertEqual(sut.text, "external")
        XCTAssertFalse(sut.isDirty)
    }

    func testRenameReconcilesAWriteWhoseNotificationHasNotArrived() throws {
        let url = try loadFile("A")
        try "B".write(to: url, atomically: true, encoding: .utf8)
        try sut.relocate(to: tempDir.appendingPathComponent("b.md"))
        XCTAssertEqual(sut.text, "B")
    }

    func testFailedMoveReconcilesTheOriginalFile() throws {
        let url = try loadFile("A")
        try "B".write(to: url, atomically: true, encoding: .utf8)
        XCTAssertThrowsError(try sut.relocate(to: tempDir.appendingPathComponent("missing/b.md")))
        XCTAssertEqual(sut.fileURL, url)
        XCTAssertEqual(sut.text, "B")
    }

    func testReadBoundsTheStreamEvenWhenItsReportedSizeIsZero() throws {
        let pipe = Pipe()
        try pipe.fileHandleForWriting.write(contentsOf: Data("abcd".utf8))
        try pipe.fileHandleForWriting.close()
        XCTAssertThrowsError(try DiskSnapshot.readBytes(pipe.fileHandleForReading, cap: 3)) {
            XCTAssertTrue($0 is DocumentTooLargeError)
        }
    }

    func testMixedCarriageReturnsDoNotConvertNewLinesOnSave() throws {
        for original in ["A\rB\r\nC", "A\r\nB\r"] {
            let url = try loadFile(original)
            sut.updateText(original + "\nD")
            XCTAssertEqual(sut.save(), .saved)
            XCTAssertEqual(try Data(contentsOf: url), Data((original + "\nD").utf8))
        }
    }

    func testRenameKeepsSaveDestinationCurrent() throws {
        _ = try loadFile("old")
        let renamed = tempDir.appendingPathComponent("renamed.md")
        try sut.relocate(to: renamed)
        sut.updateText("after rename")
        XCTAssertEqual(sut.save(), .saved)
        XCTAssertEqual(try String(contentsOf: renamed, encoding: .utf8), "after rename")
    }

    func testExplicitReloadAdoptsNewLinkTarget() throws {
        let target = try loadFile("old")
        let link = tempDir.appendingPathComponent("alias.md")
        let other = tempDir.appendingPathComponent("other.md")
        try "new".write(to: other, atomically: true, encoding: .utf8)
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: target)
        sut.load(url: link)
        sut.updateText("new")
        try FileManager.default.removeItem(at: link)
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: other)
        prompts.choice = .discard
        sut.requestReload()
        XCTAssertFalse(sut.isDirty)
        sut.updateText("edited")
        XCTAssertEqual(sut.save(), .saved)
        XCTAssertEqual(try String(contentsOf: other, encoding: .utf8), "edited")
        XCTAssertEqual(try String(contentsOf: target, encoding: .utf8), "old")
    }

    func testMovingRelativeLinkDoesNotAuthorizeADifferentTarget() throws {
        let original = try loadFile("old")
        let sub = tempDir.appendingPathComponent("sub")
        try FileManager.default.createDirectory(at: sub, withIntermediateDirectories: true)
        let other = sub.appendingPathComponent("a.md")
        try "old".write(to: other, atomically: true, encoding: .utf8)
        let link = tempDir.appendingPathComponent("alias.md")
        try FileManager.default.createSymbolicLink(atPath: link.path, withDestinationPath: "a.md")
        sut.load(url: link)
        sut.updateText("mine")
        let moved = sub.appendingPathComponent("alias.md")
        try sut.relocate(to: moved)
        XCTAssertEqual(moved.resolvingSymlinksInPath(), original.resolvingSymlinksInPath())

        try FileManager.default.removeItem(at: moved)
        try FileManager.default.createSymbolicLink(at: moved, withDestinationURL: other)
        XCTAssertEqual(sut.save(), .failed)
        XCTAssertTrue(sut.isDirty)
        XCTAssertEqual(try String(contentsOf: original, encoding: .utf8), "old")
        XCTAssertEqual(try String(contentsOf: other, encoding: .utf8), "old")
    }

    func testClosingOneOfTwoWindowsKeepsTheFileInTheRestoreList() throws {
        let a = try makeFile("a.md", in: tempDir, content: "A")
        let b = try makeFile("b.md", in: tempDir, content: "B")
        let store = OpenDocumentStore(defaults: defaults)
        let first = DocumentViewModel(openDocumentStore: store, settings: defaults)
        let second = DocumentViewModel(openDocumentStore: store, settings: defaults)
        XCTAssertTrue(first.load(url: a))
        XCTAssertTrue(second.load(url: a))
        XCTAssertTrue(sut.load(url: b))
        let firstWindow = NSWindow()
        let secondWindow = NSWindow()
        firstWindow.isReleasedWhenClosed = false
        secondWindow.isReleasedWhenClosed = false
        first.registerWindow(firstWindow)
        second.registerWindow(secondWindow)
        defer {
            DocumentWindowRegistry.shared.register(window: firstWindow, url: nil)
            DocumentWindowRegistry.shared.register(window: secondWindow, url: nil)
        }

        let close = { (model: DocumentViewModel, window: NSWindow) in
            WindowCloseInterceptor.Coordinator(documentVM: model).windowWillClose(
                Notification(name: NSWindow.willCloseNotification, object: window)
            )
        }
        close(first, firstWindow)
        XCTAssertEqual(Set(OpenDocumentStore(defaults: defaults).claimLaunchURLs().map(\.lastPathComponent)), ["a.md", "b.md"])
        close(second, secondWindow)
        XCTAssertEqual(OpenDocumentStore(defaults: defaults).claimLaunchURLs().map(\.lastPathComponent), ["b.md"])
    }

    func testSaveAsRefusesAFileOwnedByAnotherWindow() throws {
        let a = try makeFile("a.md", in: tempDir, content: "A")
        let b = try makeFile("b.md", in: tempDir, content: "B")
        let other = DocumentViewModel(openDocumentStore: OpenDocumentStore(defaults: defaults), settings: defaults)
        let owner = NSWindow()
        owner.isReleasedWhenClosed = false
        other.registerWindow(owner)
        defer { DocumentWindowRegistry.shared.register(window: owner, url: nil) }
        XCTAssertTrue(other.load(url: a))
        other.updateText("A draft")
        XCTAssertTrue(sut.load(url: b))
        sut.updateText("B draft")
        prompts.saveURL = a

        XCTAssertEqual(sut.saveAs(), .failed)
        XCTAssertEqual(other.text, "A draft")
        XCTAssertTrue(other.isDirty)
        XCTAssertEqual(sut.text, "B draft")
        XCTAssertTrue(sut.isDirty)
        XCTAssertEqual(sut.fileURL, b)
        XCTAssertEqual(try String(contentsOf: a, encoding: .utf8), "A")
    }

    func testSaveAsRejectsTargetReplacedWithLinkDuringWrite() throws {
        let destination = tempDir.appendingPathComponent("copy.md")
        let other = tempDir.appendingPathComponent("other.md")
        try "mine".write(to: other, atomically: true, encoding: .utf8)
        simulateCompetingWriter { url in
            try FileManager.default.removeItem(at: url)
            try FileManager.default.createSymbolicLink(at: url, withDestinationURL: other)
        }
        let original = try loadFile("original")
        sut.updateText("mine")
        try "prior version".write(to: destination, atomically: true, encoding: .utf8)
        prompts.saveURL = destination
        XCTAssertEqual(sut.saveAs(), .failed)
        XCTAssertEqual(sut.fileURL, original)
        XCTAssertTrue(sut.isDirty)
        XCTAssertEqual(sut.text, "mine")
        XCTAssertEqual(sut.errorMessage, NSLocalizedString("save_target_changed", comment: ""))
        XCTAssertEqual(try String(contentsOf: other, encoding: .utf8), "mine")
    }

    func testCloseKeepsEditsWhenSavedFileDisappearsBeforeVerification() throws {
        simulateCompetingWriter { try FileManager.default.removeItem(at: $0) }
        _ = try loadFile("original")
        sut.updateText("mine")
        prompts.choice = .save
        XCTAssertFalse(sut.confirmClose())
        XCTAssertTrue(sut.isDirty)
        XCTAssertEqual(sut.text, "mine")
        XCTAssertNotNil(sut.errorMessage)
    }

    func test_save_whenTheWriteFails_keepsTheEditsAndTheFile() throws {
        sut = DocumentViewModel(
            openDocumentStore: OpenDocumentStore(defaults: defaults),
            settings: defaults,
            prompts: prompts,
            writeDocument: { _, _ in throw CocoaError(.fileWriteOutOfSpace) }
        )
        let url = try loadFile("original")
        sut.updateText("mine")

        XCTAssertEqual(sut.save(), .failed)

        XCTAssertNotNil(sut.errorMessage)
        XCTAssertTrue(sut.isDirty)
        XCTAssertEqual(sut.text, "mine")
        XCTAssertEqual(try String(contentsOf: url, encoding: .utf8), "original")
    }

    private func simulateCompetingWriter(_ change: @escaping (URL) throws -> Void = {
        try "competing edit".write(to: $0, atomically: true, encoding: .utf8)
    }) {
        sut = DocumentViewModel(
            openDocumentStore: OpenDocumentStore(defaults: defaults),
            settings: defaults,
            prompts: prompts,
            writeDocument: { text, url in
                try text.write(to: url, atomically: true, encoding: .utf8)
                try change(url)
            }
        )
    }

    func testDirtyReloadClearsTransientReadErrorOnValidConflict() throws {
        let url = try loadFile("original")
        sut.updateText("mine")
        try Data([0xFF]).write(to: url)
        sut.fileDidChange()
        XCTAssertNotNil(sut.errorMessage)
        try "external".write(to: url, atomically: true, encoding: .utf8)
        sut.fileDidChange()
        XCTAssertNil(sut.errorMessage)
        XCTAssertTrue(sut.externalChangePending)
        XCTAssertEqual(sut.text, "mine")
        XCTAssertTrue(sut.isDirty)
    }

    func testRecoveryNoticeSurvivesWatcherUntilDismissed() throws {
        simulateCompetingWriter { try "original".write(to: $0, atomically: true, encoding: .utf8) }
        let url = try loadFile("original")
        sut.updateText("mine")
        XCTAssertEqual(sut.save(), .failed)
        let notice = try XCTUnwrap(sut.errorMessage)
        sut.fileDidChange()
        XCTAssertEqual(sut.errorMessage, notice)
        try Data([0xFF]).write(to: url)
        sut.fileDidChange()
        XCTAssertEqual(sut.errorMessage, notice)
        sut.errorMessage = nil
        sut.fileDidChange()
        XCTAssertNotNil(sut.errorMessage)
        XCTAssertNotEqual(sut.errorMessage, notice)
    }

    func testRecoveryCopyNeverOverwritesEarlierEdits() throws {
        simulateCompetingWriter()
        let url = try loadFile("theirs")
        let folder = tempDir.appendingPathComponent("links")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let link = folder.appendingPathComponent("alias.md")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: url)
        sut.load(url: link)
        let first = url.appendingPathExtension("quikan-conflict")
        try "prior".write(to: first, atomically: true, encoding: .utf8)
        sut.updateText("mine")
        XCTAssertEqual(sut.save(), .failed)
        XCTAssertEqual(try String(contentsOf: url, encoding: .utf8), "competing edit")
        XCTAssertEqual(try String(contentsOf: first, encoding: .utf8), "prior")
        let second = url.appendingPathExtension("quikan-conflict-2")
        XCTAssertEqual(try String(contentsOf: second, encoding: .utf8), "mine")
        sut.fileDidChange()
        XCTAssertTrue(sut.errorMessage?.contains(second.resolvingSymlinksInPath().path) == true)
        XCTAssertTrue(sut.isDirty)
    }

    func testRecoveryCopyFailureDoesNotClaimSuccess() throws {
        simulateCompetingWriter()
        let url = tempDir.appendingPathComponent(String(repeating: "a", count: 247) + ".md")
        try "theirs".write(to: url, atomically: true, encoding: .utf8)
        sut.load(url: url)
        sut.updateText("mine")
        XCTAssertEqual(sut.save(), .failed)
        XCTAssertEqual(try String(contentsOf: url, encoding: .utf8), "competing edit")
        sut.fileDidChange()
        XCTAssertEqual(sut.errorMessage, NSLocalizedString("save_conflict_copy_failed", comment: ""))
        XCTAssertTrue(sut.isDirty)
        XCTAssertEqual(sut.text, "mine")
        XCTAssertFalse(FileManager.default.fileExists(atPath: url.path + ".quikan-conflict"))
    }

    /// A watcher event for our own save can arrive after the user typed again.
    /// Nothing external happened, so no banner.
    func test_reload_diskUnchangedSinceLastSave_raisesNoBanner() throws {
        _ = try loadFile("one")
        sut.updateText("two")
        sut.save()
        sut.updateText("three")

        sut.reload()

        XCTAssertFalse(sut.externalChangePending)
        XCTAssertEqual(sut.text, "three")
        XCTAssertTrue(sut.isDirty)
    }

    /// With auto-reload off, the blocked save is the first time the conflict is
    /// seen, so it must offer a way to keep the edits.
    func test_save_blockedByExternalChange_raisesBanner() throws {
        let url = try loadFile("one")
        sut.updateText("mine")
        try "theirs".write(to: url, atomically: true, encoding: .utf8)

        sut.save()

        XCTAssertTrue(sut.externalChangePending)
        XCTAssertEqual(try String(contentsOf: url, encoding: .utf8), "theirs")
    }

    private func assertSaveRefused(_ url: URL, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertEqual(sut.save(), .failed, file: file, line: line)
        XCTAssertTrue(sut.externalChangePending, file: file, line: line)
        XCTAssertTrue(sut.isDirty, file: file, line: line)
        XCTAssertEqual(
            sut.errorMessage,
            String(format: NSLocalizedString("save_conflicts_with_external_change_format", comment: ""), url.lastPathComponent),
            file: file, line: line
        )
    }

    /// Writing would recreate the file and undo whoever deleted it. Only the
    /// outcome is checked: under /var, which links to /private/var, a deleted
    /// file resolves to another path and is refused as a changed target, and
    /// elsewhere the failed read would refuse it too.
    func test_save_afterFileWasDeleted_isRefused() throws {
        let url = try loadFile("one")
        sut.updateText("mine")
        try FileManager.default.removeItem(at: url)

        XCTAssertEqual(sut.save(), .failed)
        XCTAssertTrue(sut.externalChangePending)
        XCTAssertTrue(sut.isDirty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: url.path))
    }

    func test_save_overFileThatIsNoLongerText_isRefused() throws {
        let url = try loadFile("one")
        sut.updateText("mine")
        let binary = Data([0xC3, 0x28, 0xA0, 0xA1])
        try binary.write(to: url)

        assertSaveRefused(url)
        XCTAssertEqual(try Data(contentsOf: url), binary)
    }


    private func makeDirtyUntitled() {
        sut.newDocument()
        sut.updateText("draft")
    }

    func test_confirmClose_clean_asksNothing() {
        sut.newDocument()

        XCTAssertTrue(sut.confirmClose())
        XCTAssertEqual(prompts.questionCount, 0)
    }

    func test_confirmClose_saveThenCancelPanel_keepsDocument() {
        makeDirtyUntitled()
        prompts.choice = .save
        prompts.saveURL = nil

        XCTAssertFalse(sut.confirmClose())
        XCTAssertTrue(sut.isDirty)
    }

    func test_confirmClose_saveToChosenFile_writesAndCloses() throws {
        makeDirtyUntitled()
        prompts.choice = .save
        prompts.saveURL = tempDir.appendingPathComponent("new.md")

        XCTAssertTrue(sut.confirmClose())
        XCTAssertEqual(try String(contentsOf: XCTUnwrap(prompts.saveURL), encoding: .utf8), "draft")
    }

    func test_confirmClose_failedSave_keepsDocument() {
        makeDirtyUntitled()
        prompts.choice = .save
        prompts.saveURL = tempDir.appendingPathComponent("missing/new.md")

        XCTAssertFalse(sut.confirmClose())
        XCTAssertNotNil(sut.errorMessage)
    }

    func test_confirmClose_discardAndCancel() {
        makeDirtyUntitled()
        prompts.choice = .discard
        XCTAssertTrue(sut.confirmClose())
        prompts.choice = .cancel
        XCTAssertFalse(sut.confirmClose())
    }

    private func makeWindow(delegate: WindowCloseInterceptor.Coordinator) -> NSWindow {
        let window = NSWindow()
        window.isReleasedWhenClosed = false
        window.delegate = delegate
        return window
    }

    func test_quit_withUnsavedDocument_cancelKeepsAppRunning() {
        makeDirtyUntitled()
        let coordinator = WindowCloseInterceptor.Coordinator(documentVM: sut)
        let window = makeWindow(delegate: coordinator)
        defer { window.close() }

        XCTAssertEqual(AppDelegate.terminateReply(for: [window]), .terminateCancel)
        XCTAssertEqual(prompts.questionCount, 1)

        prompts.choice = .discard
        XCTAssertEqual(AppDelegate.terminateReply(for: [window]), .terminateNow)
    }

    func test_quit_asksAboutEveryWindow_notOnlyTheFirst() {
        makeDirtyUntitled()
        let clean = DocumentViewModel(
            openDocumentStore: OpenDocumentStore(defaults: defaults), settings: defaults, prompts: prompts
        )
        let first = WindowCloseInterceptor.Coordinator(documentVM: clean)
        let second = WindowCloseInterceptor.Coordinator(documentVM: sut)
        let windows = [makeWindow(delegate: first), makeWindow(delegate: second)]
        defer { windows.forEach { $0.close() } }

        XCTAssertEqual(AppDelegate.terminateReply(for: windows), .terminateCancel)
        XCTAssertEqual(prompts.questionCount, 1)
    }

    func test_quit_ignoresClosedWindows() {
        makeDirtyUntitled()
        let coordinator = WindowCloseInterceptor.Coordinator(documentVM: sut)
        let window = makeWindow(delegate: coordinator)
        coordinator.windowWillClose(Notification(name: NSWindow.willCloseNotification, object: window))

        XCTAssertEqual(AppDelegate.terminateReply(for: [window]), .terminateNow)
        XCTAssertEqual(prompts.questionCount, 0)
    }

    /// Finder tags are extended attributes; a save must carry them over.
    func testSaveKeepsExtendedAttributes() throws {
        let url = try loadFile("old")
        XCTAssertEqual(setxattr(url.path, "com.example.tag", "x", 1, 0, 0), 0)
        let past = Date(timeIntervalSinceNow: -3600)
        try FileManager.default.setAttributes([.modificationDate: past, .posixPermissions: 0o640], ofItemAtPath: url.path)
        sut.updateText("new")

        XCTAssertEqual(sut.save(), .saved)

        XCTAssertEqual(getxattr(url.path, "com.example.tag", nil, 0, 0, 0), 1)
        let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
        XCTAssertEqual(attributes[.posixPermissions] as? Int, 0o640)
        XCTAssertGreaterThan(try XCTUnwrap(attributes[.modificationDate] as? Date), past.addingTimeInterval(1800))
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: tempDir.path), ["a.md"])
    }

    func testOnlyTheFirstByteOrderMarkIsConsumed() throws {
        let bom = Data([0xEF, 0xBB, 0xBF])
        for count in 0...2 {
            let prefix = (0..<count).reduce(into: Data()) { bytes, _ in bytes.append(bom) }
            let url = tempDir.appendingPathComponent("bom-\(count).md")
            try (prefix + Data("a".utf8)).write(to: url)
            sut.load(url: url)
            sut.updateText(sut.text + "!")
            XCTAssertEqual(sut.save(), .saved)
            XCTAssertEqual(try Data(contentsOf: url), prefix + Data("a!".utf8))
        }
    }

    func testSaveKeepsTheBOMAndCRLFLineEndings() throws {
        let url = tempDir.appendingPathComponent("a.md")
        try Data("\u{FEFF}one\r\ntwo\r\n".utf8).write(to: url)
        sut.load(url: url)
        XCTAssertEqual(sut.text, "one\r\ntwo\r\n")
        sut.updateText("one\nnew\r\ntwo\r\n") // the editor types a bare LF

        XCTAssertEqual(sut.save(), .saved)
        XCTAssertEqual(try Data(contentsOf: url), Data("\u{FEFF}one\r\nnew\r\ntwo\r\n".utf8))

        // Our own write is not an external change, and the next save is not a conflict.
        sut.updateText("one\nnewer\r\ntwo\r\n")
        sut.fileDidChange()
        XCTAssertFalse(sut.externalChangePending)
        XCTAssertEqual(sut.save(), .saved)
    }

    func testSaveLeavesMixedLineEndingsAlone() throws {
        let url = try loadFile("a\r\nb\nc")
        sut.updateText("a\r\nb\nc!")
        XCTAssertEqual(sut.save(), .saved)
        XCTAssertEqual(try Data(contentsOf: url), Data("a\r\nb\nc!".utf8))
    }

    func testUndoToTheSavePointDoesNotPromptToClose() throws {
        let url = try loadFile("A")
        sut.updateText("AB")
        XCTAssertTrue(sut.isDirty)
        sut.updateText("A")
        XCTAssertTrue(sut.confirmClose())
        XCTAssertEqual(prompts.questionCount, 0)

        sut.newDocument(duplicating: sut.duplicate)
        sut.updateText("AB")
        sut.updateText("A")
        XCTAssertFalse(sut.confirmClose())
        prompts.saveURL = tempDir.appendingPathComponent("copy.md")
        XCTAssertEqual(sut.save(), .saved)
        sut.updateText("AB")
        sut.updateText("A")
        XCTAssertTrue(sut.confirmClose())
        XCTAssertEqual(try String(contentsOf: url, encoding: .utf8), "A")
    }

    func testUnreadableConflictKeepsTheDraftAvailableForSaveAs() throws {
        let url = try loadFile("A")
        sut.updateText("draft")
        try "B".write(to: url, atomically: true, encoding: .utf8)
        XCTAssertEqual(sut.save(), .failed)
        let files = FileManager.default
        try files.setAttributes([.posixPermissions: 0o000], ofItemAtPath: url.path)
        defer { try? files.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path) }
        guard !files.isReadableFile(atPath: url.path) else { throw XCTSkip("The test process can read mode 000 files") }

        sut.keepEditsOverExternalChange()
        XCTAssertEqual(sut.save(), .failed)
        XCTAssertEqual(sut.text, "draft")
        XCTAssertTrue(sut.isDirty)
        let recovery = tempDir.appendingPathComponent("recovered.md")
        prompts.saveURL = recovery
        XCTAssertEqual(sut.saveAs(), .saved)
        XCTAssertEqual(try String(contentsOf: recovery, encoding: .utf8), "draft")
        try files.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
        XCTAssertEqual(try String(contentsOf: url, encoding: .utf8), "B")
    }

    func testOversizedReplacementRequiresSaveAsAndPreservesTheDraft() throws {
        let url = try loadFile("A")
        sut.updateText("draft")
        try "B".write(to: url, atomically: true, encoding: .utf8)
        XCTAssertEqual(sut.save(), .failed)
        XCTAssertTrue(sut.externalChangePending)

        let file = try FileHandle(forWritingTo: url)
        try file.truncate(atOffset: 129_000_000)
        try file.close()
        sut.keepEditsOverExternalChange()
        XCTAssertFalse(sut.externalChangePending)
        XCTAssertEqual(sut.save(), .failed)
        XCTAssertFalse(sut.externalChangePending)
        XCTAssertEqual(sut.errorMessage, SaveCoordinationError().localizedDescription)

        let recovery = tempDir.appendingPathComponent("recovered.md")
        prompts.saveURL = recovery
        XCTAssertEqual(sut.saveAs(), .saved)
        XCTAssertEqual(try String(contentsOf: recovery, encoding: .utf8), "draft")
        let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
        XCTAssertEqual(attributes[.size] as? Int, 129_000_000)
    }

    func testDeletionThroughAnEquivalentPathCanBeRecreatedAfterKeep() throws {
        let folder = URL(fileURLWithPath: "/private/tmp", isDirectory: true)
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        let files = FileManager.default
        try files.createDirectory(at: folder, withIntermediateDirectories: false)
        defer { try? files.removeItem(at: folder) }
        let url = try makeFile("a.md", in: folder, content: "original")
        XCTAssertTrue(sut.load(url: url))
        sut.updateText("draft")

        try files.removeItem(at: url)
        XCTAssertEqual(sut.save(), .failed)
        XCTAssertEqual(sut.externalChange, .contents)
        sut.keepEditsOverExternalChange()
        XCTAssertEqual(sut.save(), .saved)
        XCTAssertEqual(try String(contentsOf: url, encoding: .utf8), "draft")
    }

    func testKeepingPreviouslyCleanTextProtectsItOnClose() throws {
        defaults.set(false, forKey: DocumentViewModel.autoReloadKey)
        let url = try loadFile("A")
        try "B".write(to: url, atomically: true, encoding: .utf8)
        XCTAssertFalse(sut.isDirty)
        XCTAssertEqual(sut.save(), .failed)
        sut.keepEditsOverExternalChange()
        XCTAssertEqual(sut.text, "A")
        XCTAssertTrue(sut.isDirty)
        XCTAssertFalse(sut.confirmClose())
        XCTAssertEqual(prompts.questionCount, 1)
        XCTAssertEqual(try String(contentsOf: url, encoding: .utf8), "B")
    }

    func testKeepDoesNotAuthorizeAnUnseenExternalVersion() throws {
        let url = try loadFile("A")
        sut.updateText("draft")
        try "B".write(to: url, atomically: true, encoding: .utf8)
        XCTAssertEqual(sut.save(), .failed)
        try "C".write(to: url, atomically: true, encoding: .utf8)
        // Deliver the watcher result before pressing the existing Keep button.
        sut.fileDidChange()
        sut.keepEditsOverExternalChange()
        XCTAssertEqual(sut.save(), .failed)
        XCTAssertEqual(try String(contentsOf: url, encoding: .utf8), "C")
        XCTAssertEqual(sut.text, "draft")
        sut.keepEditsOverExternalChange()
        XCTAssertEqual(sut.save(), .saved)
    }

    func testSaveAsChecksTheVersionAfterTheReplacementQuestion() throws {
        let target = tempDir.appendingPathComponent("copy.md")
        try "B".write(to: target, atomically: true, encoding: .utf8)
        sut.newDocument()
        sut.updateText("draft")
        prompts.saveURL = target
        var questions = 0
        prompts.replace = { url in
            questions += 1
            if questions == 2 { return false }
            do {
                try "C".write(to: url, atomically: true, encoding: .utf8)
                return true
            } catch {
                XCTFail("could not simulate competing save: \(error)")
                return false
            }
        }
        XCTAssertEqual(sut.saveAs(), .cancelled)
        XCTAssertEqual(questions, 2)
        XCTAssertEqual(try String(contentsOf: target, encoding: .utf8), "C")
        XCTAssertEqual(sut.text, "draft")
        XCTAssertTrue(sut.isDirty)
    }

    func testKeepAfterDeleteLetsTheNextSaveRecreateTheFile() throws {
        let url = try loadFile("old")
        sut.updateText("mine")
        try FileManager.default.removeItem(at: url)
        XCTAssertEqual(sut.save(), .failed)

        sut.keepEditsOverExternalChange()

        XCTAssertEqual(sut.save(), .saved)
        XCTAssertEqual(try String(contentsOf: url, encoding: .utf8), "mine")
    }

    /// Consent covers the deletion seen, not a file that appears afterwards.
    func testKeepAfterDeleteStillRefusesARecreatedFile() throws {
        let url = try loadFile("old")
        sut.updateText("mine")
        try FileManager.default.removeItem(at: url)
        XCTAssertEqual(sut.save(), .failed)
        sut.keepEditsOverExternalChange()
        try "someone else".write(to: url, atomically: true, encoding: .utf8)

        XCTAssertEqual(sut.save(), .failed)
        XCTAssertEqual(try String(contentsOf: url, encoding: .utf8), "someone else")
    }

    func testKeepOverUndecodableContentsLetsTheNextSaveReplaceThem() throws {
        let url = try loadFile("old")
        sut.updateText("mine")
        try Data([0xFF, 0xFE, 0x00]).write(to: url)
        XCTAssertEqual(sut.save(), .failed)

        sut.keepEditsOverExternalChange()

        XCTAssertEqual(sut.save(), .saved)
        XCTAssertEqual(try String(contentsOf: url, encoding: .utf8), "mine")
    }

    /// Swift's == treats NFC and NFD as equal; the bytes on disk are not.
    func testNormalizationOnlyChangesAreSavedAndReloaded() throws {
        let nfc = "caf\u{00E9}", nfd = "cafe\u{0301}"
        let url = try loadFile(nfc)

        sut.updateText(nfd)
        XCTAssertTrue(sut.isDirty)
        XCTAssertEqual(sut.save(), .saved)
        XCTAssertEqual(try Data(contentsOf: url), Data(nfd.utf8))

        try nfc.write(to: url, atomically: true, encoding: .utf8)
        sut.reload()
        XCTAssertEqual(Array(sut.text.utf8), Array(nfc.utf8))
    }

    func testSaveAsReplacesTheOldFileInTheRestoreList() throws {
        _ = try loadFile("a")
        prompts.saveURL = tempDir.appendingPathComponent("new.md")

        XCTAssertEqual(sut.saveAs(), .saved)

        let restored = OpenDocumentStore(defaults: defaults).claimLaunchURLs().map(\.lastPathComponent)
        XCTAssertEqual(restored, ["new.md"])
    }

    // MARK: - Replace

    private func nextLaunch() -> [String] {
        OpenDocumentStore(defaults: defaults).claimLaunchURLs().map(\.lastPathComponent)
    }

    func test_replace_showsTheFileAndTakesTheOldOnesPlaceInTheRestoreList() throws {
        let old = try loadFile("a")
        let other = tempDir.appendingPathComponent("other.md")
        try "# other".write(to: other, atomically: true, encoding: .utf8)
        let number = sut.documentNumber

        XCTAssertTrue(sut.replace(with: other))

        XCTAssertNotEqual(old, other)
        XCTAssertEqual(sut.fileURL, other)
        XCTAssertEqual(sut.text, "# other")
        XCTAssertEqual(prompts.questionCount, 0)
        XCTAssertGreaterThan(sut.documentNumber, number)
        XCTAssertEqual(nextLaunch(), ["other.md"])
    }

    func test_replace_withUnsavedEdits_asksFirst() throws {
        let old = try loadFile("a")
        let other = tempDir.appendingPathComponent("other.md")
        try "# other".write(to: other, atomically: true, encoding: .utf8)
        sut.updateText("edited")

        prompts.choice = .cancel
        XCTAssertFalse(sut.replace(with: other))
        XCTAssertEqual(sut.fileURL, old)
        XCTAssertEqual(sut.text, "edited")
        XCTAssertTrue(sut.isDirty)

        prompts.choice = .save
        XCTAssertTrue(sut.replace(with: other))
        XCTAssertEqual(try String(contentsOf: old, encoding: .utf8), "edited")
        XCTAssertEqual(sut.text, "# other")
        XCTAssertFalse(sut.isDirty)
        XCTAssertEqual(prompts.questionCount, 2)
    }

    /// Discard was chosen, but there is nothing to put in the document's place.
    func test_replace_withAFileThatCannotBeRead_keepsTheDocumentAndItsEdits() throws {
        let old = try loadFile("a")
        sut.updateText("edited")
        prompts.choice = .discard

        XCTAssertFalse(sut.replace(with: tempDir.appendingPathComponent("missing.md")))

        XCTAssertNotNil(sut.errorMessage)
        XCTAssertEqual(sut.fileURL, old)
        XCTAssertEqual(sut.text, "edited")
        XCTAssertTrue(sut.isDirty)
        XCTAssertEqual(nextLaunch(), [old.lastPathComponent])
    }

    func test_replace_withAFileOpenInAnotherWindow_showsThatWindow() throws {
        let old = try loadFile("a")
        let other = tempDir.appendingPathComponent("other.md")
        try "# other".write(to: other, atomically: true, encoding: .utf8)
        sut.updateText("edited")
        let window = NSWindow()
        window.isReleasedWhenClosed = false
        DocumentWindowRegistry.shared.register(window: window, url: other)
        defer { DocumentWindowRegistry.shared.register(window: window, url: nil) }
        var asked: URL?
        let token = NotificationCenter.default.addObserver(forName: .openDocumentInWindow, object: nil, queue: nil) {
            asked = $0.object as? URL
        }
        defer { NotificationCenter.default.removeObserver(token) }

        XCTAssertFalse(sut.replace(with: other))

        XCTAssertEqual(asked, other)
        XCTAssertEqual(sut.fileURL, old)
        XCTAssertEqual(prompts.questionCount, 0, "the edits are not at risk")
    }

    // MARK: - what was typed a moment ago

    /// An editor on `sut`. A test that types and goes on without a pause is as
    /// fast as two key presses that wait for a busy app.
    private func openEditor() async throws -> (NSWindow, NSTextView) {
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 500, height: 300),
                              styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        let host = NSHostingView(rootView: MarkdownEditorView(
            documentVM: sut, previewFontSize: 14, editorSearch: EditorSearchController()))
        window.contentView = host
        addTeardownBlock { @MainActor in window.close() }
        window.makeKeyAndOrderFront(nil)
        func textView(in view: NSView) -> NSTextView? {
            (view as? NSTextView) ?? view.subviews.lazy.compactMap { textView(in: $0) }.first
        }
        try await waitUntil { textView(in: host)?.string == self.sut.text }
        let found = try XCTUnwrap(textView(in: host))
        window.makeFirstResponder(found)
        return (window, found)
    }

    private func type(_ text: String, into textView: NSTextView) {
        textView.insertText(text, replacementRange: NSRange(location: 0, length: 0))
    }

    func test_saveAndSaveAs_writeTheLastKeystroke() async throws {
        let file = try loadFile("old")
        let (_, textView) = try await openEditor()
        type("7", into: textView)
        XCTAssertEqual(sut.save(), .saved)
        XCTAssertEqual(try String(contentsOf: file, encoding: .utf8), "7old")

        let other = tempDir.appendingPathComponent("other.md")
        prompts.saveURL = other
        type("8", into: textView)
        XCTAssertEqual(sut.saveAs(), .saved)
        XCTAssertEqual(try String(contentsOf: other, encoding: .utf8), "87old")
        XCTAssertFalse(sut.isDirty)
    }

    func test_closeQuitAndAnotherFile_askAboutTheLastKeystroke() async throws {
        let file = try loadFile("old")
        let other = try makeFile("other.md", in: tempDir)
        let (window, textView) = try await openEditor()
        let coordinator = WindowCloseInterceptor.Coordinator(documentVM: sut)
        for (name, leave) in [
            ("close", { coordinator.windowShouldClose(window) }),
            ("quit", {
                let delegate = window.delegate
                defer { window.delegate = delegate }
                window.delegate = coordinator
                return AppDelegate.terminateReply(for: [window]) == .terminateNow
            }),
            ("another file", { self.sut.replace(with: other) }),
        ] as [(String, () -> Bool)] {
            XCTAssertTrue(coordinator.windowShouldClose(window), "nothing was typed")
            let asked = prompts.questionCount
            type("7", into: textView)
            XCTAssertFalse(leave(), name)
            XCTAssertEqual(prompts.questionCount, asked + 1, name)
            XCTAssertEqual(sut.fileURL, file, name)
            XCTAssertEqual(sut.save(), .saved)
        }
        XCTAssertEqual(try String(contentsOf: file, encoding: .utf8), "777old")
    }

    func test_reload_doesNotDropTheLastKeystroke() async throws {
        let file = try loadFile("old")
        let (_, textView) = try await openEditor()
        try "from disk".write(to: file, atomically: true, encoding: .utf8)
        type("7", into: textView)
        sut.fileDidChange()
        XCTAssertEqual(sut.externalChange, .contents)
        sut.requestReload()
        XCTAssertEqual(prompts.questionCount, 1)
        // Whatever else is on its way to the editor has arrived after this.
        type("8", into: textView)
        try await waitUntil { self.sut.text == "87old" }
        XCTAssertEqual(textView.string, "87old")
    }

    /// Text that an input method is still composing is in the editor, so it is saved, and the composition goes on.
    func test_saveDuringComposition_keepsTheComposition() async throws {
        let file = try loadFile("old")
        let (_, textView) = try await openEditor()
        textView.setMarkedText("\u{306B}", selectedRange: NSRange(location: 1, length: 0),
                               replacementRange: NSRange(location: 3, length: 0))
        XCTAssertEqual(sut.save(), .saved)
        XCTAssertEqual(try String(contentsOf: file, encoding: .utf8), "old\u{306B}")
        XCTAssertEqual(textView.markedRange(), NSRange(location: 3, length: 1))
        textView.insertText("\u{4E8C}", replacementRange: NSRange(location: NSNotFound, length: 0))
        XCTAssertFalse(textView.hasMarkedText())
        XCTAssertEqual(sut.save(), .saved)
        XCTAssertEqual(try String(contentsOf: file, encoding: .utf8), "old\u{4E8C}")
    }
}
