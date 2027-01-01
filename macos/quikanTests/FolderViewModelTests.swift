import XCTest
@testable import Quikan

@MainActor
final class FolderViewModelTests: XCTestCase {
    private func makeFolder(_ names: String...) throws -> URL {
        let root = try makeTemporaryDirectory()
        for name in names { try write(name, in: root) }
        return root
    }

    private func write(_ name: String, in root: URL) throws {
        let url = root.appendingPathComponent(name)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try "text".write(to: url, atomically: true, encoding: .utf8)
    }

    private func shown(_ folder: FolderViewModel) -> [String] {
        folder.rows.map { String(repeating: "  ", count: $0.depth) + $0.entry.name }
    }

    func test_open_showsTheFirstLevel() async throws {
        let sut = FolderViewModel()
        XCTAssertEqual(sut.rows, [])

        sut.open(try makeFolder("b.md", "notes/a.md"))
        await sut.settled()

        XCTAssertEqual(shown(sut), ["notes", "b.md"])
        XCTAssertNil(sut.files, "the whole folder is read only when something needs it")
    }

    func test_toggle_showsAndHidesWhatIsInAFolder() async throws {
        let sut = FolderViewModel()
        sut.open(try makeFolder("b.md", "notes/a.md", "notes/deep/c.md"))
        await sut.settled()

        sut.toggle("notes")
        await sut.settled()
        sut.toggle("notes/deep")
        await sut.settled()
        XCTAssertEqual(shown(sut), ["notes", "  deep", "    c.md", "  a.md", "b.md"])

        sut.toggle("notes")
        XCTAssertEqual(shown(sut), ["notes", "b.md"])
        sut.toggle("notes")
        XCTAssertEqual(shown(sut), ["notes", "  deep", "    c.md", "  a.md", "b.md"])
        await sut.settled()
    }

    func test_filter_listsMatchesFromEveryLevel() async throws {
        let sut = FolderViewModel()
        sut.open(try makeFolder("b.md", "notes/alpha.md", "notes/beta.md"))
        await sut.settled()

        sut.filter = " alp "
        await sut.settled()
        XCTAssertEqual(sut.rows.map(\.entry.path), ["notes/alpha.md"])

        sut.filter = " "
        XCTAssertEqual(shown(sut), ["notes", "b.md"])
    }

    func test_refresh_findsNewFilesAndKeepsFoldersOpen() async throws {
        let root = try makeFolder("b.md", "notes/a.md")
        let sut = FolderViewModel()
        sut.open(root)
        sut.toggle("notes")
        sut.filter = "new"
        await sut.settled()
        XCTAssertEqual(sut.rows, [])

        try write("new.md", in: root)
        try write("notes/new too.md", in: root)
        sut.refresh()
        await sut.settled()

        XCTAssertEqual(sut.rows.map(\.entry.path), ["new.md", "notes/new too.md"])
        sut.filter = ""
        XCTAssertEqual(shown(sut), ["notes", "  a.md", "  new too.md", "b.md", "new.md"])
    }

    func test_refresh_ofAFolderThatIsGone_keepsTheTreeAndSaysNothing() async throws {
        let root = try makeFolder("a.md")
        let sut = FolderViewModel()
        sut.open(root)
        await sut.settled()

        try FileManager.default.removeItem(at: root)
        sut.refresh()
        await sut.settled()

        XCTAssertEqual(shown(sut), ["a.md"])
        XCTAssertNil(sut.errorMessage)
    }

    func test_toggle_ofAFolderThatIsGone_saysSoAndStaysClosed() async throws {
        let root = try makeFolder("a.md", "notes/b.md")
        let sut = FolderViewModel()
        sut.open(root)
        await sut.settled()

        try FileManager.default.removeItem(at: root.appendingPathComponent("notes"))
        sut.toggle("notes")
        await sut.settled()

        XCTAssertNotNil(sut.errorMessage)
        XCTAssertFalse(sut.rows[0].isExpanded)
    }

    /// The window coming to the front reads again, which must not swallow the answer.
    func test_refresh_whileAFolderIsBeingOpened_stillSaysWhenThatFails() async throws {
        let sut = FolderViewModel()
        sut.open(try makeTemporaryDirectory().appendingPathComponent("gone"))
        sut.refresh()
        await sut.settled()

        XCTAssertNotNil(sut.errorMessage)

        sut.errorMessage = nil
        sut.refresh()
        await sut.settled()
        XCTAssertNil(sut.errorMessage, "said once")
    }

    func test_readFiles_duringAWalk_walksAgain() async throws {
        let root = try makeFolder("a.md")
        let sut = FolderViewModel()
        sut.open(root)
        var lists: [[String]] = []
        let changes = sut.$files.sink { list in
            guard let list else { return }
            lists.append(list.files.map(\.path))
            // New since the walk that found this list.
            if lists.count == 1 { try? self.write("b.md", in: root) }
        }
        defer { changes.cancel() }

        sut.readFiles()
        sut.readFiles()
        await sut.settled()

        XCTAssertEqual(lists, [["a.md"], ["a.md", "b.md"]])
    }

    func test_open_anotherFolder_startsOver() async throws {
        let sut = FolderViewModel()
        sut.open(try makeFolder("old.md", "notes/a.md"))
        sut.toggle("notes")
        sut.filter = "old"

        // Without waiting: what the first folder still answers must not show.
        sut.open(try makeFolder("new.md"))
        await sut.settled()

        XCTAssertEqual(sut.filter, "")
        XCTAssertEqual(shown(sut), ["new.md"])
        XCTAssertNil(sut.files)
        XCTAssertEqual(sut.expanded, [])
    }

    func test_close_leavesNothing() async throws {
        let sut = FolderViewModel()
        sut.open(try makeFolder("a.md"))
        sut.close()
        // Not `settled`: closing forgets the read under way, which could still answer.
        try await Task.sleep(for: .milliseconds(300))

        XCTAssertNil(sut.index)
        XCTAssertEqual(sut.rows, [])
    }
}
