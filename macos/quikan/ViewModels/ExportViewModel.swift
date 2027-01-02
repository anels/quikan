import PDFKit
import SwiftUI
import UniformTypeIdentifiers
import WebKit

enum ExportKind {
    case pdf
    case html
    case print
}

@MainActor
final class ExportViewModel: ObservableObject {
    @Published var isExporting: Bool = false
    @Published var errorMessage: String?
    @Published var exportedURL: URL?

    /// Asks where to save a file of the given type, suggesting a name.
    private let chooseDestination: (UTType, String, NSPopUpButton?) -> URL?

    /// Reports what the export could not inline, once per export.
    private let reportMissingResources: ([String]) -> Void

    typealias HTMLWriter = @Sendable (String, URL?, URL) async throws -> [String]
    private let htmlWriter: HTMLWriter

    /// Replaced by tests to print to a file without the panel.
    var preparePrint: (NSPrintOperation) -> Void = { _ in }

    /// - Parameters:
    ///   - chooseDestination: nil shows the save panel.
    ///   - reportMissingResources: nil shows one alert listing what could not be inlined.
    init(chooseDestination: ((UTType, String, NSPopUpButton?) -> URL?)? = nil,
         reportMissingResources: (([String]) -> Void)? = nil,
         writeHTML: @escaping HTMLWriter = ExportViewModel.writeHTML) {
        self.htmlWriter = writeHTML
        self.chooseDestination = chooseDestination ?? Self.runSavePanel
        self.reportMissingResources = reportMissingResources ?? Self.showMissingResourcesAlert
    }

    private static func showMissingResourcesAlert(_ resources: [String]) {
        let alert = NSAlert()
        alert.messageText = NSLocalizedString("export_missing_resources_title", comment: "")
        alert.informativeText = resources.joined(separator: "\n")
        alert.alertStyle = .warning
        alert.runModal()
    }

    /// Exports or prints the document a window is showing. Everything else the
    /// export needs is read from the window's own state here, so the menu and
    /// the toolbar cannot pass different things. Does nothing without a
    /// document or a preview.
    func export(_ kind: ExportKind, document: DocumentViewModel, renderer: RenderViewModel) {
        guard document.hasDocument, let webView = renderer.webView else { return }
        // Two overlapping exports would share one pendingPDFOutline slot, so
        // one export's outline could land on the other's file.
        guard !isExporting else { return }
        exportedURL = nil
        errorMessage = nil
        guard isPageDrawn(in: renderer) else { return }
        isExporting = true
        let sourceURL = document.fileURL
        let number = document.documentNumber
        let textRevision = document.textRevision
        let isCurrent = {
            document.documentNumber == number && document.textRevision == textRevision && document.fileURL == sourceURL
        }
        let expected = renderer.prepareExport(document.text, folder: sourceURL?.deletingLastPathComponent())
        // Diagrams draw after the text; exporting now would leave them out.
        webView.callAsyncJavaScript(
            """
            await window.Quikan.whenDrawn();
            const page = window.QuikanParts?.exportPage?.();
            if (!page) { return null; }
            // How many headings stand before each [TOC] list.
            const lists = document.querySelectorAll('#content > nav.quikan-toc:not([hidden])');
            page.contentsAfter = Array.from(lists, list => page.headings.filter(heading => {
                const place = window.QuikanParts.outlineHeading(heading.anchor);
                return place && (place.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING);
            }).length);
            return page;
            """, in: nil, in: .page
        ) { result in
            self.isExporting = false
            guard isCurrent() else { self.reportExportChanged(); return }
            guard case .success(let value) = result, self.isPageDrawn(in: renderer) else {
                self.reportExportFailure()
                return
            }
            guard let page = value as? [String: Any],
                  RendererPayload.decodeRevision(page) == expected,
                  let encodedHeadings = page["headings"],
                  let snapshotHeadings = RendererPayload.decodeHeadings(encodedHeadings) else {
                self.reportExportFailure()
                return
            }
            self.start(kind, webView: webView, sourceURL: sourceURL, renderer: renderer, headings: snapshotHeadings,
                       contentsAfter: page["contentsAfter"] as? [Int] ?? [], isCurrent: isCurrent)
        }
    }

