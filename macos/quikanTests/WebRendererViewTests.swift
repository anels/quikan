import WebKit
import XCTest
@testable import Quikan

final class WebRendererViewTests: XCTestCase {

    /// WebKit reports a navigation replaced by a newer one as an NSError in
    /// NSURLErrorDomain, not as a Swift URLError. It must still be recognised.
    func test_isSupersededNavigation_cancelledNSError_returnsTrue() {
        let error = NSError(domain: NSURLErrorDomain, code: NSURLErrorCancelled)

        let result = WebRendererView.Coordinator.isSupersededNavigation(error)

        XCTAssertTrue(result)
    }

    /// A renderer page that genuinely fails to load has to be recovered.
    func test_isSupersededNavigation_fileDoesNotExist_returnsFalse() {
        let error = NSError(domain: NSURLErrorDomain, code: NSURLErrorFileDoesNotExist)

        let result = WebRendererView.Coordinator.isSupersededNavigation(error)

        XCTAssertFalse(result)
    }

    func test_isSupersededNavigation_webKitError_returnsFalse() {
        let error = NSError(
            domain: WKError.errorDomain,
            code: WKError.Code.webContentProcessTerminated.rawValue
        )

        let result = WebRendererView.Coordinator.isSupersededNavigation(error)

        XCTAssertFalse(result)
    }


    private let docsDir = URL(fileURLWithPath: "/Users/me/docs/", isDirectory: true)

    private func resolve(_ href: String, _ dir: URL? = nil) -> URL? {
        WebRendererView.Coordinator.resolveLinkURL(href, relativeTo: dir ?? docsDir)
    }

    /// Relative links point at the open file's directory, not the app bundle (#22).
    func test_resolveLinkURL_subdirectory_resolvesAgainstDocumentDirectory() {
        XCTAssertEqual(resolve("dir_name/file_name.md")?.path, "/Users/me/docs/dir_name/file_name.md")
    }

    func test_resolveLinkURL_dotSlash_resolvesToSameDirectory() {
        XCTAssertEqual(resolve("./same.md")?.path, "/Users/me/docs/same.md")
    }

    func test_resolveLinkURL_parentDirectory_collapsesDotDot() {
        let url = resolve("../dir_name/file_name.md")

        XCTAssertEqual(url?.absoluteString, "file:///Users/me/dir_name/file_name.md")
    }

    func test_resolveLinkURL_absolutePath_staysAbsolute() {
        XCTAssertEqual(resolve("/path/to/file.md")?.absoluteString, "file:///path/to/file.md")
    }

    /// A base without a trailing slash would otherwise drop its last component.
    func test_resolveLinkURL_baseWithoutTrailingSlash_keepsLastComponent() throws {
        let dir = try XCTUnwrap(URL(string: "file:///Users/me/docs"))

        XCTAssertEqual(resolve("file.md", dir)?.path, "/Users/me/docs/file.md")
    }

    func test_resolveLinkURL_percentEncodedName_decodesToPath() {
        XCTAssertEqual(resolve("my%20notes/%E8%B3%87%E6%96%99.md")?.path, "/Users/me/docs/my notes/資料.md")
    }

    func test_resolveLinkURL_unencodedName_resolves() {
        XCTAssertEqual(resolve("my notes/資料.md")?.path, "/Users/me/docs/my notes/資料.md")
    }

    func testRenderRevisionAcceptsOnlyTheExpectedDigest() throws {
        let command = RendererCommand.setContent(markdown: "text")
        let args = try XCTUnwrap(command.scriptCall?.arguments)
        XCTAssertEqual(RendererPayload.decodeRevision(args), ReadingPosition.revision(of: "text"))
        XCTAssertNil(RendererPayload.decodeRevision(["revision": NSNull()]))
        XCTAssertNil(RendererPayload.decodeRevision(["revision": String(repeating: "A", count: 44)]))
    }

    func test_resolveLinkURL_fragment_keepsMarkdownExtension() {
        let url = resolve("other.md#caf%C3%A9")
        XCTAssertEqual(url?.fragment(percentEncoded: false), "café")

        XCTAssertEqual(url?.path, "/Users/me/docs/other.md")
        XCTAssertEqual(url?.pathExtension, "md")
    }

    func test_resolveLinkURL_https_unchanged() {
        XCTAssertEqual(resolve("https://example.com/a?b=1")?.absoluteString, "https://example.com/a?b=1")
    }

    func test_resolveLinkURL_mailto_unchanged() {
        XCTAssertEqual(resolve("mailto:someone@example.com")?.absoluteString, "mailto:someone@example.com")
    }

    func test_resolveLinkURL_relativeWithoutOpenFile_returnsNil() {
        XCTAssertNil(WebRendererView.Coordinator.resolveLinkURL("file.md", relativeTo: nil))
    }

    func test_resolveLinkURL_absoluteURLWithoutOpenFile_resolves() {
        let url = WebRendererView.Coordinator.resolveLinkURL("https://example.com", relativeTo: nil)

        XCTAssertEqual(url?.absoluteString, "https://example.com")
    }


    func test_linkDestination_markdownFile_opensInQuikan() {
        let url = URL(fileURLWithPath: "/tmp/a.MD")
        XCTAssertEqual(LinkDestination.of(url, allowsLocalFiles: false), .document)
    }

    func test_linkDestination_otherLocalFile_onlyWhenAllowed() {
        let url = URL(fileURLWithPath: "/tmp/a.pdf")
        XCTAssertEqual(LinkDestination.of(url, allowsLocalFiles: true), .external)
        XCTAssertEqual(LinkDestination.of(url, allowsLocalFiles: false), .ignored)
    }

    /// A local file whose type could run is only revealed: clicking a link must
    /// never start a program (the Windows shell has the same rule).
    func test_linkDestination_runnableLocalFile_isOnlyRevealed() {
        for name in ["setup.command", "Evil.app", "run.terminal", "x.sh", "no-extension"] {
            let url = URL(fileURLWithPath: "/tmp/\(name)")
            XCTAssertEqual(LinkDestination.of(url, allowsLocalFiles: true), .reveal, name)
        }
        for name in ["a.png", "a.PDF", "a.txt"] {
            let url = URL(fileURLWithPath: "/tmp/\(name)")
            XCTAssertEqual(LinkDestination.of(url, allowsLocalFiles: true), .external, name)
        }
    }

    /// The name on the link says nothing about the file behind it: a picture
    /// name that leads to a script would run the script.
    func test_linkDestination_safeNameLeadingToAnotherType_isOnlyRevealed() throws {
        let folder = try makeTemporaryDirectory()
        let script = folder.appendingPathComponent("run.command")
        let photo = folder.appendingPathComponent("photo.png")
        try Data().write(to: script)
        try Data().write(to: photo)
        func link(_ name: String, to target: URL) throws -> URL {
            let url = folder.appendingPathComponent(name)
            try FileManager.default.createSymbolicLink(at: url, withDestinationURL: target)
            return url
        }
        let toScript = try link("shot.png", to: script)
        let chained = try link("chained.png", to: toScript)
        let toPhoto = try link("other.png", to: photo)
        let scriptName = try link("photo.command", to: photo)
        let alias = folder.appendingPathComponent("alias.png")
        try URL.writeBookmarkData(
            script.bookmarkData(options: .suitableForBookmarkFile), to: alias)

        for url in [toScript, chained, alias, scriptName] {
            XCTAssertEqual(LinkDestination.of(url, allowsLocalFiles: true), .reveal, url.lastPathComponent)
        }
        XCTAssertEqual(LinkDestination.of(toPhoto, allowsLocalFiles: true), .external)
    }

    func test_linkDestination_appScheme_isIgnored() throws {
        let url = try XCTUnwrap(URL(string: "vscode://file/x"))
        XCTAssertEqual(LinkDestination.of(url, allowsLocalFiles: true), .ignored)
    }


    func test_isOpenableLinkURL_webMailAndFile_areOpened() throws {
        for href in ["http://example.com", "https://example.com", "mailto:a@example.com", "file:///Users/me/a.pdf"] {
            let url = try XCTUnwrap(URL(string: href))
            XCTAssertTrue(WebRendererView.Coordinator.isOpenableLinkURL(url), href)
        }
    }

    /// linkClicked can be sent by any script on the page, so the app's URL scheme is never opened (#28).
    func test_isOpenableLinkURL_otherSchemes_areNotOpened() throws {
        for href in ["javascript:void(0)", "vscode://file/a", "x-apple.systempreferences:", "ftp://example.com"] {
            let url = try XCTUnwrap(URL(string: href))
            XCTAssertFalse(WebRendererView.Coordinator.isOpenableLinkURL(url), href)
        }
    }


    func test_clickedFileLink_needsADocumentFolder() {
        let file = URL(fileURLWithPath: "/tmp/outside/secret.md")
        XCTAssertFalse(WebRendererView.Coordinator.mayOpenClickedLink(file, in: nil))
        XCTAssertFalse(WebRendererView.Coordinator.mayOpenClickedLink(file, in: URL(fileURLWithPath: "/tmp/docs", isDirectory: true)))
        XCTAssertTrue(WebRendererView.Coordinator.mayOpenClickedLink(file, in: URL(fileURLWithPath: "/tmp/outside", isDirectory: true)))
        XCTAssertTrue(WebRendererView.Coordinator.mayOpenClickedLink(URL(string: "https://example.com")!, in: nil))
    }

    /// WebKit resolves these against renderer.html in the app bundle, not the document.
    func test_contextMenu_hasNoItemsThatNavigateByWebKit() throws {
        let webView = RendererWebView(frame: NSRect(x: 0, y: 0, width: 300, height: 200))
        let menu = NSMenu()
        for name in ["OpenLink", "OpenLinkInNewWindow", "DownloadLinkedFile", "CopyLink"] {
            let item = NSMenuItem(title: name, action: nil, keyEquivalent: "")
            item.identifier = NSUserInterfaceItemIdentifier("WKMenuItemIdentifier" + name)
            menu.addItem(item)
        }
        let event = try XCTUnwrap(NSEvent.mouseEvent(
            with: .rightMouseDown, location: .zero, modifierFlags: [], timestamp: 0,
            windowNumber: 0, context: nil, eventNumber: 0, clickCount: 1, pressure: 1))

        webView.willOpenMenu(menu, with: event)

        XCTAssertEqual(menu.items.map(\.title), ["CopyLink"])
    }

    /// HSplitView sends a zero-height frame on every live-resize step; applying
    /// it would make the page lay out in an empty viewport (white flash).
    func test_setFrameSize_zeroHeight_keepsPreviousSize() {
        let webView = RendererWebView(frame: NSRect(x: 0, y: 0, width: 300, height: 200))

        webView.setFrameSize(NSSize(width: 780, height: 0))

        XCTAssertEqual(webView.frame.size, NSSize(width: 300, height: 200))
    }

    func test_setFrameSize_zeroWidth_keepsPreviousSize() {
        let webView = RendererWebView(frame: NSRect(x: 0, y: 0, width: 300, height: 200))

        webView.setFrameSize(NSSize(width: 0, height: 700))

        XCTAssertEqual(webView.frame.size, NSSize(width: 300, height: 200))
    }

    func test_setFrameSize_realSize_isApplied() {
        let webView = RendererWebView(frame: NSRect(x: 0, y: 0, width: 300, height: 200))

        webView.setFrameSize(NSSize(width: 400, height: 300))

        XCTAssertEqual(webView.frame.size, NSSize(width: 400, height: 300))
    }
}


