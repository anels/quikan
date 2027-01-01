import WebKit
import XCTest
@testable import Quikan

final class LocalSchemeHandlerTests: XCTestCase {
    var tempDir: URL!

    override func setUpWithError() throws {
        try super.setUpWithError()
        tempDir = try makeTemporaryDirectory()
    }

    func test_containedFileURL_insideBase_returnsURL() throws {
        try makeFile("img/plot.png", in: tempDir, content: "data")
        let resolved = LocalSchemeHandler.containedFileURL("img/plot.png", relativeTo: tempDir)
        XCTAssertEqual(resolved, tempDir.appendingPathComponent("img/plot.png").standardized)
    }

    /// Also guards the export path.
    func test_containedFileURL_parentTraversal_returnsNil() {
        XCTAssertNil(LocalSchemeHandler.containedFileURL("../secret.txt", relativeTo: tempDir))
    }

    func test_containedFileURL_deepTraversal_returnsNil() {
        XCTAssertNil(LocalSchemeHandler.containedFileURL("sub/../../secret.txt", relativeTo: tempDir))
    }

    /// Taken as it is, the name is a folder inside the base; decoded, it leads out.
    func test_containedFileURL_percentEncodedTraversal_staysInside() throws {
        try makeFile("%2e%2e/secret.txt", in: tempDir, content: "data")
        let resolved = LocalSchemeHandler.containedFileURL("%2e%2e/secret.txt", relativeTo: tempDir)
        XCTAssertEqual(resolved, tempDir.appendingPathComponent("%2e%2e/secret.txt").standardized)
    }

    func test_containedFileURL_siblingPrefix_isRejected() {
        let base = URL(fileURLWithPath: "/a/b", isDirectory: true)
        XCTAssertNil(LocalSchemeHandler.containedFileURL("../bc/secret.txt", relativeTo: base))
    }

    func test_containedFileURL_symlinkPointingOutside_isRejected() throws {
        let secretDir = try makeTemporaryDirectory()
        try "secret".write(to: secretDir.appendingPathComponent("s.txt"), atomically: true, encoding: .utf8)
        let link = tempDir.appendingPathComponent("link")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: secretDir)

        XCTAssertNil(LocalSchemeHandler.containedFileURL("link/s.txt", relativeTo: tempDir))
    }

    func test_containedFileURL_percentDecodedName_resolves() throws {
        // A literal "%20" in a file name survives the once-decoded path; the
        // second decode only widens the search inside the base.
        try makeFile("a%20b.png", in: tempDir, content: "data")
        let resolved = LocalSchemeHandler.containedFileURL("a%20b.png", relativeTo: tempDir)
        XCTAssertEqual(resolved, tempDir.appendingPathComponent("a%20b.png").standardized)
    }
}

/// Records what the handler sends back for one request.
private final class RecordingSchemeTask: NSObject, WKURLSchemeTask {
    let request: URLRequest
    private(set) var response: URLResponse?
    private(set) var data = Data()
    private(set) var finished = false
    private(set) var error: Error?

    var isDone: Bool { finished || error != nil }

    init(path: String, range: String? = nil) {
        var request = URLRequest(url: URL(string: "quikan-local://localhost/\(path)")!)
        request.setValue(range, forHTTPHeaderField: "Range")
        self.request = request
    }

    func didReceive(_ response: URLResponse) { self.response = response }
    func didReceive(_ data: Data) { self.data.append(data) }
    func didFinish() { finished = true }
    func didFailWithError(_ error: Error) { self.error = error }
}

/// Only images and media are served, as on Windows: a page must not read the
/// notes, keys or code that sit next to the document.
@MainActor
final class LocalSchemeHandlerServingTests: XCTestCase {
    private var base: URL!
    private var handler: LocalSchemeHandler!
    private var webView: WKWebView!

    override func setUp() async throws {
        try await super.setUp()
        base = try makeTemporaryDirectory()
        handler = LocalSchemeHandler()
        handler.baseDirectory = base
        webView = WKWebView()
    }

    private func serve(_ path: String, range: String? = nil) -> RecordingSchemeTask {
        let task = RecordingSchemeTask(path: path, range: range)
        handler.webView(webView, start: task)
        // The file is read off the main thread and delivered back on it.
        let deadline = Date().addingTimeInterval(10)
        while !task.isDone, Date() < deadline {
            RunLoop.current.run(until: Date().addingTimeInterval(0.005))
        }
        XCTAssertTrue(task.isDone, "no answer for \(path)")
        return task
    }

    func test_read_happensOffTheMainThread() throws {
        try Data([1]).write(to: base.appendingPathComponent("a.png"))
        let onMain = expectation(description: "read")
        handler.readData = { url in
            XCTAssertFalse(Thread.isMainThread)
            onMain.fulfill()
            return try Data(contentsOf: url)
        }
        XCTAssertEqual(serve("a.png").data, Data([1]))
        wait(for: [onMain], timeout: 1)
    }

