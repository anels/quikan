import XCTest
@testable import Quikan

/// The listing rules, which are those of windows/src-tauri/src/workspace.rs.
final class FolderIndexTests: XCTestCase {
    private var root: URL!
    private let files = FileManager.default

    override func setUpWithError() throws {
        try super.setUpWithError()
        root = try makeTemporaryDirectory()
    }

    @discardableResult
    private func write(_ path: String, _ text: String = "text", in folder: URL? = nil) throws -> URL {
        let url = (folder ?? root).appendingPathComponent(path)
        try files.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try text.write(to: url, atomically: true, encoding: .utf8)
        return url
    }

    private func link(_ path: String, to target: URL) throws {
        try files.createSymbolicLink(at: root.appendingPathComponent(path), withDestinationURL: target)
    }

    private func level(_ folder: String = "") throws -> [String] {
        try FolderIndex(root: root).children(of: folder).map { $0.isFolder ? $0.path + "/" : $0.path }
    }

    private func list() -> [String] {
        FolderIndex(root: root).files().map(\.path)
    }

    func test_children_foldersFirstThenByNameInAnyCase() throws {
        for name in ["b.md", "A.markdown", "c.TXT", "zoo/a.md", "Docs/a.md"] { try write(name) }

        XCTAssertEqual(try level(), ["Docs/", "zoo/", "A.markdown", "b.md", "c.TXT"])
        XCTAssertEqual(try level("Docs"), ["Docs/a.md"])
    }

    func test_children_skipsOtherFilesAndDotNames() throws {
        for name in ["a.md", "b.png", "md", ".hidden.md", ".git/a.md"] { try write(name) }

        XCTAssertEqual(try level(), ["a.md"])
        XCTAssertEqual(list(), ["a.md"])
    }

    #if os(macOS)
    func test_skipsItemsWithTheHiddenFlag() throws {
        try write("a.md")
        for name in ["secret.md", "private/b.md"] { try write(name) }
        for name in ["secret.md", "private"] {
            var url = root.appendingPathComponent(name)
            var values = URLResourceValues()
            values.isHidden = true
            try url.setResourceValues(values)
        }

        XCTAssertEqual(try level(), ["a.md"])
        XCTAssertEqual(list(), ["a.md"])
    }
    #endif

    func test_children_listsAFolderThatHoldsNoMarkdown() throws {
        try write("pictures/a.png")

        XCTAssertEqual(try level(), ["pictures/"])
        XCTAssertEqual(try level("pictures"), [])
    }

    func test_children_throwsForAFolderThatIsGone() throws {
        XCTAssertThrowsError(try level("missing"))
        try write("a.md")
        XCTAssertThrowsError(try level("a.md"))
    }

    /// The folder is real, so only the check on its place can refuse it.
    func test_children_throwsForAFolderBesideTheRoot() throws {
        let sibling = try makeTemporaryDirectory()
        try write("a.md", in: sibling)

        XCTAssertThrowsError(try level("../" + sibling.lastPathComponent))
    }

    func test_files_listsEveryLevelByPathInAnyCase() throws {
        for name in ["b.md", "A/z.md", "a/deep/x.txt", "C.md"] { try write(name) }

        XCTAssertEqual(list().map { $0.lowercased() }, ["a/deep/x.txt", "a/z.md", "b.md", "c.md"])
    }

    func test_links_areFollowedInsideTheFolderOnly() throws {
        let outside = try makeTemporaryDirectory()
        try write("a.md", in: outside)
        try write("real/b.md")
        try link("out.md", to: outside.appendingPathComponent("a.md"))
        try link("outside", to: outside)
        try link("broken.md", to: root.appendingPathComponent("missing.md"))
        try link("in.md", to: root.appendingPathComponent("real/b.md"))

        XCTAssertEqual(try level(), ["real/", "in.md"])
        XCTAssertEqual(list(), ["in.md", "real/b.md"])
    }

    /// A name that shares the folder's as its beginning is not inside it.
    func test_links_toASiblingWithALongerNameAreRefused() throws {
        let sibling = URL(fileURLWithPath: root.path + "-other")
        try write("a.md", in: sibling)
        addTeardownBlock { try? FileManager.default.removeItem(at: sibling) }
        try link("sibling", to: sibling)

        XCTAssertEqual(try level(), [])
    }