@MainActor
final class RendererDropTests: XCTestCase {
    /// A file dropped on the preview must not replace the renderer page with the file.
    /// AppKit only offers a drag to a view that registered for one of its types.
    func test_preview_registersForNoDrag() async throws {
        let webView = RendererWebView(frame: NSRect(x: 0, y: 0, width: 600, height: 400),
                                      configuration: WKWebViewConfiguration())
        let window = NSWindow(contentRect: NSRect(x: 80, y: 80, width: 600, height: 400),
                              styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = webView
        window.makeKeyAndOrderFront(nil)
        addTeardownBlock { @MainActor in window.close() }
        XCTAssertTrue(WebRendererView.Coordinator.loadRenderer(into: webView))
        // WebKit registers its types as the page comes up.
        try await Task.sleep(for: .seconds(1))
        XCTAssertEqual(webView.registeredDraggedTypes, [])
    }
}

@MainActor
final class RendererScriptTests: XCTestCase {
    private var webView: WKWebView!

    override func setUp() async throws {
        let rendererURL = try XCTUnwrap(HTMLBuilder.rendererURL())
        let resourcesDir = try XCTUnwrap(HTMLBuilder.webResourcesDirectory())
        // Visibility checks need layout, so use a WKWebView with a real size
        webView = WKWebView(frame: NSRect(x: 0, y: 0, width: 800, height: 400))
        webView.loadFileURL(rendererURL, allowingReadAccessTo: resourcesDir)
        try await waitUntil("typeof Quikan !== 'undefined' && document.readyState === 'complete'")
    }

    override func tearDown() async throws {
        webView = nil
    }

    private func waitUntil(_ condition: String, timeout: TimeInterval = 10) async throws {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if let ok = try? await webView.evaluateJavaScript(condition) as? Bool, ok { return }
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        XCTFail("timed out waiting for: \(condition)")
    }

    @discardableResult
    private func render(_ markdown: String) async throws -> String {
        let result = try await webView.callAsyncJavaScript(
            "await Quikan.setContent(md); return document.getElementById('content').innerHTML;",
            arguments: ["md": markdown],
            in: nil,
            contentWorld: .page
        )
        return try XCTUnwrap(result as? String)
    }

    private func evaluate(_ script: String) async throws -> Any? {
        try await webView.callAsyncJavaScript(script, arguments: [:], in: nil, contentWorld: .page)
    }