    private func reportExportFailure() {
        errorMessage = NSLocalizedString("export_failed_message", comment: "")
    }

    private func reportExportChanged() {
        errorMessage = NSLocalizedString("export_document_changed", comment: "")
    }

    /// After a crash the page is empty until the text is drawn again.
    private func isPageDrawn(in renderer: RenderViewModel) -> Bool {
        if renderer.isPageLost { errorMessage = NSLocalizedString("export_failed_message", comment: "") }
        return !renderer.isPageLost
    }

    private func start(
        _ kind: ExportKind, webView: WKWebView, sourceURL: URL?, renderer: RenderViewModel,
        headings: [TOCItem], contentsAfter: [Int], isCurrent: @escaping () -> Bool
    ) {
        switch kind {
        case .pdf:
            exportToPDF(webView: webView, sourceURL: sourceURL, renderer: renderer, headings: headings,
                        contentsAfter: contentsAfter, isCurrent: isCurrent)
        case .html:
            exportToHTML(webView: webView, sourceURL: sourceURL, renderer: renderer, isCurrent: isCurrent)
        case .print:
            printPage(webView: webView, pageSize: renderer.pdfPageSize, isCurrent: isCurrent)
        }
    }

    private static func runSavePanel(type: UTType, suggestedName: String, paper: NSPopUpButton?) -> URL? {
        let panel = NSSavePanel()
        panel.allowedContentTypes = [type]
        panel.nameFieldStringValue = suggestedName
        if let paper {
            let label = NSTextField(labelWithString: NSLocalizedString("Paper for This PDF", comment: ""))
            paper.setAccessibilityLabel(label.stringValue)
            let row = NSStackView(views: [label, paper])
            row.orientation = .horizontal
            row.edgeInsets = NSEdgeInsets(top: 6, left: 8, bottom: 6, right: 8)
            row.setFrameSize(row.fittingSize)
            panel.accessoryView = row
        }
        return panel.runModal() == .OK ? panel.url : nil
    }

    func baseName(for url: URL?) -> String {
        guard let url else { return "document" }
        return url.deletingPathExtension().lastPathComponent
    }

    private var finishRenderingPDF: ((Bool) -> Void)?

    private static func stagingDirectory(for destination: URL) throws -> URL {
        try FileManager.default.url(for: .itemReplacementDirectory, in: .userDomainMask,
                                    appropriateFor: destination, create: true)
    }

    private static func install(_ staged: URL, at destination: URL) throws {
        let files = FileManager.default
        if files.fileExists(atPath: destination.path) {
            _ = try files.replaceItemAt(destination, withItemAt: staged)
        } else {
            try files.moveItem(at: staged, to: destination)
        }
    }

