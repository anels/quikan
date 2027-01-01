import AppKit
import WebKit
import XCTest
@testable import Quikan

final class DocumentWindowRegistryTests: XCTestCase {
    func test_registeredWindowFoundBySameURL() {
        let registry = DocumentWindowRegistry()
        let window = NSWindow()
        let url = URL(fileURLWithPath: "/tmp/a.md")
        registry.register(window: window, url: url)
        XCTAssertTrue(registry.window(for: url) === window)
    }

    func test_unregisteredURLReturnsNil() {
        let registry = DocumentWindowRegistry()
        registry.register(window: NSWindow(), url: URL(fileURLWithPath: "/tmp/a.md"))
        XCTAssertNil(registry.window(for: URL(fileURLWithPath: "/tmp/b.md")))
    }

    func test_pathSpellingVariantsTreatedAsSameFile() {
        let registry = DocumentWindowRegistry()
        let window = NSWindow()
        registry.register(window: window, url: URL(fileURLWithPath: "/tmp/a.md"))
        XCTAssertTrue(registry.window(for: URL(fileURLWithPath: "/tmp/sub/../a.md")) === window)
    }

    func test_switchedWindowNotFoundByOldURL() {
        let registry = DocumentWindowRegistry()
        let window = NSWindow()
        let old = URL(fileURLWithPath: "/tmp/a.md")
        let new = URL(fileURLWithPath: "/tmp/b.md")
        registry.register(window: window, url: old)
        registry.register(window: window, url: new)
        XCTAssertNil(registry.window(for: old))
        XCTAssertTrue(registry.window(for: new) === window)
    }

    func test_nilURLRegistrationClearsRecord() {
        let registry = DocumentWindowRegistry()
        let window = NSWindow()
        let url = URL(fileURLWithPath: "/tmp/a.md")
        registry.register(window: window, url: url)
        registry.register(window: window, url: nil)
        XCTAssertNil(registry.window(for: url))
    }
}

extension DocumentWindowRegistryTests {
    func test_urlProviderRegistrationMatchesLatestURL() {
        let registry = DocumentWindowRegistry()
        let window = NSWindow()
        var current: URL? = URL(fileURLWithPath: "/tmp/a.md")
        registry.register(window: window) { current }
        XCTAssertTrue(registry.window(for: URL(fileURLWithPath: "/tmp/a.md")) === window)
        current = URL(fileURLWithPath: "/tmp/b.md")
        XCTAssertNil(registry.window(for: URL(fileURLWithPath: "/tmp/a.md")))
        XCTAssertTrue(registry.window(for: URL(fileURLWithPath: "/tmp/b.md")) === window)
        current = nil
        XCTAssertNil(registry.window(for: URL(fileURLWithPath: "/tmp/b.md")))
    }
}

/// Opening a link to a heading in a document that already has a window.
@MainActor
final class OpenDocumentFragmentTests: XCTestCase {
    private static let delegate = AppDelegate()

    func test_failedDocumentOpenPresentsAnErrorWithoutCreatingATab() async throws {
        let folder = try makeTemporaryDirectory()
        let sourceURL = try makeFile("source.md", in: folder, content: "# Source")
        Self.delegate.application(NSApp, open: [sourceURL])
        let source = try XCTUnwrap(DocumentWindowRegistry.shared.window(for: sourceURL))
        defer { source.close() }
        let originalTabs = source.tabbedWindows ?? []
        let invalid = folder.appendingPathComponent("invalid.md")
        try Data([0xFF, 0xFF]).write(to: invalid)

        for url in [folder.appendingPathComponent("missing.md"), invalid] {
            source.makeKeyAndOrderFront(nil)
            let before = NSApp.windows.filter { DocumentWindowRegistry.shared.contains($0) }
            Self.delegate.application(NSApp, open: [url])
            XCTAssertNil(DocumentWindowRegistry.shared.window(for: url))
            XCTAssertEqual(source.tabbedWindows ?? [], originalTabs)
            XCTAssertEqual(Set(NSApp.windows.filter { DocumentWindowRegistry.shared.contains($0) }), Set(before))
            let alert = try XCTUnwrap(source.attachedSheet)
            source.endSheet(alert)
            for _ in 0..<50 where source.attachedSheet != nil { try await Task.sleep(for: .milliseconds(10)) }
        }
    }