    func test_fragmentLinkBackAndForwardRestoreThePlacesLeftInWebKit() async throws {
        let reader = RenderViewModel(settings: try makeDefaults())
        let coordinator = WebRendererView.Coordinator(renderVM: reader, sidebarVM: SidebarViewModel())
        let controller = webView.configuration.userContentController
        controller.add(coordinator, name: "jumped")
        defer { controller.removeScriptMessageHandler(forName: "jumped") }
        reader.webView = webView
        reader.rendererDidLoad()
        let markdown = "# Camera settings\n\n" + String(repeating: "Paragraph.\n\n", count: 40)
            + "## Field notes\n\n[Back to camera settings](#camera-settings)\n"
        try await render(markdown)
        reader.noteRenderSucceeded(revision: ReadingPosition.revision(of: markdown))
        _ = try await evaluate("window.scrollTo(0, document.body.scrollHeight)")
        try await waitUntil("scrollY > 500")
        _ = try await evaluate("document.querySelector('#content a').click()")
        try await waitUntil("scrollY < 150")
        for _ in 0..<100 where !reader.canGoBack { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertTrue(reader.canGoBack)
        XCTAssertFalse(reader.canGoForward)
        reader.navigateHistory(backward: true)
        try await waitUntil("document.querySelector('#content a').getBoundingClientRect().bottom <= innerHeight + 1")
        for _ in 0..<100 where !reader.canGoForward { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertTrue(reader.canGoForward)
        reader.navigateHistory(backward: false)
        try await waitUntil("scrollY < 150")
    }

    func testClearReadingPositionsPreventsOutgoingRecaptureUntilTheNextScroll() async throws {
        let defaults = try makeDefaults()
        defaults.set(1.9, forKey: "readingLineHeight")
        defaults.set("relaxed", forKey: "paragraphSpacing")
        defaults.set(true, forKey: "wrapCodeBlocks")
        let reader = RenderViewModel(settings: defaults)
        reader.webView = webView
        let markdown = "# First\n\n" + String(repeating: "Paragraph.\n\n", count: 80)
        reader.showDocument(markdown, at: URL(fileURLWithPath: "/a.md"))
        reader.rendererDidLoad()
        try await waitUntil("document.querySelector('#content h1')?.textContent === 'First'")
        reader.noteRenderSucceeded(revision: ReadingPosition.revision(of: markdown))
        try await waitUntil("""
            document.documentElement.style.getPropertyValue('--reading-line-height') === '1.9'
            && document.documentElement.dataset.paragraphSpacing === 'relaxed'
            && document.documentElement.hasAttribute('data-wrap-code')
            """)
        _ = try await evaluate("window.scrollTo(0, 600); window.dispatchEvent(new Event('scroll'));")
        ReadingHistory.clear(in: defaults)
        reader.startDocument("# Second", at: URL(fileURLWithPath: "/b.md"))
        try await waitUntil("document.querySelector('#content h1')?.textContent === 'Second'")
        XCTAssertNil(defaults.array(forKey: "readingPositions"))
    }

    func testSwitchingDocumentsKeepsTheOutgoingReadingPositionInTheNativeBridge() async throws {
        let defaults = try makeDefaults()
        let reader = RenderViewModel(settings: defaults)
        let bridge = WKWebViewRendererBridge(webView: webView)
        reader.bridge = bridge
        let first = URL(fileURLWithPath: "/tmp/a.md")
        let second = URL(fileURLWithPath: "/tmp/b.md")
        let markdown = "# First\n\n" + String(repeating: "A paragraph of text.\n\n", count: 80)
        reader.showDocument(markdown, at: first)
        reader.rendererDidLoad()
        try await waitUntil("document.querySelector('#content h1')?.textContent === 'First'")
        let revision = ReadingPosition.revision(of: markdown)
        reader.noteRenderSucceeded(revision: revision)
        _ = try await evaluate("window.scrollTo({ top: 600, behavior: 'instant' })")
        reader.startDocument("# Second", at: second)
        try await waitUntil("document.querySelector('#content h1')?.textContent === 'Second'")

        for _ in 0..<100 where defaults.array(forKey: "readingPositions")?.isEmpty != false {
            try await Task.sleep(for: .milliseconds(20))
        }
        let reopened = ReadingHistory(settings: defaults)
        reopened.setDocument(first)
        guard case let .restoreReadingPosition(position, true)? = reopened.didRender(revision: revision) else {
            return XCTFail("Expected the outgoing file's saved place")
        }
        XCTAssertGreaterThan(position.ratio, 0)
        let scrollY = try await evaluate("return window.scrollY;") as? NSNumber
        XCTAssertEqual(scrollY?.doubleValue, 0)
        withExtendedLifetime(bridge) {}
    }

    func testFailedProvisionalNavigationPreservesTheVisibleDocumentAndScroll() async throws {
        let reader = RenderViewModel(settings: try makeDefaults())
        let coordinator = WebRendererView.Coordinator(renderVM: reader, sidebarVM: SidebarViewModel())
        coordinator.webView = webView
        reader.rendererDidLoad()
        _ = try await render("# Current document\n\n" + String(repeating: "A paragraph.\n\n", count: 80))
        let initial = try await evaluate("""
            window.scrollTo({top: 600, behavior: 'instant'});
            return window.scrollY;
            """) as? Double
        let position = try XCTUnwrap(initial)
        XCTAssertGreaterThan(position, 0)

        // The active renderer did not commit this navigation.
        coordinator.webView(webView, didFailProvisionalNavigation: nil,
                            withError: URLError(.fileDoesNotExist))
        let drained = expectation(description: "navigation failure callback processed")
        DispatchQueue.main.async { drained.fulfill() }
        await fulfillment(of: [drained], timeout: 2)

        XCTAssertTrue(reader.isRendererReady)
        let title = try await evaluate("return document.querySelector('#content h1')?.textContent;") as? String
        let after = try await evaluate("return window.scrollY;") as? Double
        XCTAssertEqual(title, "Current document")
        XCTAssertEqual(after, position)
    }

    func testTOCStructureChangesEvenWhenItsTextIsUnchanged() async throws {
        _ = try await render("[TOC]\n\n# AB\n\nText")
        let changed = try await evaluate("""
            return QuikanParts.fillTOCHolds(document.getElementById('content'), [
                { title: 'A', anchor: 'a', level: 1 }, { title: 'B', anchor: 'b', level: 1 }
            ]);
            """) as? Bool
        XCTAssertEqual(changed, true)
        let headings = try await evaluate("return [...document.querySelectorAll('nav.quikan-toc li')].map(el => el.textContent);")
        XCTAssertEqual(headings as? [String], ["A", "B"])
    }

    /// Two reports close together on different callbacks are one crash. The wall
    /// clock can also be set back between two crashes.
    func test_crashReportedAnotherWay_longBeforeOrAfter_isRecovered() async throws {
        let reader = RenderViewModel()
        let coordinator = WebRendererView.Coordinator(renderVM: reader, sidebarVM: SidebarViewModel())
        coordinator.webView = webView
        var time = Date(timeIntervalSince1970: 10_000)
        coordinator.now = { time }
        for (step, isLoadFailure) in [(0.0, false), (-3600.0, true), (5.0, false)] {
            time += step
            reader.rendererDidLoad()
            let bridge = RecordingRendererBridge()
            reader.bridge = bridge
            if isLoadFailure {
                coordinator.webView(webView, didFail: nil, withError: URLError(.networkConnectionLost))
            } else {
                coordinator.webViewWebContentProcessDidTerminate(webView)
            }
            try await Task.sleep(for: .milliseconds(200))
            // A renderer marked as failed queues the text instead of sending it.
            reader.renderMarkdown("after crash \(step)")
            XCTAssertEqual(bridge.drawnContent, [], "crash at clock step \(step) was ignored")
        }
    }

    func test_crashRightAfterARecovery_isRecoveredToo_butOneCrashOnlyOnce() async throws {
        let reader = RenderViewModel()
        let coordinator = WebRendererView.Coordinator(renderVM: reader, sidebarVM: SidebarViewModel())
        coordinator.webView = webView
        let time = Date(timeIntervalSince1970: 10_000)
        coordinator.now = { time }
        var failures = 0
        let recovers = { () async throws -> Bool in
            reader.rendererDidLoad()
            let bridge = RecordingRendererBridge()
            reader.bridge = bridge
            failures += 1
            coordinator.webViewWebContentProcessDidTerminate(self.webView)
            try await Task.sleep(for: .milliseconds(100))
            reader.renderMarkdown("after crash \(failures)")
            return bridge.drawnContent.isEmpty
        }
        let first = try await recovers()
        let second = try await recovers()
        XCTAssertTrue(first)
        XCTAssertTrue(second, "the second crash was taken for the first")
        // The load it broke off reports the same crash again.
        reader.rendererDidLoad()
        let bridge = RecordingRendererBridge()
        reader.bridge = bridge
        coordinator.webView(webView, didFail: nil, withError: URLError(.networkConnectionLost))
        try await Task.sleep(for: .milliseconds(100))
        reader.renderMarkdown("same crash")
        XCTAssertEqual(bridge.drawnContent, ["same crash"])
    }

    /// Any script on the page can post a link.
    func test_linkClicked_opensOnlyFilesInTheDocumentsFolder() async throws {
        let root = try makeTemporaryDirectory()
        let docs = root.appendingPathComponent("docs", isDirectory: true)
        try FileManager.default.createDirectory(at: docs, withIntermediateDirectories: true)
        for file in [root.appendingPathComponent("outside.md"), docs.appendingPathComponent("inside.md")] {
            try "text".write(to: file, atomically: true, encoding: .utf8)
        }
        let coordinator = WebRendererView.Coordinator(renderVM: RenderViewModel(), sidebarVM: SidebarViewModel())
        coordinator.schemeHandler.baseDirectory = docs
        webView.configuration.userContentController.add(coordinator, name: "linkClicked")
        var opened: [String] = []
        let token = NotificationCenter.default.addObserver(forName: .openLocalDocument, object: nil, queue: nil) {
            if let url = $0.object as? URL { opened.append(url.lastPathComponent) }
        }
        defer { NotificationCenter.default.removeObserver(token) }

        _ = try await evaluate("""
            const handlers = window.webkit.messageHandlers;
            handlers.linkClicked.postMessage("../outside.md");
            handlers.linkClicked.postMessage("inside.md");
            """)

        // Links open in the order they were posted, so the outside one had its turn.
        try await waitUntil { opened.contains("inside.md") }
        XCTAssertEqual(opened, ["inside.md"])
    }

    func testRenderFailureFollowedBySuccessClearsAlert() async throws {
        let reader = RenderViewModel()
        let coordinator = WebRendererView.Coordinator(renderVM: reader, sidebarVM: SidebarViewModel())
        let controller = webView.configuration.userContentController
        for name in ["renderFailed", "renderComplete"] {
            controller.add(coordinator, name: name)
        }
        _ = try await evaluate("window.webkit.messageHandlers.renderFailed.postMessage('first');")
        XCTAssertNotNil(reader.renderFailureMessage)
        _ = try await evaluate("""
            const handlers = window.webkit.messageHandlers;
            handlers.renderFailed.postMessage("failed");
            handlers.renderComplete.postMessage({hasDiagrams: true});
            """)
        await Task.yield()
        XCTAssertNil(reader.renderFailureMessage)
    }

    func testReadingPositionRoundTripsThroughWebKitAfterReopen() async throws {
        let suite = "com.quikan.app.tests.ReadingPosition"
        let settings = try XCTUnwrap(UserDefaults(suiteName: suite))
        settings.removePersistentDomain(forName: suite)
        defer { settings.removePersistentDomain(forName: suite) }
        settings.set(520, forKey: "pageWidth")
        let url = URL(fileURLWithPath: "/reading.md")
        let text = "# Reading\n\n" + String(repeating: "A paragraph that appears many times.\n\n", count: 24)

        let frame = NSRect(x: 0, y: 0, width: 800, height: 400)
        let window = NSWindow(contentRect: frame, styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer {
            window.contentView = nil
            window.close()
        }

        func openPreview() async throws {
            let reader = RenderViewModel(settings: settings)
            let coordinator = WebRendererView.Coordinator(renderVM: reader, sidebarVM: SidebarViewModel())
            let config = WKWebViewConfiguration()
            // Occluded test windows can suspend layout with estimated block heights.
            config.userContentController.addUserScript(WKUserScript(
                source: "document.getElementById('content').classList.add('quikan-force-render');",
                injectionTime: .atDocumentEnd,
                forMainFrameOnly: true
            ))
            for message in RendererMessage.allCases {
                config.userContentController.add(coordinator, name: message.rawValue)
            }
            webView = WKWebView(frame: frame, configuration: config)
            window.contentView = webView
            webView.navigationDelegate = coordinator
            coordinator.webView = webView
            reader.webView = webView
            // The renderer settles scroll positions on animation frames.
            // An offscreen WebKit page can suspend those frames indefinitely.
            window.orderFront(nil)
            reader.setReadingDocument(url)
            reader.renderMarkdown(text)
            XCTAssertTrue(WebRendererView.Coordinator.loadRenderer(into: webView))
            try await waitUntil("document.querySelectorAll('#content p').length === 24")
        }

        try await openPreview()
        try await waitUntil("getComputedStyle(document.documentElement).getPropertyValue('--content-max-width').trim() === '520px'")
        let top = "document.querySelectorAll('#content p')[4].getBoundingClientRect().top"
        let before = try await evaluate("window.scrollTo(0, \(top) + 7); return \(top)")
        let offset = try XCTUnwrap(before as? Double)
        XCTAssertEqual(offset, -7, accuracy: 1)
        let saved = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            settings.array(forKey: "readingPositions")?.count == 1
        }, object: nil)
        await fulfillment(of: [saved], timeout: 8)
        window.contentView = nil
        try await openPreview()
        try await waitUntil("Math.abs(\(top) - (\(offset))) <= 1")
    }

    func test_initialTheme_userScript_setsStylesheetBeforeLoad() async throws {
        let rendererURL = try XCTUnwrap(HTMLBuilder.rendererURL())
        let resourcesDir = try XCTUnwrap(HTMLBuilder.webResourcesDirectory())
        let nord = try XCTUnwrap(MarkdownTheme.withId("nord"))
        let config = WKWebViewConfiguration()
        config.userContentController.addUserScript(WKUserScript(
            source: RenderViewModel.initialThemeScriptSource(for: nord),
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        ))
        // #content is inside <body>: it is parsed after every <head> script has run and before
        // DOMContentLoaded. Recording the href at that moment shows the swap happened before load.
        config.userContentController.addUserScript(WKUserScript(
            source: """
            new MutationObserver(function (_, observer) {
                if (document.getElementById('content')) {
                    var link = document.getElementById('theme-css');
                    window.__hrefAtBodyParse = link ? link.getAttribute('href') : null;
                    observer.disconnect();
                }
            }).observe(document, { childList: true, subtree: true });
            """,
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        ))
        webView = WKWebView(frame: NSRect(x: 0, y: 0, width: 800, height: 400), configuration: config)
        webView.loadFileURL(rendererURL, allowingReadAccessTo: resourcesDir)
        try await waitUntil("typeof Quikan !== 'undefined' && document.readyState === 'complete'")

        let hrefAtBodyParse = try await evaluate("return window.__hrefAtBodyParse") as? String
        XCTAssertEqual(hrefAtBodyParse, "themes/nord.css")
        let href = try await evaluate("return document.getElementById('theme-css').getAttribute('href')") as? String
        XCTAssertEqual(href, "themes/nord.css")
        let dark = try await evaluate("return document.body.classList.contains('dark-theme')") as? Bool
        XCTAssertEqual(dark, true)

        _ = try await evaluate("Quikan.setTheme('github-light', false)")
        try await waitUntil("getComputedStyle(document.body).backgroundColor === 'rgb(255, 255, 255)'")
        let htmlBackground = try await evaluate("return getComputedStyle(document.documentElement).backgroundColor") as? String
        XCTAssertEqual(htmlBackground, "rgba(0, 0, 0, 0)")
    }


    private func renderCompleteHasDiagrams(after markdown: String) async throws -> Bool? {
        let recorder = MessageRecorder()
        webView.configuration.userContentController.add(recorder, name: "renderComplete")
        defer { webView.configuration.userContentController.removeScriptMessageHandler(forName: "renderComplete") }
        try await render(markdown)
        try await waitUntil("true")
        let body = try XCTUnwrap(recorder.messages.last as? [String: Any])
        return body["hasDiagrams"] as? Bool
    }

    /// The jsdom suite draws with a stand-in, so an upgrade of the vendored library shows here.
    func test_mermaid_vendoredBundle_drawsAValidDiagramAndShowsABrokenOnesSource() async throws {
        try await render("```mermaid\ngraph TD\n  A --> B\n```\n\n```mermaid\nnotadiagram\n```\n")
        let result = try await evaluate(
            """
            await Quikan.whenDrawn();
            return [...document.querySelectorAll('#content .mermaid')].map(el => [
                el.querySelectorAll('svg g.node').length,
                el.classList.contains('mermaid-error'),
                el.querySelector('.mermaid-error-source')?.textContent.trim() ?? ''
            ].join());
            """
        )

        XCTAssertEqual(result as? [String], ["2,false,", "0,true,notadiagram"])
    }

    func test_renderComplete_mermaidBlock_reportsDiagram() async throws {
        let hasDiagrams = try await renderCompleteHasDiagrams(after: "# Flow\n\n```mermaid\ngraph TD; A-->B\n```\n")
        XCTAssertEqual(hasDiagrams, true)
    }

    func test_renderComplete_wordMermaidOnly_reportsNoDiagram() async throws {
        let markdown = "Mermaid notes: `mermaid` inline.\n\n```js\nconst mermaid = 1;\n```\n"
        let hasDiagrams = try await renderCompleteHasDiagrams(after: markdown)
        XCTAssertEqual(hasDiagrams, false)
    }

    func test_renderComplete_keptPreviousRender_reportsWhatIsShown() async throws {
        try await render("```mermaid\ngraph TD; A-->B\n```\n")
        // Markdown that renders to nothing keeps the previous content on screen.
        let hasDiagrams = try await renderCompleteHasDiagrams(after: "[x]: https://example.com\n")
        XCTAssertEqual(hasDiagrams, true)
    }


    /// n sections, each with a heading, some text and a Mermaid diagram. `extra[i]` is a block
    /// put at the start of section i, `prefix` goes before the first section.
    private func documentWithDiagrams(_ n: Int, prefix: String = "", extra: [Int: String] = [:]) -> String {
        // In steps, because Xcode 16 takes too long to type-check it as one expression.
        let sections = (0 ..< n).map { (i: Int) -> String in
            let block: String = extra[i].map { $0 + "\n\n" } ?? ""
            let text = String(repeating: "Some text about part \(i). ", count: 30)
            let diagram: String = "```mermaid\ngraph TD\n  A\(i)[Start] --> B\(i)[Middle]\n  B\(i) --> C\(i)[More]\n"
                + "  C\(i) --> D\(i)[End]\n  D\(i) --> E\(i)[Done]\n```\n\n"
            return "## Part \(i)\n\n\(block)\(text)\n\n\(diagram)"
        }
        return prefix + sections.joined()
    }

    /// A web view in a window on screen, with hidden-page timer throttling off. A hidden page runs
    /// no animation frames, which the renderer needs to follow a scroll to its destination, so a
    /// covered window must not count as hidden either. The caller sets the window's contentView
    /// to nil.
    private func loadRendererWithDiagramTimers() async throws -> NSWindow {
        let config = WKWebViewConfiguration()
        guard config.preferences.responds(to: NSSelectorFromString("_setHiddenPageDOMTimerThrottlingEnabled:")) else {
            let reason = "WKPreferences no longer lets the test turn off hidden-page timer throttling"
            // On CI a skip would pass unnoticed.
            if ProcessInfo.processInfo.environment["CI"] != nil {
                XCTFail(reason)
            }
            throw XCTSkip(reason)
        }
        config.preferences.setValue(false, forKey: "hiddenPageDOMTimerThrottlingEnabled")
        webView = WKWebView(frame: NSRect(x: 0, y: 0, width: 800, height: 400), configuration: config)
        // A window behind others, or on a display that sleeps, would count as hidden.
        guard webView.responds(to: NSSelectorFromString("_setWindowOcclusionDetectionEnabled:")) else {
            let reason = "WKWebView no longer lets the test turn off window occlusion detection"
            if ProcessInfo.processInfo.environment["CI"] != nil {
                XCTFail(reason)
            }
            throw XCTSkip(reason)
        }
        webView.setValue(false, forKey: "windowOcclusionDetectionEnabled")
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 800, height: 400),
                              styleMask: [.titled], backing: .buffered, defer: false)
        window.contentView = webView
        window.orderFrontRegardless()
        addTeardownBlock { @MainActor in window.orderOut(nil) }
        let rendererURL = try XCTUnwrap(HTMLBuilder.rendererURL())
        let resourcesDir = try XCTUnwrap(HTMLBuilder.webResourcesDirectory())
        webView.loadFileURL(rendererURL, allowingReadAccessTo: resourcesDir)
        try await waitUntil("typeof Quikan !== 'undefined' && document.readyState === 'complete'"
            + " && document.visibilityState === 'visible'")
        return window
    }

