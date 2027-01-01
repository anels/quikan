import XCTest

extension XCTestCase {
    func repoFile(_ relativePath: String) -> URL {
        URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent(relativePath)
    }

    /// A new empty folder, deleted when the test ends. Symlinks are resolved,
    /// so its paths compare equal to the ones the app reports.
    func makeTemporaryDirectory() throws -> URL {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("\(Self.self)-\(UUID().uuidString)")
            .resolvingSymlinksInPath()
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: directory) }
        return directory
    }

    /// Writes a file under `folder`, making the folders in between.
    @discardableResult
    func makeFile(_ path: String, in folder: URL, content: String? = nil) throws -> URL {
        let url = folder.appendingPathComponent(path)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try (content ?? "# \(path)").write(to: url, atomically: true, encoding: .utf8)
        return url
    }

    /// The test class's own settings, empty at the start of each test. The test
    /// host shares the app's bundle id, so `.standard` holds the user's
    /// settings. The name is fixed because clearing a suite leaves its file in
    /// ~/Library/Preferences: a random name would add one on every run.
    func makeDefaults() throws -> UserDefaults {
        let suiteName = "com.quikan.app.tests.\(Self.self)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defaults.removePersistentDomain(forName: suiteName)
        addTeardownBlock { defaults.removePersistentDomain(forName: suiteName) }
        return defaults
    }

    // @escaping only because Xcode 27.3 rejects the non-escaping form.
    @MainActor
    func waitUntil(_ condition: @escaping () -> Bool, line: UInt = #line) async throws {
        for _ in 0..<400 where !condition() {
            try await Task.sleep(for: .milliseconds(25))
        }
        XCTAssertTrue(condition(), "timed out", line: line)
    }
}
