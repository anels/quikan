import PDFKit
import SwiftUI
import WebKit
import XCTest
@testable import Quikan

/// What the preview shows, opens, copies and exports of the files around a
/// document, with the real page, bridge and scheme handler.
@MainActor
final class PreviewFilesTests: XCTestCase {
    private var defaults: UserDefaults!
    private var folder: URL!
    private var windowsBefore: Set<ObjectIdentifier> = []

    override func setUp() async throws {
        try await super.setUp()
        defaults = try makeDefaults()
        folder = try makeTemporaryDirectory()
        // A clicked note opens in a window of its own.
        DocumentSession.defaults = defaults
        windowsBefore = Set(NSApp.windows.map(ObjectIdentifier.init))
    }

    override func tearDown() async throws {
        for window in NSApp.windows where !windowsBefore.contains(ObjectIdentifier(window)) {
            if let sheet = window.attachedSheet { window.endSheet(sheet) }
            if window.styleMask.contains(.titled) { window.close() }
        }
        DocumentSession.defaults = .standard
        try await super.tearDown()
    }

    private struct Preview {
        let document: DocumentViewModel
        let renderer: RenderViewModel
        let window: NSWindow

        @MainActor
        func js(_ script: String) async throws -> Any? {
            let web = try XCTUnwrap(renderer.webView)
            return try await web.callAsyncJavaScript(script, arguments: [:], in: nil, contentWorld: .page)
        }

        @MainActor
        func wait(until condition: String, line: UInt = #line) async throws {
            for _ in 0..<400 {
                if (try? await js("return Boolean(\(condition))") as? Bool) == true { return }
                try await Task.sleep(for: .milliseconds(25))
            }
            XCTFail("timed out waiting for \(condition)", line: line)
        }
    }

    private func openNote(_ markdown: String) async throws -> Preview {
        try await open(makeFile("note.md", in: folder, content: markdown))
    }

    private func open(_ file: URL) async throws -> Preview {
        let document = DocumentViewModel(openDocumentStore: OpenDocumentStore(defaults: defaults), settings: defaults)
        XCTAssertTrue(document.load(url: file))
        return try await show(document)
    }

    private func show(_ document: DocumentViewModel) async throws -> Preview {
        let renderer = RenderViewModel(settings: defaults, systemIsDark: false)
        let window = NSWindow(contentRect: NSRect(x: 60, y: 60, width: 800, height: 600),
                              styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: MarkdownRenderView(
            documentVM: document, renderVM: renderer, sidebarVM: SidebarViewModel()))
        window.orderFront(nil)
        addTeardownBlock { @MainActor in
            window.contentView = nil
            window.close()
        }
        try await waitUntil { renderer.isRendererReady }
        return Preview(document: document, renderer: renderer, window: window)
    }

