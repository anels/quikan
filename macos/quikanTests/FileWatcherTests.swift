import XCTest
@testable import Quikan

final class FileWatcherTests: XCTestCase {
    var sut: FileWatcher!
    var tempDirectory: URL!

    override func setUp() async throws {
        try await super.setUp()
        // Shorter than the production 0.15s; the reload behavior does not depend on it.
        sut = FileWatcher(debounceDelay: 0.05)
        tempDirectory = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: tempDirectory, withIntermediateDirectories: true)
    }

    override func tearDown() async throws {
        sut.stop()
        sut = nil
        try? FileManager.default.removeItem(at: tempDirectory)
        tempDirectory = nil
        try await super.tearDown()
    }


    /// Writes in place, keeping the same inode — TextEdit, `echo >>`, vim with
    /// `backupcopy=yes`.
    private func saveInPlace(_ file: URL, _ content: String) throws {
        let descriptor = open(file.path, O_WRONLY | O_TRUNC)
        guard descriptor != -1 else { throw CocoaError(.fileWriteUnknown) }
        defer { close(descriptor) }
        _ = content.withCString { write(descriptor, $0, strlen($0)) }
    }

    /// Writes a temporary file and renames it over the original, replacing the
    /// inode — VS Code, NSDocument, and the app's own `save()`.
    private func saveAtomically(_ file: URL, _ content: String) throws {
        let temporary = file.deletingLastPathComponent()
            .appendingPathComponent(".tmp-\(UUID().uuidString)")
        try content.write(to: temporary, atomically: false, encoding: .utf8)
        _ = try FileManager.default.replaceItemAt(file, withItemAt: temporary)
    }

    /// Renames the original away and creates a new file in its place — vim with
    /// its default `backupcopy=no`.
    private func saveViaBackup(_ file: URL, _ content: String) throws {
        let backup = file.appendingPathExtension("bak")
        try? FileManager.default.removeItem(at: backup)
        try FileManager.default.moveItem(at: file, to: backup)
        try content.write(to: file, atomically: false, encoding: .utf8)
        try? FileManager.default.removeItem(at: backup)
    }

    /// Counts change notifications, since the watcher coalesces bursts.
    private func expectChange(count: Int = 1) -> XCTestExpectation {
        let expectation = expectation(description: "file change reported")
        expectation.expectedFulfillmentCount = count
        sut.onChange = { expectation.fulfill() }
        return expectation
    }


    func test_onChange_repeatedInPlaceSaves_firesEveryTime() throws {
        let file = try makeFile("doc.md", in: tempDirectory, content: "# v0")
        sut.start(url: file)

        for round in 1 ... 3 {
            let changed = expectChange()
            try saveInPlace(file, "# v\(round)")

            wait(for: [changed], timeout: 5)
        }
    }

    /// The original bug: an atomic save replaces the inode, so a descriptor
    /// opened on the old one stops receiving events after the first save.
    func test_onChange_repeatedAtomicSaves_firesEveryTime() throws {
        let file = try makeFile("doc.md", in: tempDirectory, content: "# v0")
        sut.start(url: file)

        for round in 1 ... 3 {
            let changed = expectChange()
            try saveAtomically(file, "# v\(round)")

            wait(for: [changed], timeout: 5)
        }
    }

    func test_onChange_repeatedBackupRenameSaves_firesEveryTime() throws {
        let file = try makeFile("doc.md", in: tempDirectory, content: "# v0")
        sut.start(url: file)

        for round in 1 ... 3 {
            let changed = expectChange()
            try saveViaBackup(file, "# v\(round)")

            wait(for: [changed], timeout: 5)
        }
    }


    func test_onChange_replacedByAFileThatCannotBeOpened_reportsOnce() throws {
        let file = try makeFile("doc.md", in: tempDirectory, content: "# v0")
        sut.start(url: file)
        let locked = tempDirectory.appendingPathComponent("locked.md")
        try "# v1".write(to: locked, atomically: false, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: locked.path)
        let replaced = expectChange()
        XCTAssertEqual(rename(locked.path, file.path), 0)
        wait(for: [replaced], timeout: 5)

        let again = expectChange()
        again.isInverted = true
        try "x".write(to: tempDirectory.appendingPathComponent("other.md"), atomically: false, encoding: .utf8)
        wait(for: [again], timeout: 0.5)
    }

    /// The document may be a link to a file in another folder.
    private func makeLink() throws -> (link: URL, target: URL) {
        let folder = tempDirectory.appendingPathComponent("elsewhere")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let target = folder.appendingPathComponent("target.md")
        try "# v0".write(to: target, atomically: false, encoding: .utf8)
        let link = tempDirectory.appendingPathComponent("link.md")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: target)
        return (link, target)
    }

    func test_onChange_targetOfALinkDeletedAndRestored_keepsReporting() throws {
        let (link, target) = try makeLink()
        sut.start(url: link)
        let gone = expectChange()
        try FileManager.default.removeItem(at: target)
        wait(for: [gone], timeout: 5)

        let back = expectChange()
        try "# back".write(to: target, atomically: false, encoding: .utf8)
        wait(for: [back], timeout: 5)

        let changed = expectChange()
        try saveInPlace(target, "# after")
        wait(for: [changed], timeout: 5)
    }

    func test_onChange_linkPointedElsewhere_followsIt() throws {
        let (link, _) = try makeLink()
        let folder = tempDirectory.appendingPathComponent("third")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let other = folder.appendingPathComponent("other.md")
        try "# other".write(to: other, atomically: false, encoding: .utf8)
        sut.start(url: link)

        let pointed = expectChange()
        let next = tempDirectory.appendingPathComponent("next")
        try FileManager.default.createSymbolicLink(at: next, withDestinationURL: other)
        XCTAssertEqual(rename(next.path, link.path), 0)
        wait(for: [pointed], timeout: 5)

        let changed = expectChange()
        try saveInPlace(other, "# after")
        wait(for: [changed], timeout: 5)
        // The new target's folder is watched too.
        let gone = expectChange()
        try FileManager.default.removeItem(at: other)
        wait(for: [gone], timeout: 5)
        let back = expectChange()
        try "# back".write(to: other, atomically: false, encoding: .utf8)
        wait(for: [back], timeout: 5)
    }

    func test_onChange_afterAtomicSave_readsUpdatedContent() throws {
        let file = try makeFile("doc.md", in: tempDirectory, content: "# old")
        var readBack: String?
        let changed = expectation(description: "second save reported")
        sut.onChange = {
            readBack = try? String(contentsOf: file, encoding: .utf8)
            if readBack == "# newest" { changed.fulfill() }
        }
        sut.start(url: file)

        try saveAtomically(file, "# newer")
        try saveAtomically(file, "# newest")

        wait(for: [changed], timeout: 5)
        XCTAssertEqual(readBack, "# newest")
    }


    func test_onChange_fileDeletedAndRecreated_keepsReporting() throws {
        let file = try makeFile("doc.md", in: tempDirectory, content: "# v0")
        sut.start(url: file)

        let recreated = expectChange()
        try FileManager.default.removeItem(at: file)
        try "# recreated".write(to: file, atomically: false, encoding: .utf8)
        wait(for: [recreated], timeout: 5)

        let changed = expectChange()
        try saveInPlace(file, "# after recreation")

        wait(for: [changed], timeout: 5)
    }

    /// A branch switch or a cloud sync can keep the file away for seconds. The
    /// directory is watched precisely because a path that does not exist cannot
    /// be watched itself.
    func test_onChange_fileReturnsAfterLongAbsence_isReported() throws {
        let file = try makeFile("doc.md", in: tempDirectory, content: "# v0")
        sut.start(url: file)

        let removed = expectChange()
        try FileManager.default.removeItem(at: file)
        wait(for: [removed], timeout: 5)

        // Far longer than any fixed retry budget would allow
        Thread.sleep(forTimeInterval: 4)
        let returned = expectChange()
        try "# back again".write(to: file, atomically: false, encoding: .utf8)

        wait(for: [returned], timeout: 5)
    }


    /// Callers read the file and then start watching, so an attach that took
    /// effect asynchronously would miss a write landing in between.
    func test_start_writeImmediatelyAfterwards_isNotMissed() throws {
        let file = try makeFile("doc.md", in: tempDirectory, content: "# v0")
        sut.start(url: file)
        let changed = expectChange()

        // No pause between start() and the write
        try saveInPlace(file, "# right after start")

        wait(for: [changed], timeout: 5)
    }

    func test_stop_afterwardsChangesAreNotReported() throws {
        let file = try makeFile("doc.md", in: tempDirectory, content: "# v0")
        var reported = false
        sut.onChange = { reported = true }
        sut.start(url: file)

        sut.stop()
        try saveInPlace(file, "# after stop")

        let settled = expectation(description: "waited past the debounce")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { settled.fulfill() }
        wait(for: [settled], timeout: 5)
        XCTAssertFalse(reported)
    }

    func test_start_switchingDocumentDuringAtomicSave_watchesOnlyTheNewFile() throws {
        let fileA = tempDirectory.appendingPathComponent("a.md")
        let fileB = tempDirectory.appendingPathComponent("b.md")
        try "# A".write(to: fileA, atomically: false, encoding: .utf8)
        try "# B".write(to: fileB, atomically: false, encoding: .utf8)

        var reports = 0
        sut.onChange = { reports += 1 }
        sut.start(url: fileA)
        try saveAtomically(fileA, "# A changed")

        // The document switches while the save is still settling
        sut.stop()
        sut.start(url: fileB)

        let settled = expectation(description: "waited past the debounce")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
            try? self.saveAtomically(fileA, "# A again")
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { settled.fulfill() }
        }

        // Touching A must not wake a watcher pointed at B
        wait(for: [settled], timeout: 10)
        XCTAssertEqual(reports, 0)

        // B is watched: without this, a watcher of nothing would pass.
        let reported = expectation(description: "reported a change to B")
        sut.onChange = { reported.fulfill() }
        try saveAtomically(fileB, "# B changed")
        wait(for: [reported], timeout: 10)
    }

    func test_startStopCycles_doNotLeakFileDescriptors() throws {
        let file = try makeFile("doc.md", in: tempDirectory, content: "# v0")
        sut.start(url: file)
        // The counter must see the watcher's own descriptors (file + directory),
        // or the leak check below would pass without measuring anything.
        XCTAssertEqual(watcherDescriptorCount(for: file), 2)
        sut.stop()

        let settled = expectation(description: "cancel handlers drained")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { settled.fulfill() }
        wait(for: [settled], timeout: 5)
        let baseline = watcherDescriptorCount(for: file)

        for _ in 0 ..< 30 {
            sut.start(url: file)
            sut.stop()
        }
        let drained = expectation(description: "cancel handlers drained again")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { drained.fulfill() }
        wait(for: [drained], timeout: 5)

        XCTAssertEqual(watcherDescriptorCount(for: file), baseline)
    }

    /// Counts the descriptors open on the watched file or its directory — the
    /// only ones the watcher opens. Counting every descriptor in the process
    /// picked up unrelated ones, such as AppKit writing the test host's saved
    /// window state, and failed the test without any leak.
    private func watcherDescriptorCount(for file: URL) -> Int {
        // F_GETPATH reports the real path (/private/var/...). realpath matches
        // it, whereas resolvingSymlinksInPath() strips the /private prefix.
        let targets = Set([file, file.deletingLastPathComponent()].compactMap { url -> String? in
            guard let resolved = realpath(url.path, nil) else { return nil }
            defer { free(resolved) }
            return String(cString: resolved)
        })
        return (Int32(0) ..< Int32(256)).filter { descriptor in
            guard fcntl(descriptor, F_GETFD) != -1 else { return false }
            var path = [CChar](repeating: 0, count: Int(MAXPATHLEN))
            guard fcntl(descriptor, F_GETPATH, &path) != -1 else { return false }
            return targets.contains(String(cString: path))
        }.count
    }
}
