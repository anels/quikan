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

    /// The name as given, then decoded once more: the one that exists counts.
    func test_containedFileURL_prefersTheCandidateThatExists() throws {
        let base = try makeDir("docs")
        try makeFile("docs/50% off.png", in: root)
        XCTAssertEqual(LocalFileContainment.containedFileURL("50%%20off.png", relativeTo: base)?.lastPathComponent, "50% off.png")
        try makeFile("docs/50%%20off.png", in: root)
        XCTAssertEqual(LocalFileContainment.containedFileURL("50%%20off.png", relativeTo: base)?.lastPathComponent, "50%%20off.png")
        XCTAssertEqual(LocalFileContainment.containedFileURL("gone%20away.png", relativeTo: base)?.lastPathComponent, "gone%20away.png")
    }

    /// Each target exists, so only the containment check keeps it out.
    func test_containedFileURL_noDecodedCandidateLeavesTheBase() throws {
        let base = try makeDir("docs")
        try makeFile("secret.png", in: root)
        try makeFile("docs-evil/s.png", in: root)
        try FileManager.default.createSymbolicLink(
            at: base.appendingPathComponent("50% off.png"), withDestinationURL: root.appendingPathComponent("secret.png")
        )
        for path in ["%2e%2e/secret.png", "%2e%2e%2fsecret.png", "..%2Fsecret.png", "%%2e%2e/../secret.png", "../secret%2Epng",
                     "%2e%2e/docs-evil/s.png", "50%%20off.png", "50% off.png"] {
            guard let url = LocalFileContainment.containedFileURL(path, relativeTo: base) else { continue }
            XCTAssertTrue(LocalFileContainment.contains(url, in: base), "\(path) -> \(url.path)")
            XCTAssertFalse(FileManager.default.fileExists(atPath: url.path), "\(path) -> \(url.path)")
        }
    }

    func test_percentDecoded_keepsWhatIsNoEscape() {
        for (text, decoded) in [("50%%20off", "50% off"), ("100%", "100%"), ("%4", "%4"), ("%zz%41", "%zzA"), ("caf%C3%A9", "café"),
                                ("資料%20a", "資料 a"), ("%2520", "%20"), ("a%00.png", "a%00.png"), ("%+1", "%+1"), ("", "")] {
            XCTAssertEqual(LocalFileContainment.percentDecoded(text), decoded, text)
        }
    }
}