    private func png(_ side: Int) throws -> Data {
        let image = try XCTUnwrap(NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: side, pixelsHigh: side, bitsPerSample: 8, samplesPerPixel: 4,
            hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        return try XCTUnwrap(image.representation(using: .png, properties: [:]))
    }

    private func export(_ kind: ExportKind, _ preview: Preview, to output: URL) async throws -> [String] {
        var missing: [String] = []
        let exporter = ExportViewModel(chooseDestination: { _, _, _ in output }, reportMissingResources: { missing = $0 })
        exporter.export(kind, document: preview.document, renderer: preview.renderer)
        try await waitUntil { !exporter.isExporting }
        XCTAssertNil(exporter.errorMessage)
        return missing
    }

    // MARK: - Reload

    private static let pictureWidth = "document.querySelector('#content img')?.naturalWidth"
    private static let topParagraph = """
        [...document.querySelectorAll('#content p')].find(p => p.getBoundingClientRect().bottom > 0)?.textContent
        """

    func testReloadShowsAReplacedPictureAndKeepsTheReadingPlace() async throws {
        let picture = folder.appendingPathComponent("diagram.png")
        try png(10).write(to: picture)
        let body = (0..<80).map { "Paragraph number \($0).\n\n" }.joined()
        let preview = try await openNote("![d](diagram.png)\n\n" + body)
        try await preview.wait(until: "\(Self.pictureWidth) === 10 && document.querySelectorAll('#content p').length === 81")
        _ = try await preview.js("""
            const p = document.querySelectorAll('#content p')[41];
            window.scrollTo({ top: scrollY + p.getBoundingClientRect().top + 3, behavior: 'instant' });
            """)
        let place = try await preview.js("return \(Self.topParagraph)") as? String
        XCTAssertEqual(place, "Paragraph number 40.")

        try png(400).write(to: picture)
        preview.document.requestReload()
        try await preview.wait(until: "\(Self.pictureWidth) === 400")
        try await preview.wait(until: "(\(Self.topParagraph)) === 'Paragraph number 40.'")
        XCTAssertFalse(preview.document.isDirty)
    }

    func testReloadWithOtherTextShowsAReplacedPicture() async throws {
        let picture = folder.appendingPathComponent("diagram.png")
        try png(10).write(to: picture)
        let preview = try await openNote("![d](diagram.png)\n")
        try await preview.wait(until: "\(Self.pictureWidth) === 10")
        try png(20).write(to: picture)
        try makeFile("note.md", in: folder, content: "![d](diagram.png)\n\nMore.\n")
        preview.document.requestReload()
        try await preview.wait(until: "document.getElementById('content').textContent.includes('More.')")
        try await preview.wait(until: "\(Self.pictureWidth) === 20")
    }

    func testAutomaticReloadOfTheSameTextDoesNotRedraw() async throws {
        try png(10).write(to: folder.appendingPathComponent("diagram.png"))
        let preview = try await openNote("![d](diagram.png)\n\nText.\n")
        try await preview.wait(until: "\(Self.pictureWidth) === 10")
        _ = try await preview.js("document.querySelector('#content img').isOld = true")
        preview.document.fileDidChange()
        // Drawn after anything that the reload could have sent.
        preview.document.updateText("![d](diagram.png)\n\nText.\n\nMore.\n")
        try await preview.wait(until: "document.getElementById('content').textContent.includes('More.')")
        let isOld = try await preview.js("return document.querySelector('#content img').isOld === true") as? Bool
        XCTAssertEqual(isOld, true)
    }

    // MARK: - Reading position

    func testReopensAtTheParagraphBeingReadAfterTextWasAddedAbove() async throws {
        let body = (0..<80).map { "Paragraph number \($0).\n\n" }.joined()
        let first = try await openNote("# Long\n\n" + body)
        try await first.wait(until: "document.querySelectorAll('#content p').length === 80")
        _ = try await first.js("""
            const p = document.querySelectorAll('#content p')[40];
            window.scrollTo({ top: scrollY + p.getBoundingClientRect().top + 3, behavior: 'instant' });
            """)
        try await waitUntil { self.defaults.array(forKey: "readingPositions")?.count == 1 }
        first.window.contentView = nil

        let added = (0..<60).map { "New text \($0).\n\n" }.joined()
        let second = try await openNote("# Long\n\n" + added + body)
        try await second.wait(until: "document.querySelectorAll('#content p').length === 140")
        try await second.wait(until: "window.scrollY > 0")
        let shown = try await second.js("return \(Self.topParagraph)") as? String
        XCTAssertEqual(shown, "Paragraph number 40.")
    }

    /// Another file of the folder takes the window, which stores the place once more.
    func testReopensAtTheParagraphAfterAnotherFileTookTheWindow() async throws {
        let body = (0..<80).map { "Paragraph number \($0).\n\n" }.joined()
        let first = try await openNote("# Long\n\n" + body)
        try await first.wait(until: "document.querySelectorAll('#content p').length === 80")
        _ = try await first.js("""
            const p = document.querySelectorAll('#content p')[40];
            window.scrollTo({ top: scrollY + p.getBoundingClientRect().top + 3, behavior: 'instant' });
            """)
        try await waitUntil { self.defaults.array(forKey: "readingPositions")?.count == 1 }
        let other = try makeFile("other.md", in: folder, content: "Other.\n")
        XCTAssertTrue(first.document.replace(with: other))
        first.renderer.startDocument(first.document.text, at: other)
        try await first.wait(until: "document.getElementById('content').textContent.includes('Other.')")
        first.window.contentView = nil

        let second = try await openNote("# Long\n\n" + (0..<60).map { "New text \($0).\n\n" }.joined() + body)
        try await second.wait(until: "document.querySelectorAll('#content p').length === 140 && window.scrollY > 0")
        let shown = try await second.js("return \(Self.topParagraph)") as? String
        XCTAssertEqual(shown, "Paragraph number 40.")
    }

    // MARK: - Names with a percent sign

    private func urlsOpened(by preview: Preview, count: Int) async throws -> [URL] {
        var urls: [URL] = []
        let token = NotificationCenter.default.addObserver(forName: .openLocalDocument, object: nil, queue: nil) {
            if let url = $0.object as? URL { urls.append(url) }
        }
        defer { NotificationCenter.default.removeObserver(token) }
        _ = try await preview.js("for (const a of document.querySelectorAll('#content a')) { a.click(); }")
        try await waitUntil { urls.count >= count }
        return urls
    }

    func testLinksToNamesWithAPercentSignOpen() async throws {
        let names = ["50% off.md", "a%20b.md", "50% café 資料.md", "100%.md", "plain note.md"]
        for name in names { try makeFile(name, in: folder) }
        let preview = try await openNote("""
            [1](<50% off.md>) [2](a%20b.md) [3](<50% café 資料.md>) [4](100%.md) [5](<plain note.md>)
            """)
        try await preview.wait(until: "document.querySelectorAll('#content a').length === 5")
        let urls = try await urlsOpened(by: preview, count: names.count)
        XCTAssertEqual(urls.map(\.path), names.map { folder.appendingPathComponent($0).path })
    }

    func testPicturesWithAPercentSignShowAndExport() async throws {
        let names = ["50% off.png", "a%20b.png", "50% café 資料.png", "100%.png", "plain picture.png"]
        for name in names { try png(4).write(to: folder.appendingPathComponent(name)) }
        let preview = try await openNote("""
            ![1](<50% off.png>) ![2](a%20b.png) ![3](<50% café 資料.png>) ![4](100%.png) ![5](<plain picture.png>)
            """)
        try await preview.wait(until: """
            document.querySelectorAll('#content img').length === 5
                && [...document.querySelectorAll('#content img')].every(img => img.naturalWidth === 4)
            """)
        let output = folder.appendingPathComponent("out.html")
        let missing = try await export(.html, preview, to: output)
        XCTAssertEqual(missing, [])
        let html = try String(contentsOf: output, encoding: .utf8)
        XCTAssertEqual(html.components(separatedBy: "src=\"data:image/png;base64,").count - 1, names.count)
    }

    /// The names exist outside the folder, and one of them also inside as it is written.
    func testEncodedWaysOutOfTheFolderStayClosed() async throws {
        let docs = folder.appendingPathComponent("docs", isDirectory: true)
        try makeFile("secret.md", in: folder)
        try png(4).write(to: folder.appendingPathComponent("secret.png"))
        try makeFile("docs/inside.md", in: folder)
        try png(4).write(to: docs.appendingPathComponent("a%20b.png"))
        let literal = try makeFile("docs/%2e%2e/secret.md", in: folder)
        let preview = try await open(makeFile("docs/note.md", in: folder, content: """
            [1](%2e%2e%2fsecret.md) [2](%2e%2e/secret.md) [3](%252e%252e%252fsecret.md) [4](inside.md)

            ![1](%2e%2e%2fsecret.png) ![2](%252e%252e%252fsecret.png) ![3](%25252e%25252e/secret.png) ![4](a%20b.png)
            """))
        // The page tries up to three addresses for a picture, and the last one needs the third.
        try await preview.wait(until: "[...document.querySelectorAll('#content img')].at(-1)?.naturalWidth === 4")
        let urls = try await urlsOpened(by: preview, count: 3)
        // Encoded twice, it is the name of a missing file in the folder.
        XCTAssertEqual(urls.map(\.path), [literal.path] + ["%2e%2e%2fsecret.md", "inside.md"].map { docs.appendingPathComponent($0).path })
        let widths = try await preview.js("return [...document.querySelectorAll('#content img')].map(img => img.naturalWidth)") as? [Int]
        XCTAssertEqual(widths, [0, 0, 0, 4])
    }

    // MARK: - Links

    private func resolve(_ href: String, in base: URL? = nil) -> URL? {
        WebRendererView.Coordinator.resolveLinkURL(href, relativeTo: base ?? folder)
    }

    /// As on Windows: the decoded name first, then the name as it is written.
    func testResolvedLinkPrefersTheDecodedName() throws {
        let written = try makeFile("a%20b.md", in: folder)
        XCTAssertEqual(resolve("a%20b.md")?.path, written.path)
        let decoded = try makeFile("a b.md", in: folder)
        XCTAssertEqual(resolve("a%20b.md")?.path, decoded.path)
        XCTAssertEqual(resolve("gone%20away.md")?.lastPathComponent, "gone away.md")
    }

    func testResolvedLinkTakesATildeForAName() throws {
        let note = try makeFile("~/n.md", in: folder)
        XCTAssertEqual(resolve("~/n.md")?.path, note.path)
    }

    func testResolvedLinkKeepsItsFragmentAndDropsItsQuery() throws {
        try makeFile("50% off.md", in: folder)
        let url = try XCTUnwrap(resolve("50%%20off.md?x=1#50%%20caf%C3%A9"))
        XCTAssertEqual(url.lastPathComponent, "50% off.md")
        XCTAssertEqual(url.fragment(percentEncoded: false), "50% café")
    }

    func testNoCandidateOfALinkLeavesTheFolder() throws {
        let docs = folder.appendingPathComponent("docs", isDirectory: true)
        try makeFile("docs/a.md", in: folder)
        let secret = try makeFile("secret.md", in: folder)
        try FileManager.default.createSymbolicLink(at: docs.appendingPathComponent("50% off.md"), withDestinationURL: secret)
        for href in ["../secret.md", "%2e%2e/secret.md", "%2e%2e%2fsecret.md", "..%2Fsecret.md", "50%%20off.md", "a/%2e%2e/../secret.md",
                     secret.path, "a.md%00/../../secret.md", "../docs-evil/%2e%2e/secret.md"] {
            guard let url = resolve(href, in: docs) else { continue }
            XCTAssertFalse(WebRendererView.Coordinator.mayOpenClickedLink(url, in: docs), "\(href) -> \(url.path)")
        }
    }

    /// The address is shown while the pointer is on the link.
    func testHoveredAddressGoesAwayWithThePointer() async throws {
        let note = try makeFile("other.md", in: folder)
        let preview = try await openNote("[other](other.md)\n\nText.\n")
        try await preview.wait(until: "document.querySelector('#content a') !== null")
        func move(_ event: String) async throws {
            _ = try await preview.js("document.querySelector('#content a').dispatchEvent(new MouseEvent('\(event)', { bubbles: true }))")
        }
        try await move("mouseover")
        try await waitUntil { preview.renderer.hoveredURL == note.path }
        try await move("mouseout")
        try await waitUntil { preview.renderer.hoveredURL != note.path }
        XCTAssertEqual(preview.renderer.hoveredURL, "")
    }

    // MARK: - Copy Link

    /// Right-clicks the nth link and picks Copy Link in the menu that WebKit made.
    /// - Returns: what was copied, or nil when the item still runs WebKit's own action.
    private func copiedLink(_ index: Int, in preview: Preview) async throws -> String? {
        let web = try XCTUnwrap(preview.renderer.webView as? RendererWebView)
        let pasteboard = NSPasteboard.withUniqueName()
        defer { pasteboard.releaseGlobally() }
        web.pasteboard = pasteboard
        let found = try await preview.js("""
            const box = document.querySelectorAll('#content a')[\(index)].getBoundingClientRect();
            return [box.left + box.width / 2, box.top + box.height / 2];
            """)
        let at = try XCTUnwrap(found as? [Double])
        let point = web.convert(NSPoint(x: at[0], y: at[1]), to: nil)
        var item: NSMenuItem?
        var isOurs = false
        let token = NotificationCenter.default.addObserver(forName: NSMenu.didBeginTrackingNotification, object: nil, queue: nil) { note in
            guard let menu = note.object as? NSMenu else { return }
            // The menu is not open yet, so it cannot be closed here.
            RunLoop.main.add(Timer(timeInterval: 0.05, repeats: true) { timer in
                if item == nil, let index = menu.items.firstIndex(where: { $0.identifier?.rawValue == "WKMenuItemIdentifierCopyLink" }) {
                    item = menu.items[index]
                    isOurs = menu.items[index].target === web
                    // WebKit's own action would write to the user's clipboard.
                    if isOurs { menu.performActionForItem(at: index) }
                }
                menu.cancelTrackingWithoutAnimation()
                timer.invalidate()
            }, forMode: .common)
        }
        defer { NotificationCenter.default.removeObserver(token) }
        // Before WebKit paints the link, a click can open a background menu or no menu at all.
        for _ in 0..<20 where item == nil {
            for type in [NSEvent.EventType.rightMouseDown, .rightMouseUp] {
                preview.window.sendEvent(try XCTUnwrap(NSEvent.mouseEvent(
                    with: type, location: point, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                    windowNumber: preview.window.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1)))
            }
            for _ in 0..<20 where item == nil {
                try await Task.sleep(for: .milliseconds(25))
            }
        }
        XCTAssertNotNil(item, "no Copy Link in the menu")
        return isOurs ? pasteboard.string(forType: .string) : nil
    }

    func testCopyLinkGivesTheAddressThatOpeningItWouldUse() async throws {
        let note = try makeFile("notes/50% off.md", in: folder)
        let preview = try await openNote("""
            # Top

            [relative](<notes/50% off.md>)

            [anchor](#top)

            [web](https://example.com/a?b=1)
            """)
        try await preview.wait(until: "document.querySelectorAll('#content a').length === 3")
        let relative = try await copiedLink(0, in: preview)
        XCTAssertEqual(relative, note.absoluteString)
        let anchor = try await copiedLink(1, in: preview)
        XCTAssertEqual(anchor, folder.appendingPathComponent("note.md").absoluteString + "#top")
        let web = try await copiedLink(2, in: preview)
        XCTAssertNil(web, "WebKit copies a web link as it is")
    }

    /// Without the page's word on which link it is, WebKit's action could copy a path in the app.
    func testCopyLinkIsOffWhenTheLinkIsNotKnown() throws {
        let menu = NSMenu()
        let item = menu.addItem(withTitle: "Copy Link", action: #selector(NSText.copy(_:)), keyEquivalent: "")
        item.identifier = NSUserInterfaceItemIdentifier("WKMenuItemIdentifierCopyLink")
        let event = try XCTUnwrap(NSEvent.mouseEvent(
            with: .rightMouseDown, location: .zero, modifierFlags: [], timestamp: 0,
            windowNumber: 0, context: nil, eventNumber: 0, clickCount: 1, pressure: 1))
        RendererWebView(frame: .zero).willOpenMenu(menu, with: event)
        XCTAssertNil(item.action)
    }

    func testCopyLinkInAnUntitledDocumentGivesTheLinkAsWritten() async throws {
        let document = DocumentViewModel(openDocumentStore: OpenDocumentStore(defaults: defaults), settings: defaults)
        document.newDocument()
        document.updateText("# Top\n\n[relative](notes/a.md)\n\n[anchor](#top)")
        let preview = try await show(document)
        try await preview.wait(until: "document.querySelectorAll('#content a').length === 2")
        let relative = try await copiedLink(0, in: preview)
        XCTAssertEqual(relative, "notes/a.md")
        let anchor = try await copiedLink(1, in: preview)
        XCTAssertEqual(anchor, "#top")
    }

    // MARK: - PDF bookmarks

    /// Each bookmark's page beside the page its heading is on. Every section is long and
    /// ends with a word of its own, which tells the pages apart.
    private func assertBookmarks(_ markdown: String, titles: [String], sections: [String],
                                 file: StaticString = #filePath, line: UInt = #line) async throws {
        let preview = try await openNote(markdown)
        try await preview.wait(until: "document.querySelectorAll('#content h1, #content h2').length === \(titles.count)")
        let output = folder.appendingPathComponent("out.pdf")
        _ = try await export(.pdf, preview, to: output)
        let pdf = try XCTUnwrap(PDFDocument(url: output))
        let pages = (0..<pdf.pageCount).map { pdf.page(at: $0)?.string ?? "" }
        var found: [(title: String, page: Int)] = []
        func walk(_ node: PDFOutline) {
            for index in 0..<node.numberOfChildren {
                guard let child = node.child(at: index), let page = child.destination?.page else { continue }
                found.append((child.label ?? "", pdf.index(for: page)))
                walk(child)
            }
        }
        walk(try XCTUnwrap(pdf.outlineRoot))
        XCTAssertEqual(found.map(\.title), titles, file: file, line: line)
        // The marker is the first word under each heading.
        let expected = sections.map { marker in pages.firstIndex { $0.contains(marker) } ?? -1 }
        XCTAssertEqual(found.map(\.page), expected, "\(pages.map { $0.prefix(300) })", file: file, line: line)
        XCTAssertGreaterThan(Set(expected).count, 2, "the headings are to be on different pages", file: file, line: line)
    }

    private func section(_ title: String, _ marker: String) -> String {
        "## \(title)\n\n\(marker)\n\n" + String(repeating: String(repeating: "Lorem ipsum dolor sit amet. ", count: 20) + "\n\n", count: 12)
    }

    func testBookmarksPointToTheirHeadingsWithATableOfContents() async throws {
        // The introduction names every section, as one often does.
        let text = "# Guide\n\nmark-a\n\nThis guide covers setup, usage and then tips.\n\n[TOC]\n\n"
            + section("Setup", "mark-b") + section("🚀 Usage", "mark-c") + section("⚙️ Tips", "mark-d")
        try await assertBookmarks(text, titles: ["Guide", "Setup", "🚀 Usage", "⚙️ Tips"], sections: ["mark-a", "mark-b", "mark-c", "mark-d"])
    }

    func testBookmarksWithATableOfContentsInTheMiddleAndRepeatedTitles() async throws {
        let text = "# Guide\n\nmark-a\n\n" + section("Example", "mark-b") + "[TOC]\n\n"
            + section("Example", "mark-c") + section("2. Notes", "mark-d") + section("Example", "mark-e") + "[TOC]\n"
        try await assertBookmarks(text, titles: ["Guide", "Example", "Example", "2. Notes", "Example"],
                                  sections: ["mark-a", "mark-b", "mark-c", "mark-d", "mark-e"])
    }

    func testBookmarksWithATableOfContentsFirst() async throws {
        let text = "[TOC]\n\n" + section("Setup", "mark-a") + section("Usage", "mark-b") + section("Setup", "mark-c")
        try await assertBookmarks(text, titles: ["Setup", "Usage", "Setup"], sections: ["mark-a", "mark-b", "mark-c"])
    }
}
