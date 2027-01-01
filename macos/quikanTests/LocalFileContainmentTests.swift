import XCTest
@testable import Quikan

final class LocalFileContainmentTests: XCTestCase {
    var root: URL!

    override func setUpWithError() throws {
        try super.setUpWithError()
        root = try makeTemporaryDirectory()
    }

    private func makeDir(_ name: String) throws -> URL {
        let url = root.appendingPathComponent(name, isDirectory: true)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    func test_contains_fileInsideBase_isTrue() throws {
        let base = try makeDir("docs")
        XCTAssertTrue(LocalFileContainment.contains(base.appendingPathComponent("a.md"), in: base))
    }

    func test_contains_baseItself_isTrue() throws {
        let base = try makeDir("docs")
        XCTAssertTrue(LocalFileContainment.contains(base, in: base))
    }

    func test_contains_baseWithoutTrailingSlash_isTreatedAsDirectory() throws {
        let base = try makeDir("docs")
        let noSlash = URL(fileURLWithPath: base.path)
        XCTAssertTrue(LocalFileContainment.contains(base.appendingPathComponent("a.md"), in: noSlash))
    }

    /// "/docs" must not admit "/docs-evil".
    func test_contains_siblingSharingPrefix_isFalse() throws {
        let base = try makeDir("docs")
        let evil = try makeDir("docs-evil")
        XCTAssertFalse(LocalFileContainment.contains(evil.appendingPathComponent("s.txt"), in: base))
    }

    func test_contains_parentTraversal_isFalse() throws {
        let base = try makeDir("docs")
        XCTAssertFalse(LocalFileContainment.contains(base.appendingPathComponent("../x.txt"), in: base))
    }

    /// A link inside the base pointing outside used to pass the link-click
    /// check (plain prefix match) while the scheme handler refused it.
    func test_contains_symlinkPointingOutside_isFalse() throws {
        let base = try makeDir("docs")
        let outside = try makeDir("outside")
        try "secret".write(to: outside.appendingPathComponent("s.txt"), atomically: true, encoding: .utf8)
        try FileManager.default.createSymbolicLink(
            at: base.appendingPathComponent("link"), withDestinationURL: outside
        )
        XCTAssertFalse(LocalFileContainment.contains(base.appendingPathComponent("link/s.txt"), in: base))
    }

    func test_contains_symlinkStayingInside_isTrue() throws {
        let base = try makeDir("docs")
        _ = try makeDir("docs/real")
        try FileManager.default.createSymbolicLink(
            at: base.appendingPathComponent("alias"),
            withDestinationURL: base.appendingPathComponent("real")
        )
        XCTAssertTrue(LocalFileContainment.contains(base.appendingPathComponent("alias/a.md"), in: base))
    }

    func test_containedFileURL_siblingPrefix_isNil() throws {
        let base = try makeDir("docs")
        _ = try makeDir("docs-evil")
        XCTAssertNil(LocalFileContainment.containedFileURL("../docs-evil/s.txt", relativeTo: base))
    }
}