    func test_normalizationOnlyFileChangeUpdatesThePreview() async throws {
        let folder = try makeTemporaryDirectory()
        let url = try makeFile("doc.md", in: folder, content: "caf\u{E9}")
        Self.delegate.application(NSApp, open: [url])
        let window = try XCTUnwrap(DocumentWindowRegistry.shared.window(for: url))
        defer { window.close() }

        func find(_ view: NSView?) -> WKWebView? {
            guard let view else { return nil }
            return view as? WKWebView ?? view.subviews.lazy.compactMap { find($0) }.first
        }
        func showsText(ofLength expected: Int) async throws -> Bool {
            for _ in 0..<100 {
                if let view = find(window.contentView),
                   let length = try? await view.callAsyncJavaScript(
                       "return document.getElementById('content').textContent.trim().length", contentWorld: .page
                   ) as? NSNumber, length.intValue == expected {
                    return true
                }
                try await Task.sleep(for: .milliseconds(30))
            }
            return false
        }
        let initial = try await showsText(ofLength: 4)
        XCTAssertTrue(initial)
        try "cafe\u{301}".write(to: url, atomically: true, encoding: .utf8)
        let reloaded = try await showsText(ofLength: 5)
        XCTAssertTrue(reloaded)
    }

    func test_fragmentOfAnOpenDocument_scrollsItsWindow() async throws {
        let url = try makeTemporaryDirectory().appendingPathComponent("doc.md")
        try (0..<120).map { "## Section \($0)\n\nParagraph text.\n" }.joined(separator: "\n")
            .write(to: url, atomically: true, encoding: .utf8)

        Self.delegate.application(NSApp, open: [url])
        var window: NSWindow?
        var web: WKWebView?
        func find(_ view: NSView?) -> WKWebView? {
            guard let view else { return nil }
            return view as? WKWebView ?? view.subviews.lazy.compactMap { find($0) }.first
        }
        func number(_ script: String) async -> Double {
            guard let web else { return -1 }
            let value = try? await web.callAsyncJavaScript("return \(script);", contentWorld: .page)
            return (value as? NSNumber)?.doubleValue ?? -1
        }
        func waitUntil(_ condition: () async -> Bool) async throws {
            for _ in 0..<200 {
                if await condition() { return }
                try await Task.sleep(for: .milliseconds(50))
            }
            XCTFail("timed out")
        }
        try await waitUntil {
            window = DocumentWindowRegistry.shared.window(for: url)
            web = find(window?.contentView)
            return await number("document.getElementById('section-90') ? 1 : 0") == 1
        }
        addTeardownBlock { @MainActor in window?.close() }
        try await Task.sleep(for: .milliseconds(500))
        let before = await number("scrollY")

        var link = try XCTUnwrap(URLComponents(url: url, resolvingAgainstBaseURL: false))
        link.fragment = "section-90"
        Self.delegate.application(NSApp, open: [try XCTUnwrap(link.url)])

        try await waitUntil { await number("scrollY") > before + 100 }
        let session = try XCTUnwrap(DocumentSession.session(showing: url))
        try await waitUntil { session.commandState.canGoBack }
        session.perform(.back)
        try await waitUntil { await abs(number("scrollY") - before) < 2 }
        try await waitUntil { session.commandState.canGoForward }
        session.perform(.forward)
        try await waitUntil { await number("scrollY") > before + 100 }
    }
}

/// Menu commands are handled by the key document window; without one the app must.
@MainActor
final class NoKeyWindowMenuCommandTests: XCTestCase {
    func test_newWithNoKeyDocumentWindow_opensOne() async throws {
        func documentWindows() -> [NSWindow] {
            NSApp.windows.filter { $0.isVisible && DocumentWindowRegistry.shared.contains($0) }
        }
        // A window of no document kind is key, as when Settings is in front.
        let other = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 100, height: 100),
                             styleMask: [.titled], backing: .buffered, defer: false)
        other.isReleasedWhenClosed = false
        other.makeKeyAndOrderFront(nil)
        defer { other.close() }
        let before = documentWindows()
        // The test host registers no observers at launch.
        let delegate = AppDelegate()
        delegate.registerCommandObserver()
        defer { NotificationCenter.default.removeObserver(delegate) }

        DocumentSession.send(.new)
        for _ in 0..<100 where documentWindows().count == before.count {
            try await Task.sleep(for: .milliseconds(50))
        }

        let opened = documentWindows().filter { !before.contains($0) }
        XCTAssertEqual(opened.count, 1)
        opened.forEach { $0.close() }
    }
}
