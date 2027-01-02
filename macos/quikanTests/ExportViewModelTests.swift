import PDFKit
import WebKit
import XCTest
@testable import Quikan

@MainActor
final class ExportViewModelTests: XCTestCase {
    var sut: ExportViewModel!

    override func setUp() async throws {
        try await super.setUp()
        sut = ExportViewModel()
    }

    override func tearDown() async throws {
        sut = nil
        try await super.tearDown()
    }


    /// A window's worth of state: a loaded document and a preview holding `body`.
    private func makeSource(
        body: String, in directory: URL, settings: UserDefaults
    ) async throws -> (DocumentViewModel, RenderViewModel, NSWindow) {
        let file = directory.appendingPathComponent("doc.md")
        try "text".write(to: file, atomically: true, encoding: .utf8)
        let document = DocumentViewModel(openDocumentStore: OpenDocumentStore(defaults: settings), settings: settings)
        document.load(url: file)

        // The page is not the renderer's, but the HTML export cleans it with the renderer's code.
        let renderer = try XCTUnwrap(HTMLBuilder.webResourcesDirectory()).appendingPathComponent("quikan.js")
        let script = try "window.QuikanParts = { state: {} };\n" + String(contentsOf: renderer, encoding: .utf8)
            + "\nwindow.Quikan = { cleanExport: window.Quikan.cleanExport, whenDrawn: async () => {} };"
        let revision = ReadingPosition.revision(of: document.text).base64EncodedString()
        let snapshot = """
        window.QuikanParts.exportPage = () => ({
            revision: "\(revision)",
            headings: Array.from(document.querySelectorAll('h1, h2')).map(el => ({
                level: Number(el.tagName.slice(1)),
                title: el.textContent,
                anchor: el.id || el.textContent.toLowerCase()
            }))
        });
        """
        let config = WKWebViewConfiguration()
        config.userContentController.addUserScript(
            WKUserScript(source: script + "\n" + snapshot, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let webView = WKWebView(frame: NSRect(x: 0, y: 0, width: 600, height: 800), configuration: config)
        let window = NSWindow(contentRect: webView.frame, styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = webView
        webView.loadHTMLString("<html><body>\(body)</body></html>", baseURL: nil)
        try await waitUntil { !webView.isLoading }

        let preview = RenderViewModel(settings: settings, systemIsDark: false)
        preview.webView = webView
        return (document, preview, window)
    }

    func test_export_whenTheDiagramWaitFails_reportsAndWritesNothing() async throws {
        let directory = try makeTemporaryDirectory()
        let body = "<script>window.Quikan = { whenDrawn: () => Promise.reject(new Error('gone')) }</script>"
        let (document, renderer, window) = try await makeSource(
            body: body, in: directory, settings: makeDefaults()
        )
        defer { window.close() }
        var asked = false
        let exporter = ExportViewModel(chooseDestination: { _, _, _ in asked = true; return nil })

        exporter.export(.pdf, document: document, renderer: renderer)
        try await waitUntil { !exporter.isExporting }

        XCTAssertFalse(asked)
        XCTAssertNotNil(exporter.errorMessage)
    }

    func test_exportPDF_leavesDestinationUntouchedWhenDocumentChangesInSavePanel() async throws {
        let directory = try makeTemporaryDirectory()
        let (document, renderer, window) = try await makeSource(
            body: "<p>version A</p>", in: directory, settings: makeDefaults()
        )
        defer { window.close() }
        let output = directory.appendingPathComponent("out.pdf")
        let original = Data("previous output".utf8)
        try original.write(to: output)
        let exporter = ExportViewModel(chooseDestination: { _, _, _ in
            document.updateText("version B")
            return output
        })

        exporter.export(.pdf, document: document, renderer: renderer)
        try await waitUntil { !exporter.isExporting }
        XCTAssertNotNil(exporter.errorMessage)
        XCTAssertEqual(try Data(contentsOf: output), original)
    }

    func test_exportHTML_treatsAnExplicitReloadAsANewVersionEvenWithIdenticalText() async throws {
        let directory = try makeTemporaryDirectory()
        let (document, renderer, window) = try await makeSource(
            body: "<p>same text</p>", in: directory, settings: makeDefaults()
        )
        defer { window.close() }
        let output = directory.appendingPathComponent("out.html")
        let original = Data("previous output".utf8)
        try original.write(to: output)
        let exporter = ExportViewModel(chooseDestination: { _, _, _ in
            document.reload(force: true)
            return output
        })

        exporter.export(.html, document: document, renderer: renderer)
        try await waitUntil { !exporter.isExporting }
        XCTAssertNotNil(exporter.errorMessage)
        XCTAssertEqual(try Data(contentsOf: output), original)
    }

    func test_exportPDF_usesThePageSizeSetting() async throws {
        let directory = try makeTemporaryDirectory()
        let settings = try makeDefaults()
        let (document, renderer, window) = try await makeSource(body: "<p>hi</p>", in: directory, settings: settings)
        defer { window.close() }
        settings.set(PDFPageSize.letter.rawValue, forKey: RenderViewModel.pdfPageSizeKey)
        let output = directory.appendingPathComponent("out.pdf")
        let exporter = ExportViewModel(chooseDestination: { _, _, _ in output })

        exporter.export(.pdf, document: document, renderer: renderer)
        try await waitUntil { !exporter.isExporting }

        let page = try XCTUnwrap(PDFDocument(url: output)?.page(at: 0))
        XCTAssertEqual(page.bounds(for: .mediaBox).size, PDFPageSize.letter.pointSize)
    }

    func test_pdfPaperOverrideIsForOneExportAndCancellationClearsTheNotice() async throws {
        let directory = try makeTemporaryDirectory()
        let settings = try makeDefaults()
        let (document, renderer, window) = try await makeSource(body: "<p>hi</p>", in: directory, settings: settings)
        defer { window.close() }
        let output = directory.appendingPathComponent("letter.pdf")
        var count = 0
        let exporter = ExportViewModel(chooseDestination: { _, _, paper in
            XCTAssertEqual(paper?.titleOfSelectedItem, "A4")
            count += 1
            paper?.selectItem(withTitle: "Letter")
            return count == 1 ? output : nil
        })
        exporter.export(.pdf, document: document, renderer: renderer)
        try await waitUntil { !exporter.isExporting }
        XCTAssertEqual(exporter.exportedURL, output)
        let page = try XCTUnwrap(PDFDocument(url: output)?.page(at: 0))
        XCTAssertEqual(page.bounds(for: .mediaBox).size, PDFPageSize.letter.pointSize)
        XCTAssertEqual(renderer.pdfPageSize, .a4)
        let css = try await renderer.webView?.evaluateJavaScript("document.querySelector('#quikan-page-style').textContent")
        XCTAssertTrue((css as? String)?.contains(PDFPageSize.a4.cssSize) == true)
        exporter.export(.pdf, document: document, renderer: renderer)
        try await waitUntil { !exporter.isExporting }
        XCTAssertEqual(count, 2)
        XCTAssertNil(exporter.exportedURL)
        XCTAssertNil(exporter.errorMessage)
    }

    func test_exportPDF_givesTheFileAnOutline() async throws {
        let directory = try makeTemporaryDirectory()
        let (document, renderer, window) = try await makeSource(
            body: "<h1>One</h1><h1 style=\"break-before: page\">Two</h1>", in: directory, settings: makeDefaults()
        )
        defer { window.close() }
        let output = directory.appendingPathComponent("out.pdf")
        let exporter = ExportViewModel(chooseDestination: { _, _, _ in output })
        // AppKit reports the end of the print operation on a thread of its own.
        var endings: [String] = []
        let observer = exporter.$isExporting.dropFirst().sink { isExporting in
            guard !isExporting, FileManager.default.fileExists(atPath: output.path) else { return }
            endings.append("main thread: \(Thread.isMainThread), outline: \(PDFDocument(url: output)?.outlineRoot != nil)")
        }
        defer { observer.cancel() }

        exporter.export(.pdf, document: document, renderer: renderer)
        try await waitUntil { !exporter.isExporting && FileManager.default.fileExists(atPath: output.path) }

        let pdf = try XCTUnwrap(PDFDocument(url: output))
        XCTAssertEqual(pdf.pageCount, 2)
        XCTAssertEqual(outlinePages(of: pdf), [0, 1])
        XCTAssertEqual(endings, ["main thread: true, outline: true"])
        XCTAssertNil(exporter.errorMessage)
    }

    func test_exportHTML_embedsImagesInTheFolderOnly() async throws {
        let directory = try makeTemporaryDirectory()
        let folder = directory.appendingPathComponent("docs")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try Data([1, 2, 3]).write(to: folder.appendingPathComponent("in.png"))
        try Data([4, 5, 6]).write(to: directory.appendingPathComponent("out.png"))
        let settings = try makeDefaults()
        let (document, renderer, window) = try await makeSource(
            body: "<img src=\"quikan-local://localhost/in.png\">"
                + "<img src=\"quikan-local://localhost/..%2Fout.png\">"
                + "<button class=\"code-copy-button\">copy</button>",
            in: folder, settings: settings
        )
        defer { window.close() }
        let output = directory.appendingPathComponent("out.html")
        var reported: [[String]] = []
        let exporter = ExportViewModel(
            chooseDestination: { _, _, paper in XCTAssertNil(paper); return output },
            reportMissingResources: { reported.append($0) }
        )

        exporter.export(.html, document: document, renderer: renderer)
        try await waitUntil { !exporter.isExporting }

        XCTAssertEqual(exporter.exportedURL, output)
        let html = try String(contentsOf: output, encoding: .utf8)
        XCTAssertTrue(html.contains("data:image/png;base64,AQID"))
        XCTAssertTrue(html.contains("quikan-local://localhost/..%2Fout.png"))
        XCTAssertEqual(reported.count, 1)
        XCTAssertTrue(reported.first?.first?.contains("../out.png") ?? false)
        XCTAssertFalse(html.contains("BAUG"))
        XCTAssertFalse(html.contains("code-copy-button"))
    }

    private func exportedHTML(of body: String) async throws -> String {
        let directory = try makeTemporaryDirectory()
        let settings = try makeDefaults()
        let (document, renderer, window) = try await makeSource(body: body, in: directory, settings: settings)
        defer { window.close() }
        let output = directory.appendingPathComponent("out.html")
        let exporter = ExportViewModel(chooseDestination: { _, _, _ in output })
        exporter.export(.html, document: document, renderer: renderer)
        try await waitUntil { !exporter.isExporting }
        return try String(contentsOf: output, encoding: .utf8)
    }

    func test_exportHTML_isTitledAfterTheDocument_andLeavesThePictureOverlayOut() async throws {
        let html = try await exportedHTML(of: """
        <style id="own">p { overflow: hidden }</style><p>text</p><div class="quikan-lightbox"><img></div>
        <svg aria-labelledby="t"><title id="t">A chart</title></svg>
        <script>document.title = 'quikan'; document.documentElement.style.cssText = '--font-size: 20px; overflow: hidden'</script>
        """)
        XCTAssertTrue(html.contains("<title>doc.md</title>"), html)
        XCTAssertFalse(html.contains("quikan-lightbox"))
        XCTAssertTrue(html.contains("<title id=\"t\">A chart</title>"), "a picture keeps its name")
        let root = try XCTUnwrap(html.range(of: "<html[^>]*>", options: .regularExpression)).lowerBound
        let tag = html[root...].prefix { $0 != ">" }
        XCTAssertTrue(tag.contains("--font-size: 20px"))
        XCTAssertFalse(tag.contains("overflow"))
    }

    func test_exportHTML_titleIsText() async throws {
        let directory = try makeTemporaryDirectory()
        let settings = try makeDefaults()
        let (document, renderer, window) = try await makeSource(body: "<p>x</p>", in: directory, settings: settings)
        defer { window.close() }
        let file = directory.appendingPathComponent("a \"b\" & <c>.md")
        try document.text.write(to: file, atomically: true, encoding: .utf8)
        document.load(url: file)
        let output = directory.appendingPathComponent("out.html")
        let exporter = ExportViewModel(chooseDestination: { _, _, _ in output })
        exporter.export(.html, document: document, renderer: renderer)
        try await waitUntil { !exporter.isExporting }
        XCTAssertTrue(try String(contentsOf: output, encoding: .utf8).contains("<title>a \"b\" &amp; &lt;c&gt;.md</title>"))
    }

    /// After a crash the page is empty until the text is drawn again.
    func test_export_whileThePreviewIsLost_reportsAndWritesNothing() async throws {
        let directory = try makeTemporaryDirectory()
        let (document, renderer, window) = try await makeSource(
            body: "<p>x</p>", in: directory, settings: makeDefaults())
        defer { window.close() }
        let output = directory.appendingPathComponent("out.html")
        for crashes in [1, 5] {
            for _ in 0..<crashes { renderer.rendererDidFail() }
            let exporter = ExportViewModel(chooseDestination: { _, _, _ in output })
            exporter.export(.html, document: document, renderer: renderer)
            XCTAssertFalse(exporter.isExporting)
            XCTAssertNotNil(exporter.errorMessage)
        }
        renderer.noteRenderSucceeded()
        let exporter = ExportViewModel(chooseDestination: { _, _, _ in output })
        exporter.export(.html, document: document, renderer: renderer)
        try await waitUntil { !exporter.isExporting }
        XCTAssertTrue(FileManager.default.fileExists(atPath: output.path))
    }

    func test_export_whenThePreviewIsLostBehindTheSavePanel_reportsAndWritesNothing() async throws {
        let directory = try makeTemporaryDirectory()
        let (document, renderer, window) = try await makeSource(
            body: "<p>x</p>", in: directory, settings: makeDefaults())
        defer { window.close() }
        for kind in [ExportKind.pdf, .html] {
            let output = directory.appendingPathComponent("out-\(kind)")
            renderer.noteRenderSucceeded()
            let exporter = ExportViewModel(chooseDestination: { _, _, _ in renderer.rendererDidFail(); return output })
            exporter.export(kind, document: document, renderer: renderer)
            try await waitUntil { !exporter.isExporting }
            XCTAssertNotNil(exporter.errorMessage, "\(kind)")
            XCTAssertFalse(FileManager.default.fileExists(atPath: output.path), "\(kind)")
        }
    }

    func test_print_whileASheetIsOpen_startsNoSecondOperation() async throws {
        let directory = try makeTemporaryDirectory()
        let (document, renderer, window) = try await makeSource(
            body: "<p>HELLO</p>", in: directory, settings: try makeDefaults())
        window.makeKeyAndOrderFront(nil)
        let sheet = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 100, height: 100),
                             styleMask: [.titled], backing: .buffered, defer: false)
        sheet.isReleasedWhenClosed = false
        window.beginSheet(sheet, completionHandler: nil)
        addTeardownBlock { @MainActor in window.endSheet(sheet); window.close() }
        let output = directory.appendingPathComponent("printed.pdf")
        let viewModel = ExportViewModel()
        var prepared = false
        viewModel.preparePrint = { operation in
            prepared = true
            operation.showsPrintPanel = false
            operation.showsProgressPanel = false
            operation.printInfo.jobDisposition = .save
            operation.printInfo.dictionary()[NSPrintInfo.AttributeKey.jobSavingURL] = output
        }

        viewModel.export(.print, document: document, renderer: renderer)

        try await waitUntil { !viewModel.isExporting }
        XCTAssertFalse(prepared)
        XCTAssertFalse(FileManager.default.fileExists(atPath: output.path))
    }

    func test_print_producesThePage() async throws {
        let directory = try makeTemporaryDirectory()
        let (document, renderer, window) = try await makeSource(
            body: "<p>HELLO PRINT</p>", in: directory, settings: try makeDefaults())
        window.makeKeyAndOrderFront(nil)
        addTeardownBlock { @MainActor in window.close() }
        let output = directory.appendingPathComponent("printed.pdf")
        let viewModel = ExportViewModel()
        viewModel.preparePrint = { operation in
            operation.showsPrintPanel = false
            operation.showsProgressPanel = false
            operation.printInfo.jobDisposition = .save
            operation.printInfo.dictionary()[NSPrintInfo.AttributeKey.jobSavingURL] = output
        }

        viewModel.export(.print, document: document, renderer: renderer)

        try await waitUntil { PDFDocument(url: output)?.string?.contains("HELLO PRINT") == true }
    }

    func test_export_waitsForTheDiagramsToBeDrawn() async throws {
        let html = try await exportedHTML(of: """
        <div id="content"></div><script>window.Quikan.whenDrawn = () => new Promise((resolve) => setTimeout(() => {
            document.getElementById('content').innerHTML = '<p>late diagram</p>'; resolve();
        }, 500));</script>
        """)
        XCTAssertTrue(html.contains("<p>late diagram</p>"))
    }

    func test_exportHTML_allowsEmbeddedMedia() async throws {
        let html = try await exportedHTML(of: """
        <meta http-equiv="Content-Security-Policy" content="media-src 'self' quikan-local:"><p>hi</p>
        """)
        XCTAssertTrue(html.contains("media-src data: 'self' quikan-local:"))
    }

    func test_exportHTML_playsOnlyTheSelectedVideoAndAudioIntervals() async throws {
        let directory = try makeTemporaryDirectory()
        let outputFolder = try makeTemporaryDirectory()
        let output = outputFolder.appendingPathComponent("export.html")
        let fixtures = repoFile("shared/fixtures")
        for (fixture, name) in [("export-video.mp4", "video #1.mp4"), ("export-audio.m4a", "audio.m4a")] {
            try FileManager.default.copyItem(at: fixtures.appendingPathComponent(fixture),
                                             to: directory.appendingPathComponent(name))
        }

        let markdown = """
        <video id="clip" controls><source type="video/mp4; codecs=avc1" src="video%20%231.mp4#t=2.5,4.5"></video>
        <audio id="audio" controls src="audio.m4a#t=npt:00:00:04,"></audio>
        <video id="whole" controls src="video%20%231.mp4"></video>
        <video id="duplicate" controls preload="none" src="video%20%231.mp4#t=2.5,4.5"></video>
        """
        let source = try makeFile("doc.md", in: directory, content: markdown)
        let settings = try makeDefaults()
        let document = DocumentViewModel(openDocumentStore: OpenDocumentStore(defaults: settings), settings: settings)
        document.load(url: source)
        let renderer = RenderViewModel(settings: settings, systemIsDark: false)
        let coordinator = WebRendererView.Coordinator(renderVM: renderer, sidebarVM: SidebarViewModel())
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(coordinator.schemeHandler, forURLScheme: "quikan-local")
        let preview = WKWebView(frame: NSRect(x: 0, y: 0, width: 640, height: 480), configuration: config)
        renderer.webView = preview
        renderer.schemeHandler = coordinator.schemeHandler
        coordinator.webView = preview
        preview.navigationDelegate = coordinator
        XCTAssertTrue(WebRendererView.Coordinator.loadRenderer(into: preview))
        try await waitUntil { renderer.isRendererReady }

        var warnings: [String] = []
        let exporter = ExportViewModel(chooseDestination: { _, _, _ in output }, reportMissingResources: { warnings = $0 })
        exporter.export(.html, document: document, renderer: renderer)
        try await waitUntil { !exporter.isExporting }
        XCTAssertNil(exporter.errorMessage)
        XCTAssertEqual(warnings, [])
        let html = try String(contentsOf: output, encoding: .utf8)
        XCTAssertFalse(html.contains("<script"))
        let attachment = XCTAttachment(data: Data(html.utf8), uniformTypeIdentifier: "public.html")
        attachment.name = "M1-11-export.html"
        attachment.lifetime = .keepAlways
        add(attachment)
        // The result must still play after the source files are gone.
        try FileManager.default.removeItem(at: directory)

        let playerConfig = WKWebViewConfiguration()
        playerConfig.mediaTypesRequiringUserActionForPlayback = []
        let player = WKWebView(frame: preview.frame, configuration: playerConfig)
        let window = NSWindow(contentRect: player.frame, styleMask: .titled, backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = player
        window.orderFront(nil)
        defer { window.close() }
        player.loadFileURL(output, allowingReadAccessTo: outputFolder)
        try await waitUntil { !player.isLoading }
        let played = try await player.callAsyncJavaScript(
            """
            const [video, audio, whole, duplicate] = ["clip", "audio", "whole", "duplicate"]
                .map(id => document.getElementById(id));
            const source = video.querySelector("source");
            if (source.src !== duplicate.src || source.type !== "video/mp4") throw new Error("Clip source mismatch");
            const metadata = media => media.readyState >= 1 ? Promise.resolve() : new Promise((resolve, reject) => {
                media.addEventListener("loadedmetadata", resolve, {once: true});
                media.addEventListener("error", () => reject(new Error(media.id)), {once: true});
                setTimeout(() => reject(new Error("Metadata: " + media.id)), 5000);
            });
            await Promise.all([video, audio, whole].map(metadata));
            const durations = [video.duration, audio.duration, whole.duration];
            const starts = [video.currentTime, audio.currentTime];
            await Promise.all([video, audio].map(async media => {
                media.muted = true;
                const ended = new Promise((resolve, reject) => {
                    media.addEventListener("ended", resolve, {once: true});
                    setTimeout(() => reject(new Error("Playback: " + media.id)), 9000);
                });
                await media.play();
                await ended;
            }));
            return [...durations, ...starts, video.currentTime, audio.currentTime];
            """, arguments: [:], in: nil, contentWorld: .page
        )
        let times = try XCTUnwrap(played as? [Double])
        XCTAssertEqual(times.count, 7)
        for (actual, expected) in zip(times, [2.0, 2, 6, 0, 0, 2, 2]) {
            XCTAssertEqual(actual, expected, accuracy: 0.08)
        }
    }

    func test_exportHTML_hasADoctype() async throws {
        let html = try await exportedHTML(of: "<p>hi</p>")
        XCTAssertTrue(html.hasPrefix("<!DOCTYPE html>"))
    }

    func testExportHTMLWritesOffMainAndStaysBusyUntilCompletion() async throws {
        let directory = try makeTemporaryDirectory()
        let settings = try makeDefaults()
        let (document, renderer, window) = try await makeSource(body: "hello", in: directory, settings: settings)
        defer { window.close() }
        let output = directory.appendingPathComponent("out.html")
        let started = expectation(description: "background writer started")
        let release = DispatchSemaphore(value: 0)
        var destinations = 0
        let exporter = ExportViewModel(
            chooseDestination: { _, _, _ in destinations += 1; return output },
            writeHTML: { html, base, url in
                XCTAssertFalse(Thread.isMainThread)
                started.fulfill()
                XCTAssertEqual(release.wait(timeout: .now() + 5), .success)
                return try await ExportViewModel.writeHTML(html, base, url)
            }
        )
        exporter.export(.html, document: document, renderer: renderer)
        await fulfillment(of: [started], timeout: 5)
        let closer = WindowCloseInterceptor.Coordinator(documentVM: document, exportVM: exporter)
        window.delegate = closer
        defer { window.delegate = nil }
        XCTAssertTrue(exporter.isExporting)
        XCTAssertFalse(closer.windowShouldClose(window))
        XCTAssertEqual(AppDelegate.terminateReply(for: [window]), .terminateCancel)
        exporter.export(.html, document: document, renderer: renderer)
        XCTAssertEqual(destinations, 1)
        release.signal()
        try await waitUntil { !exporter.isExporting }
        XCTAssertTrue(closer.windowShouldClose(window))
        XCTAssertEqual(AppDelegate.terminateReply(for: [window]), .terminateNow)
        XCTAssertTrue(try String(contentsOf: output, encoding: .utf8).contains("hello"))
    }

    func test_exportHTML_preservesTheDestinationIfTheDocumentChangesWhileTheFileIsPrepared() async throws {
        let directory = try makeTemporaryDirectory()
        let (document, renderer, window) = try await makeSource(body: "<p>version A</p>", in: directory,
                                                               settings: makeDefaults())
        defer { window.close() }
        let output = try makeFile("existing.html", in: directory, content: "existing")
        let prepared = expectation(description: "staged output")
        let release = DispatchSemaphore(value: 0)
        let exporter = ExportViewModel(chooseDestination: { _, _, _ in output }, writeHTML: { html, base, url in
            let warnings = try await ExportViewModel.writeHTML(html, base, url)
            prepared.fulfill()
            XCTAssertEqual(release.wait(timeout: .now() + 5), .success)
            return warnings
        })

        exporter.export(.html, document: document, renderer: renderer)
        await fulfillment(of: [prepared], timeout: 5)
        document.updateText("version B")
        release.signal()
        try await waitUntil { !exporter.isExporting }

        XCTAssertNotNil(exporter.errorMessage)
        XCTAssertEqual(try String(contentsOf: output, encoding: .utf8), "existing")
    }

    func test_exportHTML_unwritableDestination_reportsError() async throws {
        let directory = try makeTemporaryDirectory()
        let settings = try makeDefaults()
        let (document, renderer, window) = try await makeSource(body: "x", in: directory, settings: settings)
        defer { window.close() }
        let output = directory.appendingPathComponent("missing/out.html")
        let exporter = ExportViewModel(chooseDestination: { _, _, _ in output })

        exporter.export(.html, document: document, renderer: renderer)
        try await waitUntil { exporter.errorMessage != nil }
        XCTAssertNil(exporter.exportedURL)
        XCTAssertFalse(exporter.isExporting)
    }


    func test_isExporting_initialValue_isFalse() {
        XCTAssertFalse(sut.isExporting)
    }

    func test_errorMessage_initialValue_isNil() {
        XCTAssertNil(sut.errorMessage)
    }


    func test_baseName_nilURL_returnsDocument() {
        let url: URL? = nil

        let result = sut.baseName(for: url)

        XCTAssertEqual(result, "document")
    }

    func test_baseName_regularFileURL_returnsNameWithoutExtension() {
        let url = URL(string: "file:///path/to/README.md")

        let result = sut.baseName(for: url)

        XCTAssertEqual(result, "README")
    }

    func test_baseName_percentEncodedJapaneseURL_returnsDecodedName() {
        // "テスト", percent-encoded
        let url = URL(string: "file:///path/to/%E3%83%86%E3%82%B9%E3%83%88.md")

        let result = sut.baseName(for: url)

        XCTAssertEqual(result, "テスト")
    }

    func test_baseName_keepsLiteralPercentSequencesInFileNames() {
        for name in ["Q%26A", "a%20b"] {
            let url = URL(fileURLWithPath: "/tmp").appendingPathComponent(name + ".md")
            XCTAssertEqual(sut.baseName(for: url), name)
        }
    }

    func test_baseName_urlWithNoExtension_returnsLastPathComponent() {
        let url = URL(string: "file:///path/to/notes")

        let result = sut.baseName(for: url)

        XCTAssertEqual(result, "notes")
    }

    func test_baseName_rawJapaneseURL_returnsJapaneseName() {
        // Not percent-encoded
        let url = URL(fileURLWithPath: "/path/to/テスト.md")

        let result = sut.baseName(for: url)

        XCTAssertEqual(result, "テスト")
    }

    func test_baseName_percentEncodedSpaceURL_returnsDecodedName() {
        let url = URL(string: "file:///path/to/my%20file.md")

        let result = sut.baseName(for: url)

        XCTAssertEqual(result, "my file")
    }

    func test_stylesheetHREF_relBeforeHref_isFound() {
        XCTAssertEqual(HTMLInliner.stylesheetHREF(in: #"<link rel="stylesheet" href="a.css">"#), "a.css")
    }

    func test_stylesheetHREF_hrefBeforeRel_isFound() {
        XCTAssertEqual(HTMLInliner.stylesheetHREF(in: #"<link href="a.css" rel="stylesheet">"#), "a.css")
    }

    func test_stylesheetHREF_singleQuotedAttributes_isFound() {
        XCTAssertEqual(HTMLInliner.stylesheetHREF(in: "<link rel='stylesheet' href='a.css'>"), "a.css")
    }

    func test_stylesheetHREF_mixedOrderQuotesAndCase_isFound() {
        XCTAssertEqual(HTMLInliner.stylesheetHREF(in: #"<link type="text/css" href='a.css' REL="stylesheet">"#), "a.css")
    }

    func test_stylesheetHREF_nonStylesheetLink_isNil() {
        XCTAssertNil(HTMLInliner.stylesheetHREF(in: #"<link rel="icon" href="favicon.ico">"#))
    }

    func test_exportHTML_singleQuotedImageSrc_isInlinedWithoutWarnings() async throws {
        let directory = try makeTemporaryDirectory()
        let folder = directory.appendingPathComponent("docs")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try Data([1, 2, 3]).write(to: folder.appendingPathComponent("in.png"))
        let settings = try makeDefaults()
        let (document, renderer, window) = try await makeSource(
            body: "<img src='quikan-local://localhost/in.png'>",
            in: folder, settings: settings
        )
        defer { window.close() }
        let output = directory.appendingPathComponent("out.html")
        var reported: [[String]] = []
        let exporter = ExportViewModel(
            chooseDestination: { _, _, paper in XCTAssertNil(paper); return output },
            reportMissingResources: { reported.append($0) }
        )

        exporter.export(.html, document: document, renderer: renderer)
        try await waitUntil { !exporter.isExporting }

        let html = try String(contentsOf: output, encoding: .utf8)
        XCTAssertTrue(html.contains("data:image/png;base64,AQID"))
        XCTAssertTrue(reported.isEmpty)
    }

    func test_exportHTML_missingImage_reportsItOnce() async throws {
        let directory = try makeTemporaryDirectory()
        let folder = directory.appendingPathComponent("docs")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let settings = try makeDefaults()
        let (document, renderer, window) = try await makeSource(
            body: "<img src=\"quikan-local://localhost/gone.png\">",
            in: folder, settings: settings
        )
        defer { window.close() }
        let output = directory.appendingPathComponent("out.html")
        var reported: [[String]] = []
        let exporter = ExportViewModel(
            chooseDestination: { _, _, paper in XCTAssertNil(paper); return output },
            reportMissingResources: { reported.append($0) }
        )

        exporter.export(.html, document: document, renderer: renderer)
        try await waitUntil { !exporter.isExporting }

        XCTAssertEqual(reported.count, 1)
        XCTAssertEqual(reported.first?.count, 1)
        XCTAssertTrue(reported.first?.first?.contains("gone.png") ?? false)
        XCTAssertNil(exporter.errorMessage)
    }
}


/// The page each top-level bookmark opens; empty for a PDF without an outline.
private func outlinePages(of document: PDFDocument) -> [Int?] {
    guard let root = document.outlineRoot else { return [] }
    return (0..<root.numberOfChildren).map { root.child(at: $0)?.destination?.page.map { document.index(for: $0) } }
}

private func makeOutlineHeading(_ level: Int, _ title: String) -> TOCItem {
    TOCItem(level: level, title: title, anchor: "anchor-\(title)")
}

@MainActor
final class PDFOutlineMappingTests: XCTestCase {
    func test_pageIndexes_noPages_findsNothing() {
        XCTAssertEqual(PDFOutlineWriter.pageIndexes(for: [makeOutlineHeading(1, "One")], pageTexts: []), [nil])
    }

    /// The page breaks a title anywhere in Chinese or Japanese, and a break reads as a space.
    func test_pageIndexes_titleBrokenOverTwoLines() {
        let headings = [makeOutlineHeading(1, "安装与配置说明"), makeOutlineHeading(1, "Getting started")]
        XCTAssertEqual(
            PDFOutlineWriter.pageIndexes(for: headings, pageTexts: ["前言", "安装与配\n置说明", "x Getting\nstarted"]), [1, 2])
    }

    /// The match for "Foo\0" is one longer than "Foo", so it ends past the page.
    func test_pageIndexes_titleWithANul_atTheEndOfAPage() {
        let headings = [makeOutlineHeading(1, "Foo\0"), makeOutlineHeading(1, "Bar")]
        XCTAssertEqual(PDFOutlineWriter.pageIndexes(for: headings, pageTexts: ["intro Foo", "Bar"]), [0, 1])
    }

    func test_pageIndexes_decomposedTextAfterTheSameBaseLetter() {
        let page = "かがぎぐ".decomposedStringWithCanonicalMapping
        XCTAssertEqual(PDFOutlineWriter.pageIndexes(for: [makeOutlineHeading(1, "がぎぐ")], pageTexts: ["intro", page]), [1])
    }

    func test_pageIndexes_mapsHeadingsInDocumentOrder() {
        let headings = [
            makeOutlineHeading(1, "Intro"),
            makeOutlineHeading(2, "Setup"),
            makeOutlineHeading(1, "Usage"),
        ]
        let pages = ["Intro\nbody text", "Setup\nmore text", "Usage here"]
        XCTAssertEqual(PDFOutlineWriter.pageIndexes(for: headings, pageTexts: pages), [0, 1, 2])
    }

    func test_pageIndexes_duplicateTitlesMoveForward() {
        let headings = [
            makeOutlineHeading(1, "Notes"),
            makeOutlineHeading(1, "Notes"),
        ]
        let pages = ["Notes first", "body Notes second", "last page"]
        XCTAssertEqual(PDFOutlineWriter.pageIndexes(for: headings, pageTexts: pages), [0, 1])
    }

    func test_pageIndexes_twoHeadingsShareAPage() {
        let headings = [
            makeOutlineHeading(2, "Alpha"),
            makeOutlineHeading(2, "Beta"),
        ]
        let pages = ["Alpha\nBeta\nbody"]
        XCTAssertEqual(PDFOutlineWriter.pageIndexes(for: headings, pageTexts: pages), [0, 0])
    }

    func test_pageIndexes_ignoresLineBreaksAndCase() {
        let headings = [makeOutlineHeading(1, "Long Heading Title")]
        let pages = ["intro", "long heading\ntitle body"]
        XCTAssertEqual(PDFOutlineWriter.pageIndexes(for: headings, pageTexts: pages), [1])
    }

    func test_pageIndexes_missingTitleReturnsNil() {
        let headings = [makeOutlineHeading(1, "Missing"), makeOutlineHeading(1, "Found")]
        let pages = ["Found here", "more"]
        XCTAssertEqual(PDFOutlineWriter.pageIndexes(for: headings, pageTexts: pages), [nil, 0])
    }

    func test_pageIndexes_emptyTitleIsSkipped() {
        let headings = [makeOutlineHeading(1, ""), makeOutlineHeading(1, "Real")]
        XCTAssertEqual(PDFOutlineWriter.pageIndexes(for: headings, pageTexts: ["Real"]), [nil, 0])
    }

    /// The list can start on one page and end on the next, with or without its numbers.
    func test_pageIndexes_skipTheTableOfContents() {
        let headings = ["Guide", "Setup", "2. Usage", "Setup"].map { makeOutlineHeading(1, $0) }
        let pages = ["Guide\nIt covers setup and 2. usage, then setup.\n1. Guide\n1. Setup", "2. 2. Usage\n3. Setup\nSetup", "2. Usage", "Setup"]
        XCTAssertEqual(PDFOutlineWriter.pageIndexes(for: headings, pageTexts: pages, contentsAfter: [1]), [0, 1, 2, 3])
        XCTAssertEqual(
            PDFOutlineWriter.pageIndexes(
                for: headings, pageTexts: ["Guide Setup 2. Usage Setup", "Guide", "Setup", "2. Usage", "Setup"], contentsAfter: [0]),
            [1, 2, 3, 4])
        // Two lists, and one at the end.
        XCTAssertEqual(
            PDFOutlineWriter.pageIndexes(
                for: [makeOutlineHeading(1, "A"), makeOutlineHeading(1, "B")],
                pageTexts: ["1.A\n2.B\n1.A\n2.B", "A", "B", "A B"], contentsAfter: [0, 0, 2]), [1, 2])
        // A list that is not in the text leaves the search where it was.
        XCTAssertEqual(PDFOutlineWriter.pageIndexes(for: headings, pageTexts: ["Guide", "Setup"], contentsAfter: [1]), [0, 1, nil, nil])
    }

    func test_writeOutline_keepsOnlyHeadingsFoundInThePDF() throws {
        let url = try makePDF(pages: ["One", "Two", "Three"])
        let data = try Data(contentsOf: url)
        let missing = makeOutlineHeading(1, "Absent")
        XCTAssertFalse(PDFOutlineWriter.write([missing], to: url))
        XCTAssertEqual(try Data(contentsOf: url), data)

        let headings = [makeOutlineHeading(1, "One"), missing, makeOutlineHeading(2, "Three")]
        XCTAssertTrue(PDFOutlineWriter.write(headings, to: url))
        let document = try XCTUnwrap(PDFDocument(url: url))
        let root = try XCTUnwrap(document.outlineRoot)
        XCTAssertEqual((0..<root.numberOfChildren).map { root.child(at: $0)?.label }, ["One", "Three"])
        XCTAssertEqual(outlinePages(of: document), [0, 2])
        XCTAssertEqual(document.string?.components(separatedBy: CharacterSet.whitespacesAndNewlines).filter { !$0.isEmpty },
                       ["One", "Two", "Three"])
    }

    func test_outlineRoot_nestsByHeadingLevel() {
        let document = PDFDocument()
        for _ in 0..<6 {
            document.insert(PDFPage(), at: document.pageCount)
        }
        let headings = [
            makeOutlineHeading(1, "One"),
            makeOutlineHeading(2, "Two"),
            makeOutlineHeading(2, "Three"),
            makeOutlineHeading(3, "Four"),
            makeOutlineHeading(1, "Five"),
        ]
        let pages: [Int?] = [0, 1, 2, 3, 5]
        guard let root = PDFOutlineWriter.outlineRoot(for: headings, pages: pages, document: document) else {
            return XCTFail("expected an outline")
        }
        XCTAssertEqual(root.numberOfChildren, 2)
        let one = root.child(at: 0)!
        XCTAssertEqual(one.label, "One")
        XCTAssertEqual(one.numberOfChildren, 2)
        XCTAssertEqual(one.child(at: 0)?.label, "Two")
        XCTAssertEqual(one.child(at: 1)?.label, "Three")
        XCTAssertEqual(one.child(at: 1)?.child(at: 0)?.label, "Four")
        XCTAssertEqual(root.child(at: 1)?.label, "Five")
        XCTAssertEqual(root.child(at: 1)?.numberOfChildren, 0)
        XCTAssertEqual(one.child(at: 0)?.destination?.page.map { document.index(for: $0) }, 1)
    }

    func test_outlineRoot_skipsOutOfRangePages() {
        let document = PDFDocument()
        document.insert(PDFPage(), at: 0)
        let headings = [makeOutlineHeading(1, "One"), makeOutlineHeading(1, "Two")]
        // Nothing survives with no pages assigned inside the document
        XCTAssertNil(PDFOutlineWriter.outlineRoot(for: headings, pages: [9, 9], document: document))
        XCTAssertNil(PDFOutlineWriter.outlineRoot(for: [], pages: [], document: document))
    }

    func test_writeOutline_noHeadingsLeavesFileAlone() throws {
        // An empty document has no data representation; one page makes a real file.
        let document = PDFDocument()
        document.insert(PDFPage(), at: 0)
        let data = try XCTUnwrap(document.dataRepresentation())
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("quikan-outline-test-\(UUID().uuidString).pdf")
        try data.write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }
        // Must not throw or corrupt the file
        XCTAssertTrue(PDFOutlineWriter.write([], to: url))
        XCTAssertEqual(try Data(contentsOf: url), data)
    }

    /// Every page links to the last one.
    private func makePDF(pages: [String]) throws -> URL {
        let url = try makeTemporaryDirectory().appendingPathComponent("pages.pdf")
        let context = try XCTUnwrap(CGContext(url as CFURL, mediaBox: nil, nil))
        for (index, text) in pages.enumerated() {
            context.beginPDFPage(nil)
            context.setDestination("last" as CFString, for: CGRect(x: 72, y: 600, width: 100, height: 20))
            if index == pages.count - 1 { context.addDestination("last" as CFString, at: CGPoint(x: 0, y: 700)) }
            context.textPosition = CGPoint(x: 72, y: 700)
            CTLineDraw(CTLineCreateWithAttributedString(NSAttributedString(string: text)), context)
            context.endPDFPage()
        }
        context.closePDF()
        return url
    }

    /// PDFKit gives a page without text no string at all.
    func test_writeOutline_blankPage_keepsLaterHeadingsOnTheirPage() throws {
        let url = try makePDF(pages: ["One", "", "Two"])

        XCTAssertTrue(PDFOutlineWriter.write([makeOutlineHeading(1, "One"), makeOutlineHeading(1, "Two")], to: url))

        let document = try XCTUnwrap(PDFDocument(url: url))
        XCTAssertEqual(outlinePages(of: document), [0, 2])
        XCTAssertEqual((0..<document.pageCount).map { document.page(at: $0)?.string }, ["One", nil, "Two"])
        let linked = (0..<document.pageCount).map { page -> Int? in
            let action = document.page(at: page)?.annotations.first?.action as? PDFActionGoTo
            return action?.destination.page.map { document.index(for: $0) }
        }
        XCTAssertEqual(linked, [2, 2, 2], "links inside the document go elsewhere")
    }

    func test_writeOutline_singlePage() throws {
        let url = try makePDF(pages: ["One"])

        XCTAssertTrue(PDFOutlineWriter.write([makeOutlineHeading(1, "One")], to: url))

        let document = try XCTUnwrap(PDFDocument(url: url))
        XCTAssertEqual(outlinePages(of: document), [0])
        XCTAssertEqual(document.page(at: 0)?.string, "One")
    }

    func test_writeOutline_fileThatCannotBeWritten_reportsFailure() throws {
        let document = PDFDocument()
        document.insert(PDFPage(), at: 0)
        let folder = try makeTemporaryDirectory()
        let url = folder.appendingPathComponent("locked.pdf")
        try XCTUnwrap(document.dataRepresentation()).write(to: url)
        let files = FileManager.default
        try files.setAttributes([.posixPermissions: 0o444], ofItemAtPath: url.path)
        try files.setAttributes([.posixPermissions: 0o555], ofItemAtPath: folder.path)
        defer { try? files.setAttributes([.posixPermissions: 0o755], ofItemAtPath: folder.path) }

        XCTAssertFalse(PDFOutlineWriter.write([makeOutlineHeading(1, "One")], to: url))
        XCTAssertEqual(PDFDocument(url: url)?.pageCount, 1, "the exported file is gone")
    }
}

