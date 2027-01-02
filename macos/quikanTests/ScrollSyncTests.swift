import WebKit
import XCTest
@testable import Quikan

/// Scroll sync and the place being read in a real page: the heights, the scroll events and the
/// page that gets shorter under the reader are the browser's own here.
@MainActor
final class ScrollSyncTests: XCTestCase {
    private final class LineRecorder: NSObject, WKScriptMessageHandler {
        var lines: [Double] = []
        func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage) {
            if let line = (message.body as? [String: Any])?["line"] as? Double { lines.append(line) }
        }
    }

    private var webView: WKWebView!
    private var window: NSWindow!
    private let reported = LineRecorder()

    override func setUp() async throws {
        let config = WKWebViewConfiguration()
        config.userContentController.add(reported, name: "scrollSync")
        let frame = NSRect(x: 0, y: 0, width: 600, height: 700)
        webView = WKWebView(frame: frame, configuration: config)
        // A page that counts as hidden, because its window is behind another, runs no animation frames.
        guard webView.responds(to: NSSelectorFromString("_setWindowOcclusionDetectionEnabled:")) else {
            return XCTFail("WKWebView no longer lets the test turn off window occlusion detection")
        }
        webView.setValue(false, forKey: "windowOcclusionDetectionEnabled")
        window = NSWindow(contentRect: frame, styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = webView
        window.orderFrontRegardless()
        webView.loadFileURL(try XCTUnwrap(HTMLBuilder.rendererURL()),
                            allowingReadAccessTo: try XCTUnwrap(HTMLBuilder.webResourcesDirectory()))
        try await waitUntil("typeof Quikan !== 'undefined' && document.readyState === 'complete'"
            + " && document.visibilityState === 'visible'")
        try await evaluate("""
            window.frames_ = async n => { while (n-- > 0) { await new Promise(requestAnimationFrame); } };
            // As a reader scrolls: the input first. Goes on until the blocks there have their real heights.
            window.readerScrollsTo = async y => {
                let last = -1;
                for (let same = 0; same < 5; same = scrollY === last ? same + 1 : 0) {
                    last = scrollY;
                    dispatchEvent(new Event('wheel'));
                    scrollTo({ top: y(), behavior: 'instant' });
                    await frames_(1);
                }
            };
            // The block at the top of the view and how much of it is above the view.
            window.blockRead = () => {
                const blocks = [...document.querySelectorAll('#content > *')];
                const at = blocks.findIndex(e => e.getBoundingClientRect().bottom > 1);
                const box = blocks[at].getBoundingClientRect();
                return [at, Math.max(0, -box.top / box.height)];
            };
            window.itemRead = () => [...document.querySelectorAll('#content li')].findIndex(e => e.getBoundingClientRect().bottom > 1);
            """)
    }

    override func tearDown() async throws {
        webView.configuration.userContentController.removeAllScriptMessageHandlers()
        window.contentView = nil
        window.close()
        webView = nil
    }

    private func waitUntil(_ condition: String, file: StaticString = #filePath, line: UInt = #line) async throws {
        let deadline = Date().addingTimeInterval(15)
        while Date() < deadline {
            if let ok = try? await webView.evaluateJavaScript(condition) as? Bool, ok { return }
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTFail("timed out waiting for: \(condition)", file: file, line: line)
    }

    @discardableResult
    private func evaluate(_ script: String, _ arguments: [String: Any] = [:]) async throws -> Any? {
        try await webView.callAsyncJavaScript(script, arguments: arguments, in: nil, contentWorld: .page)
    }

    private func numbers(_ script: String, _ arguments: [String: Any] = [:]) async throws -> [Double] {
        let value = try await evaluate(script, arguments)
        return try XCTUnwrap(value as? [NSNumber]).map(\.doubleValue)
    }

    private func render(_ markdown: String) async throws {
        try await evaluate("Quikan.newDocument(); scrollTo(0, 0); await Quikan.setContent(md); await frames_(3)", ["md": markdown])
        try await evaluate("Quikan.setScrollSyncEnabled(true, true)")
    }

    /// Goes to the end of the page as a reader does, and forgets what that reported.
    private func readToTheEnd() async throws {
        try await evaluate("await readerScrollsTo(() => document.documentElement.scrollHeight); await frames_(5)")
        reported.lines = []
    }

    /// Short in the source, several lines long in the preview.
    private func links(_ n: Int) -> String {
        let address = String(repeating: "a-long-path-segment/", count: 10)
        return (0..<n).map { "See [page \($0)](https://example.com/\(address)\($0)) for more." }.joined(separator: "\n\n") + "\n"
    }

    /// Blocks on every other line; each third one is a heading.
    private func longText(_ n: Int) -> String {
        let words = String(repeating: "several words that fill the line of the preview. ", count: 24)
        return (0..<n).map { $0 % 3 == 0 ? "## Heading \($0)" : "Paragraph \($0): " + words }.joined(separator: "\n\n") + "\n"
    }

    // MARK: - What counts as the reader's scroll

    func test_editAtTheEnd_isNotReported_butTheReadersNextScrollIs() async throws {
        try await render(links(90))
        try await readToTheEnd()

        let moved = try await numbers("""
            const before = scrollY;
            await Quikan.setContent(md);
            await frames_(30);
            return [before, scrollY];
            """, ["md": links(88)])
        XCTAssertLessThan(moved[1], moved[0], "the page did not get shorter under the reader")
        XCTAssertEqual(reported.lines, [], "the render was reported as a scroll")

        // No input event: a dragged scroll bar sends none.
        let read = try await numbers("""
            await Quikan.setContent(md);
            scrollTo({ top: 900, behavior: 'instant' });
            await frames_(5);
            return blockRead();
            """, ["md": links(86)])
        let line = try XCTUnwrap(reported.lines.last, "the scroll right after a render was not reported")
        // The page can still move a little as the blocks there get their real heights.
        XCTAssertEqual(line, read[0] * 2 + read[1], accuracy: 3)
    }

    func test_pictureThatChangesThePage_isNotReported() async throws {
        let picture = { (height: Int) in
            "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='50' height='\(height)'/%3E"
        }
        let image = "<img class=\"PLACE\" src=\"\(picture(500))\">"
        // Above, below and inside the block being read.
        let list = (0..<40).map { $0 == 3 ? "- " + image.replacingOccurrences(of: "PLACE", with: "inside") : "- item \($0)\n\n  more" }
        try await render(image.replacingOccurrences(of: "PLACE", with: "above") + "\n\n" + longText(20) + "\n"
            + list.joined(separator: "\n") + "\n\n" + image.replacingOccurrences(of: "PLACE", with: "below") + "\n")
        try await waitUntil("[...document.images].every(i => i.complete)")
        for (place, height) in [("below", 20), ("above", 900), ("inside", 900), ("inside", 20), ("above", 20)] {
            try await readToTheEnd()
            try await evaluate("""
                const image = document.querySelector('img.' + place);
                image.src = src;
                await image.decode();
                await frames_(30);
                """, ["place": place, "src": picture(height)])
            XCTAssertEqual(reported.lines, [], "\(place) the reader, now \(height) high")
        }
    }

    func test_diagramDrawnAtTheEnd_isNotReported() async throws {
        let source = { (name: String) in
            "```mermaid\ngraph LR\n" + (0..<12).map { "  A\($0) --> \(name)\($0)" }.joined(separator: "\n") + "\n```\n"
        }
        try await render(links(40) + "\n" + source("B"))
        try await evaluate("await Quikan.whenDrawn()")
        try await readToTheEnd()
        try await evaluate("await Quikan.setContent(md); await Quikan.whenDrawn(); await frames_(60)", ["md": links(39) + "\n" + source("C")])
        XCTAssertEqual(reported.lines, [])
    }

    // MARK: - SVG and MathML blocks

    func test_topLevelSVGOrMath_syncsInBothDirections() async throws {
        let many = { (from: Int, n: Int) in (from..<(from + n)).map { "Paragraph \($0)\n\n" }.joined() }
        let svg = "<svg width=\"200\" height=\"60\">\n<path d=\"M0 0h200v60H0z\"/>\n</svg>\n\n"
        for block in [svg, "<math>\n<mfrac><mi>a</mi><mi>b</mi></mfrac>\n</math>\n\n"] {
            // The block is on lines 60 to 62, "Paragraph 130" on line 124.
            try await render(many(0, 30) + block + many(100, 60))
            reported.lines = []
            try await evaluate("""
                const p = [...document.querySelectorAll('#content > p')].find(e => e.textContent === 'Paragraph 130');
                await readerScrollsTo(() => p.offsetTop + 1);
                await frames_(3);
                """)
            XCTAssertEqual(try XCTUnwrap(reported.lines.last), 124, accuracy: 0.5, block)

            for (line, element) in [(60, "#content > :is(svg, math)"), (64, "#content > :is(svg, math) ~ p")] {
                try await evaluate("Quikan.syncFromEditor(line, 0)", ["line": line])
                try await waitUntil("Math.abs(document.querySelector('\(element)').getBoundingClientRect().top) <= 1")
            }
        }
    }

    // MARK: - A sync from the editor

    func test_syncFromEditor_arrivesWhereHeightsWereEstimated() async throws {
        let list = (0..<200).map { "- item \($0)" }.joined(separator: "\n")
        try await render(longText(300) + "\n" + list + "\n\n" + longText(60))

        // The list is on lines 600 to 799.
        try await evaluate("Quikan.syncFromEditor(700, 0)")
        try await waitUntil("Math.abs(itemRead() - 100) <= 1")
        try await evaluate("await frames_(30)")
        let item = try await evaluate("return itemRead()") as? Int
        XCTAssertEqual(Double(try XCTUnwrap(item)), 100, accuracy: 1, "moved away again")

        for line in [296, 476, 178, 562, 88, 386] { // block line / 2
            try await evaluate("Quikan.syncFromEditor(line, 0.4)", ["line": line])
            try await waitUntil("blockRead()[0] === \(line / 2) && Math.abs(blockRead()[1] - 0.4) < 0.05")
        }
        try await evaluate("await frames_(30)")
        XCTAssertEqual(reported.lines, [], "the editor was sent its own place back")
    }

    // MARK: - The place being read

    /// The size changes while the page is still on its way to a heading.
    func test_fontSizeDuringAJump_endsAtTheHeading() async throws {
        try await render(longText(300))
        try await evaluate("Quikan.scrollToAnchor('heading-240'); await frames_(4); Quikan.setFontSize(15)")
        try await waitUntil("Math.abs(document.getElementById('heading-240').getBoundingClientRect().top) <= 40")
        try await evaluate("await frames_(40)")
        let top = try await numbers("return [document.getElementById('heading-240').getBoundingClientRect().top]")
        XCTAssertEqual(top[0], 0, accuracy: 40)
    }

    func test_lookSettings_keepTheBlockBeingRead() async throws {
        let list = (0..<400).map { "- item \($0) " + String(repeating: "and some more words ", count: 8) }.joined(separator: "\n")
        let changes = ["Quikan.setFontSize(18)", "Quikan.setFontSize(20)", "Quikan.setPageWidth(400)",
                       "Quikan.setFonts({ body: 'Courier', heading: 'Courier', code: 'Courier' })"]
        for change in changes {
            for markdown in [longText(200), list] {
                try await evaluate("""
                    Quikan.setFontSize(16); Quikan.setPageWidth(860);
                    Quikan.setFonts({ body: 'Helvetica', heading: 'Helvetica', code: 'Menlo' });
                    """)
                try await render(markdown)
                // Down to the middle, past blocks that so get their real heights.
                try await evaluate("for (let y = 400; y < 9000; y += 400) { scrollTo(0, y); await frames_(2); } await readerScrollsTo(() => 9000)")
                reported.lines = []
                let isList = markdown == list
                let place = isList ? "return [itemRead(), 0]" : "return blockRead()"
                let before = try await numbers(place)
                try await evaluate(change + "; await frames_(40)")
                let after = try await numbers(place)
                XCTAssertEqual(after[0], before[0], accuracy: isList ? 2 : 0, change)
                XCTAssertEqual(after[1], before[1], accuracy: 0.1, change)
                XCTAssertEqual(reported.lines, [], "\(change) was reported as a scroll")
            }
        }
    }
}