    /// WebKit raises an exception for any call on a task it has stopped.
    func test_stoppedTask_getsNoCalls() throws {
        try Data([1]).write(to: base.appendingPathComponent("a.png"))
        let stopped = RecordingSchemeTask(path: "a.png")
        handler.webView(webView, start: stopped)
        handler.webView(webView, stop: stopped)

        // Answered after the first one, so its delivery is over.
        _ = serve("a.png")
        RunLoop.current.run(until: Date().addingTimeInterval(0.2))

        XCTAssertNil(stopped.response)
        XCTAssertTrue(stopped.data.isEmpty)
        XCTAssertFalse(stopped.isDone)
    }

    /// The same answers as byte_range in protocol.rs.
    func test_rangeRequests_getThatPartOfTheFile() throws {
        try Data("0123456789".utf8).write(to: base.appendingPathComponent("a.wav"))
        for (range, part, body) in [
            ("bytes=0-", "bytes 0-9/10", "0123456789"),
            ("bytes=2-4", "bytes 2-4/10", "234"),
            ("bytes=8-99", "bytes 8-9/10", "89"),
            ("bytes=-3", "bytes 7-9/10", "789"),
            ("bytes=-99", "bytes 0-9/10", "0123456789"),
        ] {
            let task = serve("a.wav", range: range)
            let response = task.response as? HTTPURLResponse
            XCTAssertEqual(response?.statusCode, 206, range)
            XCTAssertEqual(response?.value(forHTTPHeaderField: "Content-Range"), part, range)
            XCTAssertEqual(response?.value(forHTTPHeaderField: "Content-Type"), "audio/wav", range)
            XCTAssertEqual(task.data, Data(body.utf8), range)
        }
        for range in ["bytes=10-", "bytes=-0"] {
            let response = serve("a.wav", range: range).response as? HTTPURLResponse
            XCTAssertEqual(response?.statusCode, 416, range)
            XCTAssertEqual(response?.value(forHTTPHeaderField: "Content-Range"), "bytes */10", range)
        }
        // Not one range in bytes: the whole file.
        for range in ["bytes=4-2", "bytes=0-1,4-5", "lines=0-1", "bytes=a-"] {
            XCTAssertEqual(serve("a.wav", range: range).data, Data("0123456789".utf8), range)
        }
    }

    /// Too large to cache, so only the asked part is read.
    func test_rangeOfALargeFile_isServedWithoutReadingItWhole() throws {
        let file = base.appendingPathComponent("a.mp4")
        FileManager.default.createFile(atPath: file.path, contents: nil)
        let handle = try FileHandle(forWritingTo: file)
        try handle.truncate(atOffset: UInt64(LocalSchemeHandler.maxCachedFileSize) + 10)
        try handle.close()
        handler.readData = { _ in
            XCTFail("the whole file was read")
            return Data()
        }

        let task = serve("a.mp4", range: "bytes=\(LocalSchemeHandler.maxCachedFileSize)-")

        XCTAssertEqual(task.data, Data(count: 10))
    }

    func test_rangeRequestOutsideTheFolder_isRefused() throws {
        let docs = base.appendingPathComponent("docs", isDirectory: true)
        try FileManager.default.createDirectory(at: docs, withIntermediateDirectories: true)
        handler.baseDirectory = docs
        try Data([1]).write(to: base.appendingPathComponent("outside.png"))

        assertRefused(serve("../outside.png", range: "bytes=0-"))
    }

    private func assertRefused(_ task: RecordingSchemeTask, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertEqual((task.error as? URLError)?.code, .noPermissionsToReadFile, file: file, line: line)
        XCTAssertNil(task.response, file: file, line: line)
        XCTAssertTrue(task.data.isEmpty, file: file, line: line)
    }

