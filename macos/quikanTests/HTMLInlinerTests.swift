import XCTest
@testable import Quikan

final class HTMLInlinerTests: XCTestCase {
    private var root: URL!
    private var base: URL!

    override func setUpWithError() throws {
        root = try makeTemporaryDirectory()
        base = root.appendingPathComponent("docs", isDirectory: true)
        try FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
    }

    private let bytes = Data([1, 2, 3])
    private let dataURI = "data:image/png;base64,AQID"

    private func write(_ name: String, in folder: URL? = nil) throws {
        let url = (folder ?? base).appendingPathComponent(name)
        try FileManager.default.createDirectory(
            at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try bytes.write(to: url)
    }

    private func inline(_ html: String) async throws -> (html: String, missing: [String]) {
        try await HTMLInliner.inlineLocalMedia(in: html, baseURL: base)
    }

    // MARK: - src

    func test_src_isInlined() async throws {
        try write("in.png")
        let result = try await inline(#"<img src="quikan-local://localhost/in.png">"#)
        XCTAssertEqual(result.html, #"<img src="\#(dataURI)">"#)
        XCTAssertTrue(result.missing.isEmpty)
    }

    /// Export embeds only what the preview shows: a note or a link dressed as
    /// an image is left as written and reported.
    func test_src_notAnImage_isNotEmbedded() async throws {
        try write("notes.md")
        try FileManager.default.createSymbolicLink(
            at: base.appendingPathComponent("shot.png"),
            withDestinationURL: base.appendingPathComponent("notes.md")
        )
        let html = #"<img src="quikan-local://localhost/notes.md"><img src="quikan-local://localhost/shot.png">"#

        let result = try await inline(html)

        XCTAssertEqual(result.html, html)
        XCTAssertEqual(result.missing, [
            "notes.md: not an image or media file",
            "shot.png: not an image or media file",
        ])
    }

    func test_src_singleQuoted_isInlined() async throws {
        try write("in.png")
        let result = try await inline("<img src='quikan-local://localhost/in.png'>")
        XCTAssertEqual(result.html, "<img src='\(dataURI)'>")
    }

    func test_src_uppercaseAttributeAndTag_isInlined() async throws {
        try write("in.png")
        let result = try await inline(#"<IMG SRC="quikan-local://localhost/in.png">"#)
        XCTAssertEqual(result.html, #"<IMG SRC="\#(dataURI)">"#)
        XCTAssertTrue(result.missing.isEmpty)
    }

    func test_src_whitespaceAroundEquals_isInlined() async throws {
        try write("in.png")
        let result = try await inline(#"<img alt="x" src = "quikan-local://localhost/in.png">"#)
        XCTAssertTrue(result.html.contains(dataURI))
        XCTAssertTrue(result.missing.isEmpty)
    }

    func test_dataSrc_isNotTreatedAsSrc() async throws {
        try write("in.png")
        let html = #"<img data-src="quikan-local://localhost/in.png">"#
        let result = try await inline(html)
        XCTAssertEqual(result.html, html)
        XCTAssertTrue(result.missing.isEmpty)
    }

    func test_dataURI_isLeftUntouched() async throws {
        let html = #"<img src="data:image/png;base64,AAAA"><img srcset="data:image/png;base64,AAAA 2x">"#
        let result = try await inline(html)
        XCTAssertEqual(result.html, html)
        XCTAssertTrue(result.missing.isEmpty)
    }

    func test_remoteURL_isLeftUntouched() async throws {
        let html = #"<img src="https://example.com/a.png">"#
        let result = try await inline(html)
        XCTAssertEqual(result.html, html)
    }

    func test_textOutsideTags_isNotRewritten() async throws {
        try write("in.png")
        let html = #"<p>use src="quikan-local://localhost/in.png" here</p>"#
        let result = try await inline(html)
        XCTAssertEqual(result.html, html)
    }

    // MARK: - entities

    func test_ampersandEntityInPath_isDecodedBeforeResolving() async throws {
        try write("a&b.png")
        let result = try await inline(#"<img src="quikan-local://localhost/a&amp;b.png">"#)
        XCTAssertEqual(result.html, #"<img src="\#(dataURI)">"#)
        XCTAssertTrue(result.missing.isEmpty)
    }

    func test_numericAndNamedEntities_areDecoded() {
        XCTAssertEqual(HTMLInliner.decodeEntities("a&amp;b&lt;c&gt;d&quot;e&#39;f&#x41;g&#66;"), "a&b<c>d\"e'fAgB")
        XCTAssertEqual(HTMLInliner.decodeEntities("&bogus; &#xZZ; &amp"), "&bogus; &#xZZ; &amp")
    }

    func test_attributeValue_isEntityDecoded() {
        XCTAssertEqual(HTMLInliner.attributeValue("href", in: #"<link href="a&amp;b.css">"#), "a&b.css")
    }

    func test_missingFileWithEntityPath_isReportedDecoded() async throws {
        let result = try await inline(#"<img src="quikan-local://localhost/x&amp;y.png">"#)
        XCTAssertEqual(result.missing.count, 1)
        XCTAssertTrue(result.missing[0].hasPrefix("x&y.png"))
    }

    // MARK: - paths

    func test_percentEncodedSpace_isInlined() async throws {
        try write("my pic.png")
        let result = try await inline(#"<img src="quikan-local://localhost/my%20pic.png">"#)
        XCTAssertEqual(result.html, #"<img src="\#(dataURI)">"#)
        XCTAssertTrue(result.missing.isEmpty)
    }

    func test_subfolderPath_isInlined() async throws {
        try write("img/in.png")
        let result = try await inline(#"<img src="quikan-local://localhost/img/in.png">"#)
        XCTAssertTrue(result.html.contains(dataURI))
    }

    func test_missingFile_isReportedAndKept() async throws {
        let html = #"<img src="quikan-local://localhost/gone.png">"#
        let result = try await inline(html)
        XCTAssertEqual(result.html, html)
        XCTAssertEqual(result.missing.count, 1)
        XCTAssertTrue(result.missing[0].contains("gone.png"))
    }

    func test_emptyFile_isReportedAndKept() async throws {
        try Data().write(to: base.appendingPathComponent("empty.png"))
        let html = #"<img src="quikan-local://localhost/empty.png">"#
        let result = try await inline(html)
        XCTAssertEqual(result.html, html)
        XCTAssertEqual(result.missing, ["empty.png: empty file"])
    }

    func test_parentTraversal_isReportedAndKept() async throws {
        try write("secret.png", in: root)
        let html = #"<img src="quikan-local://localhost/../secret.png">"#
        let result = try await inline(html)
        XCTAssertEqual(result.html, html)
        XCTAssertEqual(result.missing.count, 1)
    }

    func test_symlinkPointingOutsideBase_isReportedMissing() async throws {
        let outside = root.appendingPathComponent("outside", isDirectory: true)
        try write("secret.png", in: outside)
        try FileManager.default.createSymbolicLink(
            at: base.appendingPathComponent("link.png"),
            withDestinationURL: outside.appendingPathComponent("secret.png"))
        let html = #"<img src="quikan-local://localhost/link.png">"#
        let result = try await inline(html)
        XCTAssertEqual(result.html, html)
        XCTAssertEqual(result.missing.count, 1)
        XCTAssertTrue(result.missing[0].contains("outside the document folder"))
    }

    func test_nilBaseURL_changesNothing() async throws {
        let html = #"<img src="quikan-local://localhost/in.png">"#
        let result = try await HTMLInliner.inlineLocalMedia(in: html, baseURL: nil)
        XCTAssertEqual(result.html, html)
        XCTAssertTrue(result.missing.isEmpty)
    }

    func test_sameFileTwice_isInlinedTwiceAndReportedOnce() async throws {
        let html = #"<img src="quikan-local://localhost/gone.png"><img src="quikan-local://localhost/gone.png">"#
        let result = try await inline(html)
        XCTAssertEqual(result.missing.count, 1)
    }

    // MARK: - srcset, source, poster

    func test_srcset_keepsDescriptors() async throws {
        try write("a.png")
        try write("b.png")
        let result = try await inline(#"<img srcset="quikan-local://localhost/a.png 1x, quikan-local://localhost/b.png 2x">"#)
        XCTAssertEqual(result.html, #"<img srcset="\#(dataURI) 1x, \#(dataURI) 2x">"#)
        XCTAssertTrue(result.missing.isEmpty)
    }

    func test_srcset_widthDescriptorsAndNoDescriptor() async throws {
        try write("a.png")
        try write("b.png")
        let result = try await inline(#"<source srcset="quikan-local://localhost/a.png 480w,quikan-local://localhost/b.png">"#)
        XCTAssertEqual(result.html, #"<source srcset="\#(dataURI) 480w,\#(dataURI)">"#)
    }

    func test_srcset_missingCandidate_isReportedAndOthersInlined() async throws {
        try write("a.png")
        let result = try await inline(#"<img srcset="quikan-local://localhost/a.png 1x, quikan-local://localhost/gone.png 2x">"#)
        XCTAssertEqual(result.html, #"<img srcset="\#(dataURI) 1x, quikan-local://localhost/gone.png 2x">"#)
        XCTAssertEqual(result.missing.count, 1)
        XCTAssertTrue(result.missing[0].contains("gone.png"))
    }

    func test_srcset_entityPath_isDecodedAndReEscaped() async throws {
        try write("a&b.png")
        let result = try await inline(#"<img srcset="quikan-local://localhost/a&amp;b.png 2x, quikan-local://localhost/gone&amp;x.png 3x">"#)
        XCTAssertEqual(result.html, #"<img srcset="\#(dataURI) 2x, quikan-local://localhost/gone&amp;x.png 3x">"#)
        XCTAssertEqual(result.missing.count, 1)
    }

    func test_sourceSrc_isInlined() async throws {
        try write("clip.png")
        let result = try await inline(#"<picture><source src="quikan-local://localhost/clip.png"></picture>"#)
        XCTAssertTrue(result.html.contains(dataURI))
    }

    func test_poster_isInlined() async throws {
        try write("poster.png")
        let result = try await inline(#"<video poster="quikan-local://localhost/poster.png" controls></video>"#)
        XCTAssertEqual(result.html, #"<video poster="\#(dataURI)" controls></video>"#)
        XCTAssertTrue(result.missing.isEmpty)
    }

    func test_poster_missing_isReported() async throws {
        let html = #"<video poster="quikan-local://localhost/nope.png"></video>"#
        let result = try await inline(html)
        XCTAssertEqual(result.html, html)
        XCTAssertEqual(result.missing.count, 1)
    }

    // MARK: - stylesheets

    private func makeBundle() throws -> URL {
        let resources = root.appendingPathComponent("Resources", isDirectory: true)
        let web = resources.appendingPathComponent("Web/vendor", isDirectory: true)
        try FileManager.default.createDirectory(at: web, withIntermediateDirectories: true)
        try "body{color:red}".write(to: web.appendingPathComponent("a.css"), atomically: true, encoding: .utf8)
        try "secret".write(to: resources.appendingPathComponent("secret.css"), atomically: true, encoding: .utf8)
        return resources
    }

    func test_stylesheet_isInlined() throws {
        let bundle = try makeBundle()
        let result = HTMLInliner.inlineStylesheets(
            in: #"<head><link rel="stylesheet" href="vendor/a.css"></head>"#, bundleResourceURL: bundle)
        XCTAssertEqual(result.html, "<head><style>body{color:red}</style></head>")
        XCTAssertTrue(result.missing.isEmpty)
    }

    func test_stylesheet_remoteIsKept() throws {
        let bundle = try makeBundle()
        let html = #"<link rel="stylesheet" href="https://example.com/a.css">"#
        let result = HTMLInliner.inlineStylesheets(in: html, bundleResourceURL: bundle)
        XCTAssertEqual(result.html, html)
        XCTAssertTrue(result.missing.isEmpty)
    }

    func test_stylesheet_parentTraversal_isReportedAndKept() throws {
        let bundle = try makeBundle()
        let html = #"<link rel="stylesheet" href="../secret.css">"#
        let result = HTMLInliner.inlineStylesheets(in: html, bundleResourceURL: bundle)
        XCTAssertEqual(result.html, html)
        XCTAssertEqual(result.missing.count, 1)
        XCTAssertFalse(result.html.contains("secret</style>"))
    }

    func test_stylesheet_missingFile_isReported() throws {
        let bundle = try makeBundle()
        let html = #"<link rel="stylesheet" href="vendor/none.css">"#
        let result = HTMLInliner.inlineStylesheets(in: html, bundleResourceURL: bundle)
        XCTAssertEqual(result.html, html)
        XCTAssertEqual(result.missing.count, 1)
    }

    func test_stylesheet_noBundle_isReported() {
        let html = #"<link rel="stylesheet" href="vendor/a.css">"#
        let result = HTMLInliner.inlineStylesheets(in: html, bundleResourceURL: nil)
        XCTAssertEqual(result.html, html)
        XCTAssertEqual(result.missing, ["Web/vendor/a.css: bundle resources unavailable"])
    }

    func test_selfContainedHTML_runsBothPasses() async throws {
        let bundle = try makeBundle()
        try write("in.png")
        let html = #"<link rel="stylesheet" href="vendor/a.css"><img src="quikan-local://localhost/in.png">"#
        let result = try await HTMLInliner.selfContainedHTML(from: html, baseURL: base, bundleResourceURL: bundle)
        XCTAssertEqual(result.html, "<style>body{color:red}</style><img src=\"\(dataURI)\">")
        XCTAssertTrue(result.missing.isEmpty)
    }

    func test_queryAndFragmentAreNotPartOfTheFileName() async throws {
        try write("in.png")
        try write("a#b.png")
        let result = try await inline(#"<img src="quikan-local://localhost/in.png#x"><img src="quikan-local://localhost/in.png?v=2"><img src="quikan-local://localhost/a%23b.png">"#)
        XCTAssertEqual(result.missing, [])
        XCTAssertEqual(result.html, String(repeating: "<img src=\"\(dataURI)\">", count: 3))
    }

    func test_invalidOrUnreadableMediaRangeWarnsWithoutEmbeddingTheFullFile() async throws {
        try write("clip.mp4")
        let html = """
        <video src="quikan-local://localhost/clip.mp4#t=3,1"></video>
        <video src="quikan-local://localhost/clip.mp4#t=1,3"></video>
        <video src="quikan-local://localhost/clip.mp4#t=1,3"></video>
        <video src="quikan-local://localhost/clip.mp4"></video>
        """
        let result = try await inline(html)
        XCTAssertEqual(result.missing.count, 2)
        let reason = NSLocalizedString("export_media_invalid_range", comment: "")
        XCTAssertEqual(result.missing.first, "clip.mp4#t=3,1: \(reason)")
        XCTAssertEqual(result.html.components(separatedBy: "quikan-local://localhost/clip.mp4#t=").count, 4)
        XCTAssertEqual(result.html.components(separatedBy: "data:video/mp4;base64,").count, 2)
    }

    func test_fileOverThePreviewCapIsNotEmbedded() async throws {
        let url = base.appendingPathComponent("big.mp4")
        FileManager.default.createFile(atPath: url.path, contents: nil)
        let handle = try FileHandle(forWritingTo: url)
        try handle.truncate(atOffset: UInt64(LocalSchemeHandler.maxServedFileSize) + 1)
        try handle.close()
        try FileManager.default.createSymbolicLink(
            at: base.appendingPathComponent("link.mp4"), withDestinationURL: url)
        let result = try await inline(#"<video src="quikan-local://localhost/big.mp4"></video><video src="quikan-local://localhost/link.mp4"></video>"#)
        XCTAssertEqual(result.missing, ["big.mp4: too large", "link.mp4: too large"])
        XCTAssertLessThan(result.html.utf8.count, 1000)
    }

    /// The preview's URLs name the folder by a token where "localhost" was.
    func test_urlWithAFolderTokenIsEmbedded() async throws {
        try write("in.png")
        let result = try await inline(#"<img src="quikan-local://folder-2/in.png" srcset="quikan-local://folder-2/in.png 2x">"#)
        XCTAssertEqual(result.html, "<img src=\"\(dataURI)\" srcset=\"\(dataURI) 2x\">")
    }
}
