import XCTest
@testable import Quikan

/// Find in Folder. The limits are those of windows/src-tauri/src/workspace.rs.
@MainActor
final class FolderSearchTests: XCTestCase {
    private func makeFolder(_ files: [String: String]) throws -> FolderIndex {
        let root = try makeTemporaryDirectory()
        for (name, text) in files {
            let url = root.appendingPathComponent(name)
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try text.write(to: url, atomically: true, encoding: .utf8)
        }
        return FolderIndex(root: root)
    }

    private func find(_ query: String, in folder: FolderIndex) throws -> (files: [FolderIndex.FileHits], isCut: Bool) {
        let expression = try XCTUnwrap(EditorSearchController.expression(for: query))
        var files: [FolderIndex.FileHits] = []
        let isCut = folder.search(for: expression) { files.append($0) }
        return (files, isCut)
    }

    private struct SharedCases: Decodable {
        struct Case: Decodable {
            let name, query: String
            let text: String?
            let bytes: [UInt8]?
            let lines: [Int]
        }

        let cases: [Case]
    }

    /// `cargo test` runs the same cases against the Windows search.
    func test_search_agreesWithTheSharedCases() throws {
        let url = repoFile("shared/fixtures/folder-search.json")
        let shared = try JSONDecoder().decode(SharedCases.self, from: Data(contentsOf: url))
        XCTAssertFalse(shared.cases.isEmpty)
        for vector in shared.cases {
            let folder = try makeTemporaryDirectory()
            let bytes = try vector.text.map { Data($0.utf8) } ?? Data(XCTUnwrap(vector.bytes))
            try bytes.write(to: folder.appendingPathComponent("a.md"))
            let found = try find(vector.query, in: FolderIndex(root: folder))
            XCTAssertEqual(found.files.flatMap(\.hits).map(\.line), vector.lines, vector.name)
        }
    }

    func test_search_listsEachLineOnceInAnyCase() throws {
        let folder = try makeFolder(["a.md": "Night night\nday\n  the NIGHT sky  \n", "sub/b.md": "nothing"])
        let found = try find("night", in: folder)

        XCTAssertEqual(found.files.map(\.path), ["a.md"])
        XCTAssertEqual(found.files.first?.hits, [
            .init(line: 1, before: "", match: "Night", after: " night", matchCount: 2,
                  additionalMatches: [NSRange(location: 1, length: 5)]),
            .init(line: 3, before: "the ", match: "NIGHT", after: " sky"),
        ])
        XCTAssertFalse(found.isCut)
    }

    func test_folderCountIncludesRepeatedMatchesInBothFiles() async throws {
        let sut = FolderSearch(delay: .zero)
        let line = "Camera at dusk. Camera at dawn."
        sut.use(try makeFolder(["Lake.md": line, "Ridge.md": line]))
        sut.query = "camera"
        await sut.settled()

        XCTAssertEqual(sut.results.count, 2)
        XCTAssertEqual(sut.results.flatMap(\.hits).count, 2)
        XCTAssertEqual(sut.lineCount, 2)
        XCTAssertEqual(sut.hitCount, 4)
        for file in sut.results {
            let hit = try XCTUnwrap(file.hits.first)
            XCTAssertEqual(hit.additionalMatches, [NSRange(location: 10, length: 6)])
        }
    }

    func test_repeatedMatchesOutsideTheExcerptCountWithoutHighlightingTheEllipsis() throws {
        let line = "📸 x " + String(repeating: "x", count: 500)
        let hit = try XCTUnwrap(find("x", in: makeFolder(["a.md": line])).files.first?.hits.first)
        XCTAssertEqual(hit.matchCount, 501)
        XCTAssertTrue(hit.after.hasSuffix("…"))
        XCTAssertEqual(hit.additionalMatches.last.map(NSMaxRange), hit.after.utf16.count - 1)
    }

    func test_search_countsEveryLineEnding() throws {
        let folder = try makeFolder(["a.md": "x\r\nx\rx\nx"])
        XCTAssertEqual(try find("x", in: folder).files.first?.hits.map(\.line), [1, 2, 3, 4])
    }

    func test_search_skipsBinaryAndLargeFiles() throws {
        let size = 2 * 1024 * 1024
        let folder = try makeFolder([
            "binary.md": "x\0", "large.md": "x" + String(repeating: " ", count: size),
            "full.md": "x" + String(repeating: " ", count: size - 1),
        ])
        XCTAssertEqual(try find("x", in: folder).files.map(\.path), ["full.md"])
    }

    func test_search_saysWhenItLeftSomethingOut() throws {
        let hundred = String(repeating: "x\n", count: 100)
        let exact = try find("x", in: makeFolder(["a.md": hundred]))
        XCTAssertFalse(exact.isCut)
        let more = try find("x", in: makeFolder(["a.md": hundred + "x"]))
        XCTAssertEqual(more.files.first?.hits.count, 100)
        XCTAssertTrue(more.isCut)

        var files = Dictionary(uniqueKeysWithValues: (0..<10).map { ("\($0).md", hundred) })
        XCTAssertFalse(try find("x", in: makeFolder(files)).isCut)
        files["z.md"] = "x"
        let full = try find("x", in: makeFolder(files))
        XCTAssertEqual(full.files.reduce(0) { $0 + $1.hits.count }, 1000)
        XCTAssertTrue(full.isCut)
    }

    func test_search_cutsALongLineAroundTheMatch() throws {
        let line = String(repeating: "a", count: 500) + "match" + String(repeating: "b", count: 500)
        let hit = try XCTUnwrap(find("match", in: makeFolder(["a.md": line])).files.first?.hits.first)

        XCTAssertEqual(hit.before, "…" + String(repeating: "a", count: 20))
        XCTAssertEqual(hit.match, "match")
        XCTAssertEqual(hit.before.count + hit.match.count + hit.after.count, 240)
        XCTAssertTrue(hit.after.hasSuffix("…"))
    }

    func test_query_showsWhatWasFoundAndANewOneReplacesIt() async throws {
        let sut = FolderSearch(delay: .zero)
        sut.use(try makeFolder(["a.md": "one", "b.md": "two"]))
        sut.query = "one"
        sut.query = "two"
        XCTAssertTrue(sut.isSearching)
        await sut.settled()

        XCTAssertEqual(sut.results.map(\.path), ["b.md"])
        XCTAssertFalse(sut.isSearching)

        sut.use(nil)
        XCTAssertEqual(sut.query, "")
        XCTAssertEqual(sut.results, [])
    }
}