    private func exportToPDF(
        webView: WKWebView, sourceURL: URL?, renderer: RenderViewModel,
        headings: [TOCItem], contentsAfter: [Int], isCurrent: @escaping () -> Bool
    ) {
        let paper = NSPopUpButton()
        paper.addItems(withTitles: PDFPageSize.allCases.map(\.displayName))
        paper.selectItem(withTitle: renderer.pdfPageSize.displayName)
        guard let url = chooseDestination(.pdf, "\(baseName(for: sourceURL)).pdf", paper),
              let size = PDFPageSize.allCases.first(where: { $0.displayName == paper.titleOfSelectedItem }) else { return }
        guard isCurrent() else { reportExportChanged(); return }
        guard isPageDrawn(in: renderer) else { return }

        do {
            let folder = try Self.stagingDirectory(for: url)
            let staged = folder.appendingPathComponent("page.pdf")
            renderExportPDF(webView, renderer: renderer, pageSize: size, to: staged, isCurrent: isCurrent) { success in
                Task {
                    defer {
                        try? FileManager.default.removeItem(at: folder)
                        self.isExporting = false
                    }
                    guard success else { self.reportExportFailure(); return }
                    guard isCurrent() else { self.reportExportChanged(); return }
                    let outlined = await Task.detached(priority: .userInitiated) {
                        PDFOutlineWriter.write(headings, contentsAfter: contentsAfter, to: staged)
                    }.value
                    guard isCurrent() else { self.reportExportChanged(); return }
                    do {
                        try Self.install(staged, at: url)
                        self.exportedURL = url
                        if !outlined { self.errorMessage = NSLocalizedString("export_outline_failed_message", comment: "") }
                    } catch {
                        self.errorMessage = error.localizedDescription
                    }
                }
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    // The print operation and WebKit's @page rule must describe the same sheet.
    // Keep the override local to this export, including cancellation and failure.
    private func renderExportPDF(
        _ webView: WKWebView, renderer: RenderViewModel, pageSize: PDFPageSize, to url: URL,
        isCurrent: @escaping () -> Bool, completion: @escaping (Bool) -> Void
    ) {
        guard pageSize != renderer.pdfPageSize, let rule = RendererCommand.setPDFPageSize(pageSize).scriptCall else {
            renderPDF(webView, pageSize: pageSize, to: url, completion: completion)
            return
        }
        isExporting = true
        webView.callAsyncJavaScript(rule.body, arguments: rule.arguments, in: nil, in: .page) { result in
            let finish = { (success: Bool) in
                renderer.applyPDFPageSize()
                completion(success)
            }
            guard case .success = result, isCurrent(), !renderer.isPageLost else { finish(false); return }
            self.renderPDF(webView, pageSize: pageSize, to: url, completion: finish)
        }
    }

    private func renderPDF(
        _ webView: WKWebView, pageSize: PDFPageSize, to url: URL, completion: @escaping (Bool) -> Void
    ) {
        isExporting = true
        finishRenderingPDF = completion
        let info = Self.makePrintInfo(pageSize: pageSize, savingTo: url)
        let operation = webView.printOperation(with: info)
        operation.showsPrintPanel = false
        operation.showsProgressPanel = false
        operation.view?.frame = webView.bounds
        if let window = webView.window {
            operation.runModal(
                for: window, delegate: self,
                didRun: #selector(printOperationDidRun(_:success:contextInfo:)), contextInfo: nil
            )
        } else {
            finishPDF(success: operation.run())
        }
    }

    @objc private nonisolated func printOperationDidRun(
        _: NSPrintOperation, success: Bool, contextInfo _: UnsafeMutableRawPointer?
    ) {
        Task { @MainActor in self.finishPDF(success: success) }
    }

    private func finishPDF(success: Bool) {
        let finish = finishRenderingPDF
        finishRenderingPDF = nil
        finish?(success)
    }

    private func exportToHTML(webView: WKWebView, sourceURL: URL?, renderer: RenderViewModel, isCurrent: @escaping () -> Bool) {
        guard let url = chooseDestination(.html, "\(baseName(for: sourceURL)).html", nil) else { return }
        guard isCurrent() else { reportExportChanged(); return }
        guard isPageDrawn(in: renderer) else { return }
        let baseURL = sourceURL?.deletingLastPathComponent()

        isExporting = true
        // The copy button and the search highlight exist for on-screen use, so
        // the exported HTML leaves them out. Scripts come off too: the export
        // is static HTML and the bundle's relative paths cannot resolve outside.
        let title = sourceURL?.lastPathComponent ?? NSLocalizedString("Untitled", comment: "")
        let script = """
            const root = document.documentElement.cloneNode(true);
            // Shared with the Windows export (quikan.js).
            window.Quikan.cleanExport(root);
            root.querySelectorAll('head > title').forEach(function (t) { t.remove(); });
            root.querySelector('head').appendChild(document.createElement('title')).textContent = title;
            // Transient renderer state must not leak into the export: the
            // reading-position hold parks a min-height on #content, an open
            // picture stops the page from scrolling, and the @page rules are
            // for the PDF path only.
            root.style.removeProperty('overflow');
            const content = root.querySelector('#content');
            if (content) { content.removeAttribute('style'); }
            const pageStyle = root.querySelector('#quikan-page-style');
            if (pageStyle) { pageStyle.remove(); }
            // Audio and video are embedded as data: URLs, which the preview's policy refuses.
            const csp = root.querySelector('meta[http-equiv="Content-Security-Policy"]');
            if (csp) { csp.setAttribute('content', csp.getAttribute('content').replace('media-src', 'media-src data:')); }
            return '<!DOCTYPE html>\\n' + root.outerHTML;
        """
        webView.callAsyncJavaScript(script, arguments: ["title": title], in: nil, in: .page) { result in
            Task { @MainActor in
                defer { self.isExporting = false }
                do {
                    guard let html = try result.get() as? String else {
                        self.errorMessage = NSLocalizedString("export_failed_message", comment: "")
                        return
                    }
                    guard isCurrent() else { self.reportExportChanged(); return }
                    let folder = try Self.stagingDirectory(for: url)
                    defer { try? FileManager.default.removeItem(at: folder) }
                    let staged = folder.appendingPathComponent("page.html")
                    let write = self.htmlWriter
                    let missing = try await Task.detached(priority: .userInitiated) {
                        try await write(html, baseURL, staged)
                    }.value
                    guard isCurrent() else { self.reportExportChanged(); return }
                    try Self.install(staged, at: url)
                    self.exportedURL = url
                    if !missing.isEmpty { self.reportMissingResources(missing) }
                } catch {
                    self.errorMessage = error.localizedDescription
                }
            }
        }
    }

    nonisolated static let writeHTML: HTMLWriter = { html, baseURL, url in
        let inlined = try await HTMLInliner.selfContainedHTML(from: html, baseURL: baseURL, bundleResourceURL: Bundle.main.resourceURL)
        try inlined.html.write(to: url, atomically: true, encoding: .utf8)
        return inlined.missing
    }

    /// Same page size and zero margins as the PDF export.
    private static func makePrintInfo(pageSize: PDFPageSize, savingTo url: URL?) -> NSPrintInfo {
        let info = (NSPrintInfo.shared.copy() as? NSPrintInfo) ?? NSPrintInfo()
        info.paperSize = pageSize.pointSize
        info.topMargin = 0
        info.bottomMargin = 0
        info.leftMargin = 0
        info.rightMargin = 0
        info.isHorizontallyCentered = false
        info.isVerticallyCentered = false
        if let url {
            info.jobDisposition = .save
            info.dictionary().setValue(url, forKey: NSPrintInfo.AttributeKey.jobSavingURL.rawValue)
        }
        return info
    }

    private func printPage(webView: WKWebView, pageSize: PDFPageSize, isCurrent: @escaping () -> Bool) {
        guard let window = webView.window, window.attachedSheet == nil else { return }
        let staged = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".pdf")
        renderPDF(webView, pageSize: pageSize, to: staged) { success in
            defer {
                try? FileManager.default.removeItem(at: staged)
                self.isExporting = false
            }
            guard isCurrent() else { self.reportExportChanged(); return }
            guard success, let data = try? Data(contentsOf: staged), let pdf = PDFDocument(data: data),
                  let operation = pdf.printOperation(for: Self.makePrintInfo(pageSize: pageSize, savingTo: nil),
                                                     scalingMode: .pageScaleNone, autoRotate: false) else {
                self.reportExportFailure()
                return
            }
            guard window.attachedSheet == nil else { return }
            self.preparePrint(operation)
            operation.runModal(for: window, delegate: nil, didRun: nil, contextInfo: nil)
        }
    }
}