    /// The type counts on both names: neither may be something the app cannot show.
    func test_links_toAnotherKindOfFileAreNotListed() throws {
        try write("notes.png")
        try write("a.md")
        try link("b.md", to: root.appendingPathComponent("notes.png"))
        try link("c.png", to: root.appendingPathComponent("a.md"))

        XCTAssertEqual(list(), ["a.md"])
    }

    func test_files_aLinkedFolderIsListedOnceUnderItsOwnName() throws {
        try write("z/a.md")
        try link("b", to: root.appendingPathComponent("z"))

        XCTAssertEqual(list(), ["z/a.md"])
        // The tree still opens it under the link's name.
        XCTAssertEqual(try level(), ["b/", "z/"])
        XCTAssertEqual(try level("b"), ["b/a.md"])
    }

    func test_files_loopsEnd() throws {
        try write("sub/a.md")
        try link("sub/up", to: root)
        try link("sub/self", to: root.appendingPathComponent("sub"))

        XCTAssertEqual(list(), ["sub/a.md"])
    }

    func test_files_stopsWhenCancelled() throws {
        try write("a.md")
        XCTAssertEqual(FolderIndex(root: root).files(isCancelled: { true }), [])
    }

    func test_root_maybeALink() throws {
        try write("real/a.md")
        try link("shortcut", to: root.appendingPathComponent("real"))
        let index = FolderIndex(root: root.appendingPathComponent("shortcut"))

        XCTAssertEqual(index.files().map(\.path), ["a.md"])
        XCTAssertEqual(try index.children(of: "").map(\.path), ["a.md"])
        XCTAssertNotNil(index.url(for: "a.md"))
    }

    func test_url_isForReadableFilesInsideOnly() throws {
        let outside = try makeTemporaryDirectory()
        try write("a.md", in: outside)
        try write("sub/b.md")
        try write("c.png")
        try link("out.md", to: outside.appendingPathComponent("a.md"))
        let index = FolderIndex(root: root)

        XCTAssertEqual(index.url(for: "sub/b.md")?.path, root.appendingPathComponent("sub/b.md").path)
        for path in ["out.md", "c.png", "missing.md", "sub", "", "../\(outside.lastPathComponent)/a.md"] {
            XCTAssertNil(index.url(for: path), path)
        }
    }

    func test_path_namesAFileInsideTheFolder() throws {
        let file = try write("sub/b.md")
        let index = FolderIndex(root: root)

        XCTAssertEqual(index.path(of: file), "sub/b.md")
        try link("linked", to: root.appendingPathComponent("sub"))
        XCTAssertEqual(index.path(of: root.appendingPathComponent("linked/b.md")), "linked/b.md")
        XCTAssertEqual(FolderIndex(root: root.appendingPathComponent("linked")).path(of: file), "b.md")
        XCTAssertNil(index.path(of: root))
        XCTAssertNil(index.path(of: root.deletingLastPathComponent().appendingPathComponent("b.md")))
    }

    // MARK: - Ranking

    private struct Ranking: Decodable {
        struct Case: Decodable {
            let name: String
            let query: String
            let files: [String]
            let expected: [String]
        }
        let cases: [Case]
    }

    /// quick-open.json also runs against filterFiles in windows/src/workspace.ts.
    func test_ranked_agreesWithTheSharedCases() throws {
        let fixture = repoFile("shared/fixtures/quick-open.json")
        let cases = try JSONDecoder().decode(Ranking.self, from: Data(contentsOf: fixture)).cases
        XCTAssertFalse(cases.isEmpty)
        for item in cases {
            let ranked = FileList(item.files.map { FolderIndex.Entry(path: $0) }).ranked(for: item.query)
            XCTAssertEqual(ranked.map(\.path), item.expected, item.name)
        }
    }

    /// Finder can store "é" as two characters, and the keyboard types one.
    func test_ranked_findsANameWhateverFormItsAccentsAreIn() {
        let entry = FolderIndex.Entry(path: "cafe\u{301}.md")
        XCTAssertEqual(FileList([entry]).ranked(for: "caf\u{e9}"), [entry])
    }
}
