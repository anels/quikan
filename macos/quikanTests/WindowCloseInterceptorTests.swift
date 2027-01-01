import AppKit
import Combine
import XCTest
@testable import Quikan

@MainActor
final class WindowCloseInterceptorTests: XCTestCase {
    private var defaults: UserDefaults!

    override func setUp() async throws {
        try await super.setUp()
        defaults = try makeDefaults()
    }

    /// No file is loaded (fileURL nil), so closing never touches OpenDocumentStore.
    private func makeCoordinator() -> WindowCloseInterceptor.Coordinator {
        let documentVM = DocumentViewModel(openDocumentStore: OpenDocumentStore(defaults: defaults), settings: defaults)
        return WindowCloseInterceptor.Coordinator(documentVM: documentVM)
    }

    func test_windowWillClose_removesWindowFromRegistry() {
        let coordinator = makeCoordinator()
        let window = NSWindow()
        window.isReleasedWhenClosed = false
        let url = URL(fileURLWithPath: "/tmp/WindowCloseInterceptorTests-\(UUID().uuidString).md")
        DocumentWindowRegistry.shared.register(window: window, url: url)
        defer { DocumentWindowRegistry.shared.register(window: window, url: nil) }

        coordinator.windowWillClose(Notification(name: NSWindow.willCloseNotification, object: window))

        XCTAssertNil(DocumentWindowRegistry.shared.window(for: url))
        XCTAssertFalse(DocumentWindowRegistry.shared.contains(window))
        XCTAssertTrue(coordinator.didClose)
    }

    /// updateNSView hands the same window over on every update; only a real
    /// change may invalidate the view that just set it.
    func test_session_reportsOnlyAChangedWindow() {
        let session = DocumentSession()
        var changes = 0
        let subscription = session.objectWillChange.sink { _ in changes += 1 }
        defer { subscription.cancel() }
        let first = NSWindow()
        first.isReleasedWhenClosed = false
        let second = NSWindow()
        second.isReleasedWhenClosed = false

        session.window = first
        session.window = first
        XCTAssertEqual(changes, 1)

        session.window = second
        XCTAssertEqual(changes, 2)

        session.window = nil
        XCTAssertEqual(changes, 3)
    }

    func test_windowWillClose_keepsOtherWindowsRegistered() {
        let coordinator = makeCoordinator()
        let closing = NSWindow()
        closing.isReleasedWhenClosed = false
        let other = NSWindow()
        other.isReleasedWhenClosed = false
        let otherURL = URL(fileURLWithPath: "/tmp/WindowCloseInterceptorTests-\(UUID().uuidString).md")
        DocumentWindowRegistry.shared.register(window: closing, url: URL(fileURLWithPath: "/tmp/closing.md"))
        DocumentWindowRegistry.shared.register(window: other, url: otherURL)
        defer {
            DocumentWindowRegistry.shared.register(window: closing, url: nil)
            DocumentWindowRegistry.shared.register(window: other, url: nil)
        }

        coordinator.windowWillClose(Notification(name: NSWindow.willCloseNotification, object: closing))

        XCTAssertTrue(DocumentWindowRegistry.shared.window(for: otherURL) === other)
    }
}