    /// An editor can replace the file between the read and the cache insert.
    func test_fileReplacedDuringRead_isNotPinnedInTheCache() throws {
        let file = base.appendingPathComponent("a.png")
        try Data("old".utf8).write(to: file)
        try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSince1970: 1000)],
                                              ofItemAtPath: file.path)
        handler.readData = { url in
            let data = try Data(contentsOf: url)
            try Data("new".utf8).write(to: url)
            return data
        }
        XCTAssertEqual(serve("a.png").data, Data("old".utf8))
        handler.readData = { try Data(contentsOf: $0) }
        XCTAssertEqual(serve("a.png").data, Data("new".utf8))
    }

    func test_symlinkedMedia_followsTheTargetsChangesAndSize() throws {
        let real = base.appendingPathComponent("real.png")
        try Data("AAAA".utf8).write(to: real)
        try FileManager.default.createSymbolicLink(at: base.appendingPathComponent("link.png"), withDestinationURL: real)
        XCTAssertEqual(serve("link.png").data, Data("AAAA".utf8))
        RunLoop.current.run(until: Date().addingTimeInterval(0.1))
        try Data("BBBB".utf8).write(to: real)
        XCTAssertEqual(serve("link.png").data, Data("BBBB".utf8))

        let big = base.appendingPathComponent("big.png")
        FileManager.default.createFile(atPath: big.path, contents: nil)
        let handle = try FileHandle(forWritingTo: big)
        try handle.truncate(atOffset: UInt64(LocalSchemeHandler.maxServedFileSize) + 1)
        try handle.close()
        try FileManager.default.createSymbolicLink(at: base.appendingPathComponent("hl.png"), withDestinationURL: big)
        XCTAssertNotNil(serve("hl.png").error)
    }

    func test_image_isServedWithItsType() throws {
        try Data([1, 2, 3]).write(to: base.appendingPathComponent("plot.PNG"))

        let task = serve("plot.PNG")

        XCTAssertNil(task.error)
        XCTAssertEqual(task.response?.mimeType, "image/png")
        XCTAssertEqual(task.data, Data([1, 2, 3]))
        XCTAssertTrue(task.finished)
    }

    func test_video_isServed() throws {
        try Data([4]).write(to: base.appendingPathComponent("clip.mp4"))

        XCTAssertEqual(serve("clip.mp4").response?.mimeType, "video/mp4")
    }

    func test_textAndCode_areRefused() throws {
        for name in ["notes.md", "app.js", "id_rsa", ".env"] {
            try "secret".write(to: base.appendingPathComponent(name), atomically: true, encoding: .utf8)
            assertRefused(serve(name))
        }
    }

    func test_linkNamedLikeAnImage_toText_isRefused() throws {
        let notes = base.appendingPathComponent("notes.md")
        try "secret".write(to: notes, atomically: true, encoding: .utf8)
        try FileManager.default.createSymbolicLink(
            at: base.appendingPathComponent("shot.png"), withDestinationURL: notes
        )

        assertRefused(serve("shot.png"))
    }

    /// Real pictures, so only the check on their place can refuse them.
    func test_imagesOutsideTheFolder_areRefused() throws {
        let docs = base.appendingPathComponent("docs", isDirectory: true)
        try FileManager.default.createDirectory(at: docs, withIntermediateDirectories: true)
        handler.baseDirectory = docs
        let outside = base.appendingPathComponent("outside.png")
        try Data([1]).write(to: outside)
        try FileManager.default.createSymbolicLink(at: docs.appendingPathComponent("link.png"), withDestinationURL: outside)

        assertRefused(serve("../outside.png"))
        assertRefused(serve("link.png"))
    }

    /// Every type the Windows host serves (media_mime in protocol.rs) is
    /// served on the Mac with the same type.
    func test_mimeType_coversTheWindowsList() throws {
        let protocolSource = repoFile("windows/src-tauri/src/protocol.rs")
        let source = try String(contentsOf: protocolSource, encoding: .utf8)
        let start = try XCTUnwrap(source.range(of: "fn media_mime"))
        let end = try XCTUnwrap(source.range(of: "_ => return None", range: start.upperBound..<source.endIndex))
        let body = String(source[start.upperBound..<end.lowerBound])
        let arm = try NSRegularExpression(pattern: #"((?:"[a-z0-9]+"\s*\|\s*)*"[a-z0-9]+")\s*=>\s*"([^"]+)""#)
        let ext = try NSRegularExpression(pattern: #""([a-z0-9]+)""#)
        var count = 0
        for match in arm.matches(in: body, range: NSRange(body.startIndex..., in: body)) {
            let names = String(body[Range(match.range(at: 1), in: body)!])
            let mime = String(body[Range(match.range(at: 2), in: body)!])
            for name in ext.matches(in: names, range: NSRange(names.startIndex..., in: names)) {
                let value = String(names[Range(name.range(at: 1), in: names)!])
                XCTAssertEqual(LocalSchemeHandler.mimeType(for: value), mime, value)
                count += 1
            }
        }
        XCTAssertGreaterThan(count, 20, "media_mime was not found or not parsed")
        XCTAssertEqual(LocalSchemeHandler.mimeType(for: "jfif"), "image/jpeg")
        XCTAssertEqual(LocalSchemeHandler.mimeType(for: "MOV"), "video/quicktime")
        XCTAssertEqual(LocalSchemeHandler.mimeType(for: "flac"), "audio/flac")
        // Images WebKit draws on macOS and the Mac served before the list existed
        XCTAssertEqual(LocalSchemeHandler.mimeType(for: "heic"), "image/heic")
        XCTAssertEqual(LocalSchemeHandler.mimeType(for: "tiff"), "image/tiff")
        XCTAssertEqual(LocalSchemeHandler.mimeType(for: "pdf"), "application/pdf")
        XCTAssertNil(LocalSchemeHandler.mimeType(for: "html"))
        XCTAssertNil(LocalSchemeHandler.mimeType(for: ""))
    }
}