    /// Waits until the n diagrams are drawn and the reading position is no longer held.
    private func waitForDiagrams(_ n: Int) async throws {
        try await waitUntil(
            "document.querySelectorAll('.mermaid svg').length === \(n)"
                + " && document.getElementById('content').style.minHeight === ''"
        )
        // Let layout settle after the last diagram.
        try await Task.sleep(nanoseconds: 100_000_000)
    }

    /// Scrolls without animation (quikan-base.css sets scroll-behavior: smooth).
    private func scrollTo(_ id: String) async throws {
        try await evaluate("document.getElementById('\(id)').scrollIntoView({ block: 'start', behavior: 'instant' })")
        try await Task.sleep(nanoseconds: 100_000_000)
    }

    private func top(_ id: String) async throws -> Double {
        let value = try await evaluate(
            "return Math.round(document.getElementById('\(id)').getBoundingClientRect().top)"
        )
        return try XCTUnwrap((value as? NSNumber)?.doubleValue)
    }

    private func scrollY() async throws -> Double {
        let value = try await evaluate("return window.scrollY")
        return try XCTUnwrap((value as? NSNumber)?.doubleValue)
    }

    /// The reading position of the new document is restored only from the top.
    func test_newDocument_startsAtItsTop() async throws {
        let text = (0..<200).map { "Paragraph \($0)" }.joined(separator: "\n\n")
        try await render(text)
        _ = try await evaluate("window.scrollTo({ top: 2000, behavior: 'instant' })")
        let before = try await scrollY()
        XCTAssertGreaterThan(before, 1000)

        _ = try await evaluate(try XCTUnwrap(RendererCommand.newDocument.scriptCall).body)
        try await render(text + "\n\nThe end")

        let after = try await scrollY()
        XCTAssertEqual(after, 0)
    }

    /// Starts a theme redraw (setTheme, then setContent as Swift does) and runs `navigation` in
    /// the same JS turn, so it happens while the redraw is still drawing the diagrams. Returns
    /// whether the reading position was still held after the navigation ran.
    private func redraw(_ markdown: String, then navigation: String = "") async throws -> Bool {
        let result = try await webView.callAsyncJavaScript(
            """
            Quikan.setTheme('github-dark', true);
            Quikan.setContent(md);
            \(navigation);
            return document.getElementById('content').style.minHeight !== '';
            """,
            arguments: ["md": markdown], in: nil, contentWorld: .page
        )
        return try XCTUnwrap(result as? Bool)
    }

    /// The highlighted search hit: its vertical centre, the viewport height, and whether it lies
    /// in section `part`.
    private func currentHit(inPart part: Int) async throws -> (centre: Double, viewport: Double, inPart: Bool) {
        let value = try await evaluate(
            """
            const mark = document.querySelector('.quikan-search-current');
            if (!mark) { return null; }
            const r = mark.getBoundingClientRect();
            const start = document.getElementById('part-\(part)').getBoundingClientRect().top;
            const end = document.getElementById('part-\(part + 1)').getBoundingClientRect().top;
            return [(r.top + r.bottom) / 2, window.innerHeight, r.top >= start && r.top < end];
            """
        )
        let hit = try XCTUnwrap(value as? [Any], "no highlighted search hit")
        return (try XCTUnwrap((hit[0] as? NSNumber)?.doubleValue),
                try XCTUnwrap((hit[1] as? NSNumber)?.doubleValue),
                try XCTUnwrap(hit[2] as? Bool))
    }

    /// A light/dark switch redraws the page (setTheme, then setContent). With diagrams the page is
    /// briefly much shorter until they are drawn, and the reading position must survive that.
    func test_themeSwitchRedraw_manyDiagrams_keepsReadingPosition() async throws {
        let window = try await loadRendererWithDiagramTimers()
        defer { window.contentView = nil }
        let markdown = documentWithDiagrams(12)
        try await render(markdown)
        try await waitForDiagrams(12)
        try await scrollTo("part-9")
        let before = try await top("part-9")

        try await evaluate("Quikan.setTheme('github-dark', true)")
        try await render(markdown)
        try await waitForDiagrams(12)

        let after = try await top("part-9")
        XCTAssertEqual(after, before, accuracy: 2, "heading moved from \(before) to \(after)")
    }

    func test_themeSwitchRedraw_scrollToAnchorDuringRedraw_endsAtHeading() async throws {
        let window = try await loadRendererWithDiagramTimers()
        defer { window.contentView = nil }
        let markdown = documentWithDiagrams(12)
        try await render(markdown)
        try await waitForDiagrams(12)
        let startY = try await scrollY()

        let held = try await redraw(markdown, then: "Quikan.scrollToAnchor('part-9')")
        try await waitForDiagrams(12)

        XCTAssertTrue(held, "the navigation must happen while the redraw is drawing the diagrams")
        let headingTop = try await top("part-9")
        XCTAssertEqual(headingTop, 0, accuracy: 2, "heading top is \(headingTop)")
        let endY = try await scrollY()
        XCTAssertGreaterThan(endY - startY, 1000)
    }

    func test_themeSwitchRedraw_searchDuringRedraw_endsAtCentredHit() async throws {
        let window = try await loadRendererWithDiagramTimers()
        defer { window.contentView = nil }
        let markdown = documentWithDiagrams(12, extra: [9: "A zebrafish swims here."])
        try await render(markdown)
        try await waitForDiagrams(12)
        let startY = try await scrollY()

        let held = try await redraw(markdown, then: "Quikan.search('zebrafish', true)")
        try await waitForDiagrams(12)

        XCTAssertTrue(held, "the navigation must happen while the redraw is drawing the diagrams")
        let hit = try await currentHit(inPart: 9)
        XCTAssertTrue(hit.inPart)
        XCTAssertEqual(hit.centre, hit.viewport / 2, accuracy: 5, "hit centre is \(hit.centre)")
        let endY = try await scrollY()
        XCTAssertGreaterThan(endY - startY, 1000)
    }

    func test_themeSwitchRedraw_searchNextDuringRedraw_endsAtNextHit() async throws {
        let window = try await loadRendererWithDiagramTimers()
        defer { window.contentView = nil }
        let markdown = documentWithDiagrams(12, extra: [1: "A zebrafish swims here.", 9: "A zebrafish swims here."])
        try await render(markdown)
        try await waitForDiagrams(12)
        try await evaluate("Quikan.search('zebrafish', false)")
        let startY = try await scrollY()

        let held = try await redraw(markdown, then: "Quikan.searchNext()")
        try await waitForDiagrams(12)

        XCTAssertTrue(held, "the navigation must happen while the redraw is drawing the diagrams")
        let hit = try await currentHit(inPart: 9)
        XCTAssertTrue(hit.inPart, "the second hit (in part 9) must be the highlighted one")
        XCTAssertEqual(hit.centre, hit.viewport / 2, accuracy: 5, "hit centre is \(hit.centre)")
        let endY = try await scrollY()
        XCTAssertGreaterThan(endY - startY, 1000)
    }

    func test_themeSwitchRedraw_fragmentLinkDuringRedraw_endsAtTarget() async throws {
        let window = try await loadRendererWithDiagramTimers()
        defer { window.contentView = nil }
        let markdown = documentWithDiagrams(12, prefix: "[Go to part 9](#part-9)\n\n")
        try await render(markdown)
        try await waitForDiagrams(12)
        let startY = try await scrollY()

        let held = try await redraw(markdown, then: "document.querySelector('a[href=\"#part-9\"]').click()")
        try await waitForDiagrams(12)

        XCTAssertTrue(held, "the navigation must happen while the redraw is drawing the diagrams")
        let headingTop = try await top("part-9")
        XCTAssertEqual(headingTop, 0, accuracy: 2, "heading top is \(headingTop)")
        let endY = try await scrollY()
        XCTAssertGreaterThan(endY - startY, 1000)
    }

    /// WebKit follows a percent-encoded fragment to the decoded id; the redraw must agree.
    func test_themeSwitchRedraw_percentEncodedFragmentDuringRedraw_endsAtTarget() async throws {
        let window = try await loadRendererWithDiagramTimers()
        defer { window.contentView = nil }
        let markdown = documentWithDiagrams(12, prefix: "[Go](#caf%C3%A9)\n\n",
                                            extra: [9: "<div id=\"café\">Marker</div>"])
        try await render(markdown)
        try await waitForDiagrams(12)
        let startY = try await scrollY()

        let held = try await redraw(markdown, then: "document.querySelector('a[href=\"#caf%C3%A9\"]').click()")
        try await waitForDiagrams(12)

        XCTAssertTrue(held, "the navigation must happen while the redraw is drawing the diagrams")
        let targetTop = try await top("café")
        XCTAssertEqual(targetTop, 0, accuracy: 2, "target top is \(targetTop)")
        let endY = try await scrollY()
        XCTAssertGreaterThan(endY - startY, 1000)
    }

    /// A link to an id that does not exist does not scroll, so the reading position is kept.
    func test_themeSwitchRedraw_fragmentToUnknownIdDuringRedraw_keepsReadingPosition() async throws {
        let window = try await loadRendererWithDiagramTimers()
        defer { window.contentView = nil }
        let markdown = documentWithDiagrams(12, prefix: "[Nowhere](#nowhere)\n\n")
        try await render(markdown)
        try await waitForDiagrams(12)
        try await scrollTo("part-9")
        let before = try await top("part-9")

        let held = try await redraw(markdown, then: "document.querySelector('a[href=\"#nowhere\"]').click()")
        try await waitForDiagrams(12)

        XCTAssertTrue(held, "the navigation must happen while the redraw is drawing the diagrams")
        let after = try await top("part-9")
        XCTAssertEqual(after, before, accuracy: 2, "heading moved from \(before) to \(after)")
    }

    /// A search closed before the redraw ends leaves nothing to go to: the reading position is kept.
    func test_themeSwitchRedraw_searchThenClearDuringRedraw_keepsReadingPosition() async throws {
        let window = try await loadRendererWithDiagramTimers()
        defer { window.contentView = nil }
        let markdown = documentWithDiagrams(12, extra: [9: "A zebrafish swims here."])
        try await render(markdown)
        try await waitForDiagrams(12)
        try await scrollTo("part-2")
        let before = try await top("part-2")

        let held = try await redraw(markdown, then: "Quikan.search('zebrafish', true); Quikan.clearSearch()")
        try await waitForDiagrams(12)

        XCTAssertTrue(held, "the navigation must happen while the redraw is drawing the diagrams")
        let after = try await top("part-2")
        XCTAssertEqual(after, before, accuracy: 2, "heading moved from \(before) to \(after)")
    }

    func test_themeSwitchRedraw_secondRedrawAfterScrolling_keepsNewPosition() async throws {
        let window = try await loadRendererWithDiagramTimers()
        defer { window.contentView = nil }
        let markdown = documentWithDiagrams(12)
        try await render(markdown)
        try await waitForDiagrams(12)
        try await scrollTo("part-9")
        _ = try await redraw(markdown)
        try await waitForDiagrams(12)
        try await scrollTo("part-4")
        let before = try await top("part-4")

        _ = try await redraw(markdown)
        try await waitForDiagrams(12)

        let after = try await top("part-4")
        XCTAssertEqual(after, before, accuracy: 2, "heading moved from \(before) to \(after)")
    }

    /// Two redraws in a row, the second before the first one's diagrams are drawn, keep the
    /// position from before the first.
    func test_themeSwitchRedraw_twoRedrawsInARow_keepReadingPosition() async throws {
        let window = try await loadRendererWithDiagramTimers()
        defer { window.contentView = nil }
        let markdown = documentWithDiagrams(12)
        try await render(markdown)
        try await waitForDiagrams(12)
        try await scrollTo("part-9")
        let before = try await top("part-9")

        let held = try await redraw(markdown, then: "Quikan.setContent(md)")
        try await waitForDiagrams(12)

        XCTAssertTrue(held)
        let after = try await top("part-9")
        XCTAssertEqual(after, before, accuracy: 2, "heading moved from \(before) to \(after)")
    }

    func test_themeSwitchRedraw_invalidDiagram_releasesHeight() async throws {
        let window = try await loadRendererWithDiagramTimers()
        defer { window.contentView = nil }
        let markdown = documentWithDiagrams(6, extra: [2: "```mermaid\nthis is not a diagram\n```"])
        try await render(markdown)
        // The initial draw has no pinned height, so wait for Mermaid itself.
        try await evaluate("await Quikan.whenDrawn()")
        try await scrollTo("part-4")
        let before = try await top("part-4")

        let held = try await redraw(markdown)
        try await waitUntil("document.getElementById('content').style.minHeight === ''")

        XCTAssertTrue(held)
        let after = try await top("part-4")
        XCTAssertEqual(after, before, accuracy: 2, "heading moved from \(before) to \(after)")
    }

    /// The usual case: a heading clicked part-way through the redrawn diagrams.
    func test_themeSwitchRedraw_scrollToAnchorMidDiagrams_endsAtHeading() async throws {
        let window = try await loadRendererWithDiagramTimers()
        defer { window.contentView = nil }
        let markdown = documentWithDiagrams(12)
        try await render(markdown)
        try await waitForDiagrams(12)

        let state = try await webView.callAsyncJavaScript(
            """
            Quikan.setTheme('github-dark', true);
            Quikan.setContent(md);
            // Not a timer: it can find the old diagrams still there, or wait until all are drawn.
            const content = document.getElementById('content');
            return await new Promise(function (resolve) {
                let cleared = false;
                new MutationObserver(function (_, observer) {
                    const drawn = document.querySelectorAll('.mermaid svg').length;
                    cleared = cleared || drawn < 12;
                    if (!cleared || drawn < 3) { return; }
                    observer.disconnect();
                    const held = content.style.minHeight !== '';
                    Quikan.scrollToAnchor('part-9');
                    resolve([held, drawn]);
                }).observe(content, { childList: true, subtree: true });
            });
            """,
            arguments: ["md": markdown], in: nil, contentWorld: .page
        ) as? [Any]
        try await waitForDiagrams(12)

        XCTAssertEqual(state?[0] as? Bool, true, "the navigation must happen while the redraw is drawing the diagrams")
        let drawn = try XCTUnwrap((state?[1] as? NSNumber)?.intValue)
        XCTAssertLessThan(drawn, 12, "precondition: some diagrams were still to be drawn")
        let headingTop = try await top("part-9")
        XCTAssertEqual(headingTop, 0, accuracy: 2, "heading top is \(headingTop)")
    }

    func test_themeSwitchRedraw_searchWithoutScrollAfterSearch_staysAtFirstHit() async throws {
        let window = try await loadRendererWithDiagramTimers()
        defer { window.contentView = nil }
        let markdown = documentWithDiagrams(12, extra: [9: "A zebrafish swims here."])
        try await render(markdown)
        try await waitForDiagrams(12)

        let held = try await redraw(markdown, then: "Quikan.search('zebrafish', true); Quikan.search('part 3', false)")
        try await waitForDiagrams(12)

        XCTAssertTrue(held, "the navigation must happen while the redraw is drawing the diagrams")
        let value = try await evaluate(
            """
            const p = Array.from(document.querySelectorAll('#content p')).find(function (el) {
                return el.textContent.includes('zebrafish');
            });
            const r = p.getBoundingClientRect();
            return [(r.top + r.bottom) / 2, window.innerHeight];
            """
        ) as? [Any]
        let centre = try XCTUnwrap((value?[0] as? NSNumber)?.doubleValue)
        let viewport = try XCTUnwrap((value?[1] as? NSNumber)?.doubleValue)
        XCTAssertEqual(centre, viewport / 2, accuracy: 5, "paragraph centre is \(centre)")
    }

    /// Switching back before the first theme's stylesheet has loaded: the earlier redraw must not
    /// finish after the later one and redraw the page with nothing holding the position.
    func test_themeSwitchRedraw_switchBackBeforeStylesheetLoads_keepsReadingPosition() async throws {
        let window = try await loadRendererWithDiagramTimers()
        defer { window.contentView = nil }
        let markdown = documentWithDiagrams(12)
        try await render(markdown)
        try await waitForDiagrams(12)
        try await scrollTo("part-9")
        let before = try await top("part-9")

        _ = try await webView.callAsyncJavaScript(
            """
            Quikan.setTheme('github-dark', true);
            Quikan.setContent(md);
            Quikan.setTheme('github-light', false);
            Quikan.setContent(md);
            """,
            arguments: ["md": markdown], in: nil, contentWorld: .page
        )
        try await waitForDiagrams(12)
        // Past the 2 s that setTheme waits at most for a stylesheet.
        try await Task.sleep(nanoseconds: 2_500_000_000)
        try await waitForDiagrams(12)

        let after = try await top("part-9")
        XCTAssertEqual(after, before, accuracy: 2, "heading moved from \(before) to \(after)")
    }

    /// A render whose text produces nothing keeps the previous page; if that page's diagrams are
    /// still being drawn, the position is held until they are.
    func test_themeSwitchRedraw_emptyRenderWhileDiagramsDraw_keepsReadingPosition() async throws {
        let window = try await loadRendererWithDiagramTimers()
        defer { window.contentView = nil }
        let markdown = documentWithDiagrams(12)
        try await render(markdown)
        try await waitForDiagrams(12)
        try await scrollTo("part-9")
        let before = try await top("part-9")

        // An HTML comment alone renders to nothing, so the previous page stays.
        let held = try await redraw(markdown, then: "Quikan.setContent('<!-- nothing to show -->')")
        try await waitForDiagrams(12)

        XCTAssertTrue(held)
        let after = try await top("part-9")
        XCTAssertEqual(after, before, accuracy: 2, "heading moved from \(before) to \(after)")
    }

    func test_setContent_afterThemeChange_doesNotWaitForTimeout() async throws {
        let value = try await evaluate(
            """
            const start = performance.now();
            Quikan.setTheme('github-dark', true);
            await Quikan.setContent('# Title');
            return performance.now() - start;
            """
        )

        let elapsed = try XCTUnwrap((value as? NSNumber)?.doubleValue)
        XCTAssertLessThan(elapsed, 1000, "the render waited \(elapsed) ms")
    }

    /// A page without drawn diagrams keeps its height when replaced, so an edit does not hold
    /// the position (holding costs two forced layouts per keystroke).
    func test_setContent_pageWithoutDiagrams_doesNotHoldPosition() async throws {
        try await render("# Title\n\nSome text.")

        let held = try await webView.callAsyncJavaScript(
            """
            const rendering = Quikan.setContent(md);
            const held = document.getElementById('content').style.minHeight !== '';
            await rendering;
            return held;
            """,
            arguments: ["md": "# Title\n\nSome more text."], in: nil, contentWorld: .page
        ) as? Bool

        XCTAssertEqual(held, false)
    }

    func test_setContent_throwsDuringResourceRewrite_releasesHeight() async throws {
        // A lone surrogate makes encodeURIComponent throw before the image enters the page.
        try await render("# Title\n\n```mermaid\ngraph TD\n  A --> B\n```")
        try await waitUntil("document.querySelector('.mermaid svg') !== null")
        try await evaluate("Quikan.setBaseURL('file:///tmp/')")
        let recorder = MessageRecorder()
        webView.configuration.userContentController.add(recorder, name: "renderFailed")
        defer { webView.configuration.userContentController.removeScriptMessageHandler(forName: "renderFailed") }

        let held = try await evaluate(
            """
            const rendering = Quikan.setContent('<img src="a' + String.fromCharCode(0xD800) + '.png">');
            const held = document.getElementById('content').style.minHeight !== '';
            await rendering;
            return held;
            """
        ) as? Bool

        XCTAssertEqual(held, true, "precondition: the render must hold the position")
        XCTAssertEqual(recorder.messages.count, 1, "precondition: the rewrite must have thrown")
        let hasImage = try await evaluate("return !!document.querySelector('#content img')") as? Bool
        XCTAssertEqual(hasImage, false)
        let minHeight = try await evaluate("return document.getElementById('content').style.minHeight") as? String
        XCTAssertEqual(minHeight, "")
    }


    private func renderMilliseconds(_ markdown: String) async throws -> Double {
        let result = try await webView.callAsyncJavaScript(
            "const t = performance.now(); await Quikan.setContent(md); return performance.now() - t;",
            arguments: ["md": markdown],
            in: nil,
            contentWorld: .page
        )
        return try XCTUnwrap(result as? Double)
    }

    /// Rendering source(n) may take about sixteen times as long as source(n / 16), with a margin of
    /// two, not the 256 times of a quadratic scan. A fixed limit in milliseconds would fail on a
    /// slower machine instead. The best of three rounds drops most of the noise. The sizes are far
    /// apart because WebKit gives up on a long regex match, which flattens a quadratic curve.
    private func assertRendersInLinearTime(_ n: Int, _ source: (Int) -> String,
                                           file: StaticString = #filePath, line: UInt = #line) async throws {
        var small = Double.infinity
        var large = Double.infinity
        for _ in 0 ..< 3 {
            for size in [n / 16, n] {
                _ = try await renderMilliseconds("Something else, so that nothing is reused.\n")
                let elapsed = try await renderMilliseconds(source(size))
                if size == n { large = min(large, elapsed) } else { small = min(small, elapsed) }
            }
        }
        XCTAssertLessThanOrEqual(large, 32 * small + 200,
                                 "\(Int(small))ms, and \(Int(large))ms for sixteen times as much", file: file, line: line)
    }

    /// A document of n heading/paragraph/list groups (about 800KB at n=5000); no footnotes, no emoji.
    private func largeDocument(sections n: Int) -> String {
        (0 ..< n).map { i in
            "## Section \(i)\n\nThis is paragraph \(i) with *emphasis*, `code`, a [link](http://x.com/\(i)) "
                + "and time 12:\(i % 60):00 and note: something.\n\n- item one\n- item two: value\n\n"
        }.joined()
    }

    /// The extension scan stays linear: a quadratic version took about 2.6s on 800KB, against about 130ms.
    func test_render_largeDocument_finishesWithinLinearTime() async throws {
        try await assertRendersInLinearTime(5000) { largeDocument(sections: $0) }
    }

    /// When the footnote definitions sit at the end of the document, their start() used to scan the whole remainder per paragraph.
    func test_render_largeDocumentWithFootnotes_finishesWithinLinearTime() async throws {
        try await assertRendersInLinearTime(5000) { largeDocument(sections: $0) + "Ref[^a] :smile:\n\n[^a]: note\n" }
    }

    /// In one long paragraph dense with `_` and `*`, the emoji start() used to scan the whole remainder on every plain-text cut.
    func test_render_longParagraphWithManyDelimiters_finishesWithinLinearTime() async throws {
        try await assertRendersInLinearTime(5000) { n in
            (0 ..< n).map { i in "k_\(i): v*\(i) 12:01:00 :x\(i): " }.joined()
        }
    }

    /// In a long region alternating headings and body without blank lines,
    /// the footnote-definition start() searched "up to the next blank line"
    /// per paragraph, going quadratic (about 8s at 1.5MB).
    func test_render_headingsAndTextWithoutBlankLines_finishesWithinLinearTime() async throws {
        // About 750KB at n = 9000
        try await assertRendersInLinearTime(9000) { n in
            (0 ..< n).map { i in
                "## Heading \(i)\nThis is body text \(i) for the section, written without blank lines.\n"
            }.joined() + "\nRef[^a]\n\n[^a]: note\n"
        }
    }


    func test_footnote_definitionRightAfterParagraphEndingLines_isRead() async throws {
        let samples: [(String, String)] = [
            ("heading", "Body text\n## Heading\n[^1]: def after heading\n\nRef[^1]\n"),
            ("quote", "Body text\n> quoted\n[^1]: def after quote\n\nRef[^1]\n"),
            ("fence", "Body text\n```\ncode\n```\n[^1]: def after fence\n\nRef[^1]\n"),
            ("list", "Body text\n- item\n\n[^1]: def after list\n\nRef[^1]\n"),
            ("text then heading", "Body text\n[^1]: def before heading\n## Heading\n\nRef[^1]\n"),
        ]
        for (name, markdown) in samples {
            let html = try await render(markdown)

            XCTAssertTrue(html.contains(#"<li id="fn:1">"#), "\(name): \(html)")
            XCTAssertFalse(html.contains("[^1]"), "\(name): \(html)")
        }
    }

    func test_footnote_rendersSuperscriptReferenceAndListWithBackLink() async throws {
        let html = try await render("Text.[^1]\n\n[^1]: The note.\n")

        // Sanitization can reorder attributes, so check via the DOM
        let ref = try await evaluate(
            ##"return document.querySelector('sup.footnote-ref > a[href="#fn:1"][id="fnref:1"][data-footnote-ref]')?.textContent ?? null;"##
        ) as? String
        XCTAssertEqual(ref, "1", html)
        XCTAssertTrue(html.contains(#"<li id="fn:1">"#))
        XCTAssertTrue(html.contains("The note."))
        XCTAssertTrue(html.contains(##"href="#fnref:1""##))
        XCTAssertFalse(html.contains("[^1]"))
    }

    func test_footnote_numbersByFirstReferenceAndSharesNumberForRepeats() async throws {
        let html = try await render("A[^b] B[^a] C[^b]\n\n[^a]: alpha\n[^b]: beta\n")

        let footnotes = try await evaluate("""
        return Array.from(document.querySelectorAll('.footnotes li'))
            .map(li => li.id + '=' + li.querySelector('p').firstChild.textContent.trim());
        """) as? [String]
        XCTAssertEqual(footnotes, ["fn:1=beta", "fn:2=alpha"])
        XCTAssertTrue(html.contains(#"id="fnref:1:2""#))
    }

    /// Back links are numbered "1-2" from the second on, so speech can tell which reference to return to (as GitHub does).
    func test_footnote_backLinks_haveDistinctAccessibleLabels() async throws {
        try await render("A[^b] B[^a] C[^b]\n\n[^a]: alpha\n[^b]: beta\n")

        let labels = try await evaluate("""
        return Array.from(document.querySelectorAll('.footnote-backref')).map(a => a.getAttribute('aria-label'));
        """) as? [String]
        XCTAssertEqual(labels, ["Back to reference 1", "Back to reference 1-2", "Back to reference 2"])
    }

    func test_footnote_screenReaderHeading_isHiddenFromTOCAndSearch() async throws {
        let recorder = MessageRecorder()
        webView.configuration.userContentController.add(recorder, name: "headingsExtracted")

        try await render("# Notes\n\nSee the footnotes.[^1]\n\n[^1]: note\n")
        try await waitUntil("true")

        let heading = try await evaluate("""
        const h = document.querySelector('.footnotes h2.sr-only');
        return h ? h.textContent + ':' + h.getBoundingClientRect().width : null;
        """) as? String
        XCTAssertEqual(heading, "Footnotes:1")
        let headings = try XCTUnwrap(recorder.messages.last as? [[String: Any]])
        XCTAssertEqual(headings.compactMap { $0["title"] as? String }, ["Notes"])
        let status = try await search("Quikan.search('footnotes')")
        XCTAssertEqual(status, [1, 1])
    }

    func test_footnote_undefinedReference_staysAsText() async throws {
        let html = try await render("Missing[^nope] here.\n")

        XCTAssertTrue(html.contains("Missing[^nope] here."))
        XCTAssertFalse(html.contains("footnotes"))
    }

    /// Even when the paragraph cuts at the definition line, a mid-line "[^1]:" must not split the paragraph.
    func test_footnote_referenceFollowedByColon_staysInParagraph() async throws {
        try await render("Text[^1]: more text\n\n[^1]: def\n")

        let paragraphs = try await evaluate("return document.querySelectorAll('#content > p').length;") as? Int
        XCTAssertEqual(paragraphs, 1)
    }

    /// Heading anchors come from slugify and never contain ":", so they cannot collide with footnote ids.
    func test_footnote_idsDoNotCollideWithHeadingAnchors() async throws {
        try await render("# fn 1\n\nText[^1]\n\n[^1]: note\n")

        let ids =
            try await evaluate("return Array.from(document.querySelectorAll('[id]')).map(e => e.id);") as? [String]
        let all = try XCTUnwrap(ids)
        XCTAssertEqual(all.filter { $0 == "fn-1" }.count, 1)
        XCTAssertEqual(all.filter { $0 == "fn:1" }.count, 1)
        XCTAssertEqual(Set(all).count, all.count)
    }

    /// A heading renders several times, for the HTML and for the TOC string,
    /// but a reference counts once, and the TOC item name leaves footnotes
    /// out. The anchor matches v1.7.6 (built from the original "[^1]").
    func test_footnote_inHeading_countsOnceAndStaysOutOfTOCTitle() async throws {
        let recorder = MessageRecorder()
        webView.configuration.userContentController.add(recorder, name: "headingsExtracted")

        let html = try await render("## Results[^1]\n\nBody[^1]\n\n[^1]: note\n")
        try await waitUntil("true")

        XCTAssertTrue(html.contains(#"<h2 id="results1""#), html)
        XCTAssertTrue(html.contains(#"id="fnref:1:2""#))
        XCTAssertFalse(html.contains("fnref:1:3"))
        let headings = try XCTUnwrap(recorder.messages.last as? [[String: Any]])
        XCTAssertEqual(headings.first?["title"] as? String, "Results")
        XCTAssertEqual(headings.first?["anchor"] as? String, "results1")
    }

    /// A heading with a shortcode shows the emoji only in the TOC display
    /// name; the anchor comes from the shortcode name, as in v1.7.6.
    func test_emojiHeading_keepsShortcodeAnchor() async throws {
        let recorder = MessageRecorder()
        webView.configuration.userContentController.add(recorder, name: "headingsExtracted")
        let markdown = "## :sparkles: Features\n\n### Ship it :rocket: :+1:\n"

        let html = try await render(markdown)
        try await waitUntil("true")

        XCTAssertTrue(html.contains(#"<h2 id="sparkles-features""#), html)
        XCTAssertTrue(html.contains("✨ Features</h2>"), html)
        XCTAssertTrue(html.contains(#"<h3 id="ship-it-rocket-1">Ship it 🚀 👍</h3>"#), html)
        let headings = try XCTUnwrap(recorder.messages.last as? [[String: Any]])
        XCTAssertEqual(headings.compactMap { $0["title"] as? String }, ["✨ Features", "Ship it 🚀 👍"])
        let anchors = headings.compactMap { $0["anchor"] as? String }
        XCTAssertEqual(anchors, ["sparkles-features", "ship-it-rocket-1"])
    }

    func test_footnote_rerender_restartsNumbering() async throws {
        try await render("A[^x]\n\n[^x]: once\n")
        let html = try await render("B[^y]\n\n[^y]: twice\n")

        XCTAssertEqual(html.components(separatedBy: "class=\"footnotes\"").count, 2)
        XCTAssertTrue(html.contains(#"<li id="fn:1">"#))
        XCTAssertFalse(html.contains("once"))
    }

    /// Footnote links navigate within the page and never reach the #22 link
    /// handling (linkClicked to Swift, the open-as-file notification);
    /// navigation decisions belong to the production Coordinator.
    func test_footnoteLink_scrollsInPageWithoutOpeningAFile() async throws {
        let coordinator = WebRendererView.Coordinator(renderVM: RenderViewModel(), sidebarVM: SidebarViewModel())
        webView.navigationDelegate = coordinator
        let recorder = MessageRecorder()
        webView.configuration.userContentController.add(recorder, name: "linkClicked")
        let opened = NotificationRecorder(name: .openLocalDocument)
        let filler = String(repeating: "Filler paragraph.\n\n", count: 80)
        try await render("Top[^1]\n\n\(filler)[^1]: Bottom note\n")

        _ = try await evaluate("document.querySelector('a[href=\"#fn:1\"]').click();")
        try await waitUntil("location.hash === '#fn:1' && window.scrollY > 0")

        XCTAssertTrue(recorder.messages.isEmpty)
        XCTAssertEqual(opened.count, 0)
        XCTAssertEqual(webView.url?.lastPathComponent, "renderer.html")
        withExtendedLifetime(coordinator) {}
    }


    func test_emoji_shortcodes_becomeEmoji() async throws {
        let html = try await render("Ship :rocket: :+1: :100: ok :white_check_mark: 今日は:smile:です :smile::heart:")

        XCTAssertEqual(html, "<p>Ship 🚀 👍 💯 ok ✅ 今日は😄です 😄❤️</p>\n")
    }

    func test_emoji_inHeadingTableAndFootnote_becomeEmoji() async throws {
        let html = try await render("# Title :tada:\n\n| a |\n|---|\n| :smile: |\n\nNote[^1]\n\n[^1]: in :heart:\n")

        XCTAssertTrue(html.contains("Title 🎉</h1>"), html)
        XCTAssertTrue(html.contains("<td>😄</td>"), html)
        XCTAssertTrue(html.contains("in ❤️"), html)
    }

    func test_emoji_leavesCodeMathURLsTimesAndUnknownNamesAlone() async throws {
        let samples: [(String, String)] = [
            ("code span", "`:rocket:` here"),
            ("code block", "```\n:rocket:\n```"),
            ("inline math", "math $:rocket:$ here"),
            ("block math", "$$\n:rocket:\n$$"),
            ("mermaid block", "```mermaid\ngraph TD\n  A:::rocket --> B:::tada:\n```"),
            ("mermaid-like text", "A:::rocket and B:::tada: here"),
            ("bare URL", "see https://example.com/:rocket:/x end"),
            ("autolink", "<https://example.com/:rocket:>"),
            ("time", "at 12:30:45 and 10:100:20"),
            ("letters around", "foo:rocket: and :rocket:bar"),
            ("escaped", "\\:rocket: here"),
            ("raw HTML attribute", "<span title=\":rocket:\">x</span>"),
        ]
        for (name, markdown) in samples {
            let html = try await render(markdown)

            XCTAssertFalse(html.contains("🚀") || html.contains("🎉") || html.contains("💯"), "\(name): \(html)")
            XCTAssertTrue(
                [":rocket:", ":tada:", ":100:"].contains { html.contains($0) }, "\(name) lost its shortcode: \(html)")
        }
    }

    func test_emoji_bareURLWithShortcode_staysOneLink() async throws {
        let html = try await render("see https://example.com/:rocket:/x end")

        XCTAssertTrue(
            html.contains(#"<a href="https://example.com/:rocket:/x">https://example.com/:rocket:/x</a>"#),
            html
        )
    }

    func test_emoji_unknownAndPrototypeNames_stayAsText() async throws {
        let html = try await render(":foo: :constructor: :hasOwnProperty: :toString:")

        XCTAssertEqual(html, "<p>:foo: :constructor: :hasOwnProperty: :toString:</p>\n")
    }

    /// The $ delimiter rules (#20, #23) are intact.
    func test_emoji_mathDollarRulesStillHold() async throws {
        let html = try await render("`cp $f $f.bak` and \\$5 and $7,463 and $356 :smile:")

        XCTAssertEqual(html, "<p><code>cp $f $f.bak</code> and $5 and $7,463 and $356 😄</p>\n")
    }


    /// Long boilerplate lines differing only in the middle still convert their emoji per line.
    func test_emoji_similarLongListItems_eachConverted() async throws {
        let line = { (status: String) in
            "- The nightly integration run of the payments service on the staging cluster finished with status \(status) "
                + "and the full output of this run is in the attached log file for the team."
        }
        let markdown = ["passed", ":tada:", "failed", ":x:"].map(line).joined(separator: "\n")

        let html = try await render(markdown)

        XCTAssertTrue(html.contains("status 🎉 and"), html)
        XCTAssertTrue(html.contains("status ❌ and"), html)
        XCTAssertFalse(html.contains(":tada:") || html.contains(":x:"), html)
    }

    func test_emoji_similarLongParagraphs_eachConverted() async throws {
        let head = "Result for nightly regression case 105 of the integration suite: see "
        let tail = " and the complete details are in the attached log file for review by the team today."
        let markdown = head + "passed!" + tail + "\n\n" + head + ":tada: " + tail

        let html = try await render(markdown)

        XCTAssertTrue(html.contains("see 🎉  and"), html)
        XCTAssertFalse(html.contains(":tada:"), html)
    }

    /// The previous paragraph's emoji position must not cut the next paragraph's URL short (paragraph, list, table cell).
    func test_emoji_previousParagraphShortcode_doesNotBreakNextURL() async throws {
        let head = "Result for nightly regression case 105 of the integration suite: see "
        let tail = " and the complete details are in the attached log file for review by the team today."
        let first = head + "ab :tada: here" + tail
        let second = head + "https://x.io/a" + tail
        let samples: [(String, String)] = [
            ("paragraphs", first + "\n\n" + second),
            ("list", "- " + first + "\n- " + second),
            ("table", "| a |\n|---|\n| " + first + " |\n| " + second + " |"),
        ]
        for (name, markdown) in samples {
            let html = try await render(markdown)

            XCTAssertTrue(html.contains(#"<a href="https://x.io/a">https://x.io/a</a>"#), "\(name): \(html)")
            XCTAssertTrue(html.contains("ab 🎉 here"), "\(name): \(html)")
        }
    }

    func test_footnote_definitionInsideQuote_afterPeriodicLine_isRead() async throws {
        // Without a trailing newline this used to merge the rest of the document into the quote.
        let body = "Ref[^1]\n\n> " + String(repeating: ".", count: 80) + "\n> [^1]: def inside quote\n"
            + "this lazy continuation line is long enough to cover the sixty four char tail"
        for markdown in [body, body + "\n"] {
            let html = try await render(markdown)

            let hasRef = try await evaluate(
                ##"return document.querySelector('a[href="#fn:1"][id="fnref:1"]') !== null;"##
            ) as? Bool
            XCTAssertEqual(hasRef, true, html)
            XCTAssertTrue(html.contains(#"<li id="fn:1">"#), html)
            XCTAssertFalse(html.contains("[^1]"), html)
        }
    }


    private func search(_ call: String) async throws -> [Int] {
        let result = try await evaluate("return \(call);") as? [String: Any]
        let status = try XCTUnwrap(result)
        return [status["current"] as? Int ?? -1, status["total"] as? Int ?? -1]
    }

    private func markCount() async throws -> Int? {
        try await evaluate("return document.querySelectorAll('mark.quikan-search-hit').length;") as? Int
    }

    /// KaTeX's speech MathML (invisible) is not counted; the visible math characters are.
    func test_search_ignoresKaTeXMathML() async throws {
        try await render("x and $x$ and x")

        let status = try await search("Quikan.search('x')")

        XCTAssertEqual(status, [1, 3])
    }

    func test_search_ignoresHiddenElements() async throws {
        try await render(#"<span style="display:none">word</span> <span style="visibility:hidden">word</span> word"#)

        let status = try await search("Quikan.search('word')")

        XCTAssertEqual(status, [1, 1])
    }

    func test_search_noMatch_reportsZero() async throws {
        try await render("Hello world")

        let status = try await search("Quikan.search('absent')")

        XCTAssertEqual(status, [0, 0])
        let marks = try await markCount()
        XCTAssertEqual(marks, 0)
    }

    func test_search_nextAndPrevious_wrapAround() async throws {
        try await render("Apple apple APPLE")
        let first = try await search("Quikan.search('apple')")

        let second = try await search("Quikan.searchNext()")
        let third = try await search("Quikan.searchNext()")
        let wrapped = try await search("Quikan.searchNext()")
        let back = try await search("Quikan.searchPrevious()")

        XCTAssertEqual(first, [1, 3])
        XCTAssertEqual(second, [2, 3])
        XCTAssertEqual(third, [3, 3])
        XCTAssertEqual(wrapped, [1, 3])
        XCTAssertEqual(back, [3, 3])
        let current = try await evaluate("""
        return Array.from(document.querySelectorAll('mark.quikan-search-current')).map(m => m.textContent);
        """) as? [String]
        XCTAssertEqual(current, ["APPLE"])
    }

    /// A word split by bold and the like still matches as one, and matches never span paragraphs.
    func test_search_matchesAcrossInlineElementsButNotParagraphs() async throws {
        try await render("foo **bar** baz\n\nfoo\n\nbar")

        let status = try await search("Quikan.search('foo bar')")

        XCTAssertEqual(status, [1, 1])
        let marks = try await markCount()
        XCTAssertEqual(marks, 2)
    }

    /// Code finely split by syntax highlighting is searchable, and the copied characters are unchanged.
    func test_search_findsTextInHighlightedCode() async throws {
        try await render("```swift\nlet value = compute(value)\n```")
        let before = try await evaluate("return document.querySelector('pre').textContent;") as? String

        let status = try await search("Quikan.search('value')")

        XCTAssertEqual(status, [1, 2])
        let after = try await evaluate("return document.querySelector('pre').textContent;") as? String
        XCTAssertEqual(after, before)
    }

    func test_clearSearch_restoresOriginalDOM() async throws {
        let original = try await render("Some **some** text with some words")
        _ = try await search("Quikan.search('some')")

        _ = try await search("Quikan.clearSearch()")

        let html = try await evaluate("return document.getElementById('content').innerHTML;") as? String
        XCTAssertEqual(html, original)
    }

    /// A re-render (the file's auto-reload and the like) re-counts the same query and reports to Swift.
    func test_search_rerender_recountsAndNotifies() async throws {
        let recorder = MessageRecorder()
        webView.configuration.userContentController.add(recorder, name: "searchResultsChanged")
        try await render("one two one two one")
        _ = try await search("Quikan.search('two')")
        _ = try await search("Quikan.searchNext()")

        try await render("two only")
        // The re-mark is coalesced on a 50ms timer, so give it a beat (the
        // sibling test below sleeps the same way).
        try await Task.sleep(nanoseconds: 300_000_000)
        try await waitUntil("true")

        let last = try XCTUnwrap(recorder.messages.last as? [String: Any])
        XCTAssertEqual(last["current"] as? Int, 1)
        XCTAssertEqual(last["total"] as? Int, 1)
        let marks = try await markCount()
        XCTAssertEqual(marks, 1)
    }

    func test_search_rerenderWithoutDiagrams_recountsOnce() async throws {
        let recorder = MessageRecorder()
        try await render("one two one")
        _ = try await search("Quikan.search('two')")
        webView.configuration.userContentController.add(recorder, name: "searchResultsChanged")

        try await render("two and two")
        try await Task.sleep(nanoseconds: 300_000_000)
        try await waitUntil("true")

        XCTAssertEqual(recorder.messages.count, 1)
    }

    /// Mermaid diagrams re-count after they finish drawing; the source before replacement is not counted.
    func test_search_countsMermaidLabelsAfterDiagramIsDrawn() async throws {
        let recorder = MessageRecorder()
        webView.configuration.userContentController.add(recorder, name: "searchResultsChanged")
        _ = try await search("Quikan.search('Alphanode')")

        try await render("```mermaid\ngraph TD\n  A[Alphanode] --> B[Betanode]\n```")
        try await waitUntil("document.querySelector('.mermaid svg') !== null")
        try await waitUntil("document.querySelectorAll('mark.quikan-search-hit').length > 0")

        let last = try XCTUnwrap(recorder.messages.last as? [String: Any])
        XCTAssertEqual(last["total"] as? Int, 1)
        let insideSVG =
            try await evaluate(
                "return document.querySelector('mark.quikan-search-hit').closest('svg') !== null;"
            ) as? Bool
        XCTAssertEqual(insideSVG, true)
    }

    /// With the editor as the search target, the preview only highlights and never moves the reading position (#30)
    func test_search_withoutScroll_highlightsButKeepsPosition() async throws {
        // The match sits off screen, below
        let filler = (0 ..< 80).map { "Paragraph \($0)." }.joined(separator: "\n\n")
        try await render(filler + "\n\nfarawayword\n")
        _ = try await evaluate("window.scrollTo(0, 0); return null;")

        // The scroll lands with a slight delay, so wait before checking
        _ = try await evaluate("Quikan.search('farawayword', false); return null;")
        try await Task.sleep(nanoseconds: 300_000_000)
        let notScrolled = try await evaluate(
            "return [window.scrollY, document.querySelectorAll('mark.quikan-search-hit').length];"
        ) as? [Int]

        XCTAssertEqual(notScrolled, [0, 1])

        _ = try await evaluate("Quikan.search('farawayword', true); return null;")
        try await waitUntil("window.scrollY > 0")
    }


    func test_sanitize_eventHandlerInRawHTML_isRemovedAndNotRun() async throws {
        let html = try await render("text\n\n<img src=\"missing.png\" onerror=\"window.__mdvRan = true\">\n")
        try await Task.sleep(nanoseconds: 200_000_000)

        XCTAssertFalse(html.contains("onerror"))
        XCTAssertTrue(html.contains("<img"))
        let ran = try await evaluate("return window.__mdvRan === true;") as? Bool
        XCTAssertEqual(ran, false)
    }

    func test_sanitize_scriptTag_isRemovedAndNotRun() async throws {
        let html = try await render("<script>window.__mdvRan = true</script>\n\ntext")

        XCTAssertFalse(html.contains("<script"))
        let ran = try await evaluate("return window.__mdvRan === true;") as? Bool
        XCTAssertEqual(ran, false)
    }

    func test_sanitize_javascriptLink_losesHref() async throws {
        let html = try await render("[a](javascript:void(0)) <a href=\"vscode://file/a\">b</a>")

        XCTAssertFalse(html.contains("javascript:"))
        XCTAssertFalse(html.contains("vscode:"))
    }

    func test_sanitize_keepsLinksImagesAndMarkup() async throws {
        let html = try await render(
            "## Title\n\n[rel](other.md) [abs](file:///Users/me/a.pdf) [web](https://example.com) "
                + "<a href=\"mailto:a@example.com\">mail</a>\n\n![img](pic.png)\n\n"
                + "<details><summary>more</summary>body</details>\n\n- [x] done\n"
        )

        XCTAssertTrue(html.contains("id=\"title\""))
        XCTAssertTrue(html.contains("href=\"other.md\""))
        XCTAssertTrue(html.contains("href=\"file:///Users/me/a.pdf\""))
        XCTAssertTrue(html.contains("href=\"https://example.com\""))
        XCTAssertTrue(html.contains("href=\"mailto:a@example.com\""))
        XCTAssertTrue(html.contains("<details>"))
        XCTAssertTrue(html.contains("type=\"checkbox\""))
    }

    func test_sanitize_keepsMathAndCopyButton() async throws {
        let html = try await render("$x^2$\n\n```swift\nlet a = 1\n```\n")

        XCTAssertTrue(html.contains("class=\"katex\""))
        XCTAssertTrue(html.contains("code-copy-button"))
    }


    private func enableBracketDelimiters() async throws {
        _ = try await evaluate("Quikan.setMathOptions({ bracketDelimiters: true })")
    }

    /// The TeX source KaTeX keeps for speech; checks that the math contents were not rewritten as Markdown.
    private func texAnnotations(_ html: String) -> [String] {
        let pattern = #"<annotation encoding="application/x-tex">([\s\S]*?)</annotation>"#
        let regex = try! NSRegularExpression(pattern: pattern)
        return regex.matches(in: html, range: NSRange(html.startIndex..., in: html)).compactMap {
            Range($0.range(at: 1), in: html).map { String(html[$0]) }
        }
    }

    func test_mathBrackets_default_staysEscapedBrackets() async throws {
        let html = try await render("Let \\(x\\) be \\[注意\\] and a\\[0\\].")

        XCTAssertEqual(html, "<p>Let (x) be [注意] and a[0].</p>\n")
    }

    /// The issue #31 reproduction: two inline and one display delimiter all become math.
    func test_mathBrackets_enabled_issueExample_rendersAllThree() async throws {
        try await enableBracketDelimiters()

        let html = try await render("Let \\(x\\) belong to \\(\\mathbb{R}\\).\n\n\\[\na_i + b_j = \\frac{1}{2}\n\\]\n")

        XCTAssertEqual(texAnnotations(html), ["x", "\\mathbb{R}", "a_i + b_j = \\frac{1}{2}"], html)
        XCTAssertEqual(html.components(separatedBy: "class=\"katex-display\"").count - 1, 1, html)
        XCTAssertFalse(html.contains("(x)") || html.contains("\\("), html)
    }

    /// `_`, `*`, `\{` and `\\` pass through to KaTeX, never read as emphasis or escapes.
    func test_mathBrackets_enabled_markdownSensitiveCharacters_reachKaTeXIntact() async throws {
        try await enableBracketDelimiters()
        let display = "\\begin{aligned} a &= 1 \\\\ b &= 2 \\end{aligned}"

        let html = try await render(
            "\\(\\hat{x}_{i} - \\bar{y}_{j}\\) and \\(x^{*} + y^{*}\\) and \\(\\{x \\mid x > 0\\}\\)\n\n\\[\n\(display)\n\\]"
        )

        XCTAssertEqual(
            texAnnotations(html),
            [
                "\\hat{x}_{i} - \\bar{y}_{j}",
                "x^{*} + y^{*}",
                "\\{x \\mid x &gt; 0\\}",
                display.replacingOccurrences(of: "&", with: "&amp;"),
            ],
            html
        )
        XCTAssertFalse(html.contains("<em>"), html)
    }

    /// `\\(` is "a backslash before (", so it is not math.
    func test_mathBrackets_enabled_escapedBackslash_staysText() async throws {
        try await enableBracketDelimiters()

        let html = try await render("\\\\(x\\\\) and \\\\[y\\\\]")

        XCTAssertEqual(html, "<p>\\(x\\) and \\[y\\]</p>\n")
    }

    /// \[ ... \] across a blank line is not paired; an unclosed \[ stays a bracket escape.
    func test_mathBrackets_enabled_acrossBlankLine_staysEscapedBrackets() async throws {
        try await enableBracketDelimiters()

        let html = try await render("\\[注意\n\nnext\\]")

        XCTAssertEqual(html, "<p>[注意</p>\n<p>next]</p>\n")
    }

    func test_mathBrackets_enabled_insideCodeSpanAndFence_staysLiteral() async throws {
        try await enableBracketDelimiters()

        let html = try await render("`\\(x\\)` text\n\n```\ngrep '\\[a\\]' f\n```\n")

        XCTAssertTrue(html.contains("<code>\\(x\\)</code>"), html)
        XCTAssertTrue(html.contains("grep"), html)
        XCTAssertTrue(html.contains("\\[a\\]"), html)
        XCTAssertFalse(html.contains("katex"), html)
    }

    /// Indented code blocks are math-free too; the $ delimiters behave the same (fixed in #31).
    func test_math_insideIndentedCodeBlock_staysLiteral() async throws {
        try await enableBracketDelimiters()

        let html = try await render("text\n\n    echo $x$y \\(a\\)\n")

        XCTAssertTrue(html.contains("echo $x$y \\(a\\)"), html)
        XCTAssertFalse(html.contains("katex") || html.contains("MATH"), html)
    }

    /// Delimiter scanning stops at the next opener: rescanning the remainder per opener took
    /// about 5.3s on this 174KB paragraph.
    func test_mathBrackets_enabled_longParagraphWithUnclosedOpeners_finishesWithinLinearTime() async throws {
        try await enableBracketDelimiters()
        try await assertRendersInLinearTime(10000) { n in
            (0 ..< n).map { i in "a\\[\(i)] f\\(\(i)) " }.joined()
        }
    }

    /// The help paragraph explaining the delimiter setting shows the delimiters as text, whether the setting is on or off.
    func test_help_mathBracketParagraph_showsDelimitersAsText() async throws {
        let helpDir = try XCTUnwrap(HTMLBuilder.webResourcesDirectory()).appendingPathComponent("help")
        for language in ["en", "zh"] {
            let help = try String(contentsOf: helpDir.appendingPathComponent("help.\(language).md"), encoding: .utf8)
            let paragraph = try XCTUnwrap(
                help.components(separatedBy: "\n").first { $0.contains("`\\(` `\\)`") },
                "help.\(language).md"
            )
            for enabled in [false, true] {
                _ = try await evaluate("Quikan.setMathOptions({ bracketDelimiters: \(enabled) })")

                let html = try await render(paragraph)

                XCTAssertFalse(html.contains("katex"), "\(language) \(enabled): \(html)")
                XCTAssertTrue(html.contains("<code>\\(</code> <code>\\)</code>"), "\(language) \(enabled): \(html)")
                XCTAssertTrue(html.contains("<code>\\\\(</code>"), "\(language) \(enabled): \(html)")
            }
        }
    }

    /// With the $ and $$ delimiters too, `_`, `*` and `\\` pass through to KaTeX.
    func test_mathDollars_markdownSensitiveCharacters_reachKaTeXIntact() async throws {
        let html = try await render("$\\hat{x}_{i} - \\bar{y}_{j}$ and $x^{*} + y^{*}$\n\n$$\na \\\\ b\n$$")

        XCTAssertEqual(texAnnotations(html), ["\\hat{x}_{i} - \\bar{y}_{j}", "x^{*} + y^{*}", "a \\\\ b"], html)
        XCTAssertFalse(html.contains("<em>"), html)
    }

    /// Under strict, HTML event handlers written in a diagram's label do not run.
    func test_mermaid_htmlInLabel_isNotRun() async throws {
        try await render("```mermaid\ngraph TD\n  A[\"<img src=missing.png onerror=window.__mdvRan=true>\"] --> B\n```")
        try await waitUntil("document.querySelector('.mermaid svg') !== null")
        try await Task.sleep(nanoseconds: 200_000_000)

        let ran = try await evaluate("return window.__mdvRan === true;") as? Bool
        XCTAssertEqual(ran, false)
        let svg = try await evaluate("return document.querySelector('.mermaid svg').outerHTML;") as? String
        XCTAssertFalse(try XCTUnwrap(svg).contains("onerror"))
    }

    /// CSP keeps an inline script that slipped past sanitization from running.
    func test_csp_blocksInlineScript() async throws {
        let ran = try await evaluate("""
        const s = document.createElement('script');
        s.textContent = 'window.__mdvRan = true';
        document.body.appendChild(s);
        await new Promise(function (r) { setTimeout(r, 100); });
        return window.__mdvRan === true;
        """) as? Bool

        XCTAssertEqual(ran, false)
    }

    func test_csp_blocksNetworkRequests() async throws {
        let directive = try await evaluate("""
        const violation = new Promise(function (r) {
            document.addEventListener('securitypolicyviolation', function (e) { r(e.effectiveDirective); }, { once: true });
        });
        fetch('http://127.0.0.1:9/').catch(function () {});
        return await Promise.race([violation, new Promise(function (r) { setTimeout(function () { r('none'); }, 2000); })]);
        """) as? String

        XCTAssertEqual(directive, "connect-src")
    }
}

private final class MessageRecorder: NSObject, WKScriptMessageHandler {
    private(set) var messages: [Any] = []

    func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage) {
        messages.append(message.body)
    }
}

private final class NotificationRecorder {
    private(set) var count = 0
    private var observer: NSObjectProtocol?

    init(name: Notification.Name) {
        observer = NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
            self?.count += 1
        }
    }

    deinit {
        if let observer { NotificationCenter.default.removeObserver(observer) }
    }
}

@MainActor
final class RendererWebViewBackgroundTests: XCTestCase {
    func test_rendererWebView_doesNotDrawBackground() {
        let wv = RendererWebView(frame: .zero, configuration: WKWebViewConfiguration())
        XCTAssertEqual(wv.value(forKey: "drawsBackground") as? Bool, false)
    }
}
