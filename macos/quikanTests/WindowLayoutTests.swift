import SwiftUI
import WebKit
import XCTest
@testable import Quikan

@MainActor
final class WindowLayoutTests: XCTestCase {
    func testFontSizeControlsShareOneToolbarItem() throws {
        let window = NSWindow(contentViewController: NSHostingController(
            rootView: ContentView(restoresLastOpened: false)
        ))
        window.isReleasedWhenClosed = false
        window.setContentSize(NSSize(width: 1050, height: 690))
        window.orderFront(nil)
        defer { window.close() }

        // SwiftUI hosts the buttons in nested AppKit views. They need not be
        // direct accessibility children of the toolbar item's hosting view.
        func fontItem(in candidate: NSWindow) -> NSToolbarItem? {
            candidate.toolbar?.items.first {
                $0.itemIdentifier.rawValue == "quikan.fontSize"
                    || ($0.label == String(localized: "Decrease Font Size")
                        && self.buttons(in: $0.view).count == 3)
            }
        }
        let item = try waitFor { fontItem(in: window) }
        XCTAssertLessThanOrEqual(try XCTUnwrap(item.view).frame.width, 84)

        let settings = DocumentSession.defaults
        let key = RenderViewModel.fontSizeKey
        let prior = settings.object(forKey: key)
        defer { settings.set(prior, forKey: key) }

        func checkActions(in item: NSToolbarItem) throws {
            let controls = self.buttons(in: item.view)
            XCTAssertEqual(controls.count, 3)
            guard controls.count == 3 else { return }
            // Verify the effects of each native control. SwiftUI's internal
            // buttons may return false after dispatching the accessibility action.
            _ = controls[1].accessibilityPerformPress()
            XCTAssertEqual(settings.double(forKey: key), 16)
            _ = controls[0].accessibilityPerformPress()
            XCTAssertEqual(settings.double(forKey: key), 14)
            _ = controls[2].accessibilityPerformPress()
            XCTAssertEqual(settings.double(forKey: key), 16)
        }

        try checkActions(in: item)
        #if compiler(>=6.2) // An app built with Xcode 16 has no glass.
        guard #available(macOS 26, *) else { return }
        // The app's own WindowGroup window too: SwiftUI orders its toolbar differently.
        let appWindow = try waitFor { NSApp.windows.first { $0 !== window && $0.isVisible && fontItem(in: $0) != nil } }
        for candidate in [window, appWindow] {
            let font = try waitFor { fontItem(in: candidate) }
            let editor = try waitFor {
                candidate.toolbar?.items.first { $0.label == String(localized: "Editor") }?.view
            }
            let glass = try waitFor { self.glass(around: editor) }
            XCTAssertFalse(try XCTUnwrap(font.view).isDescendant(of: glass), "Editor and font size share one capsule")
        }
        try checkActions(in: try XCTUnwrap(fontItem(in: appWindow)))
        #endif
    }

    private func buttons(in view: NSView?) -> [NSButton] {
        guard let view else { return [] }
        if let button = view as? NSButton { return [button] }
        return view.subviews.flatMap { buttons(in: $0) }
    }

    #if compiler(>=6.2)
    @available(macOS 26, *)
    private func glass(around view: NSView) -> NSView? {
        sequence(first: view, next: \.superview).first { $0 is NSGlassEffectView }
    }
    #endif

    // Only the Settings scene supplies the real toolbar inset, which can be fractional.
    private struct SettingsLauncher: View {
        @Environment(\.openSettings) var openSettings
        var body: some View {
            Color.clear.onAppear { openSettings() }
        }
    }

    func testAppearanceSettingsScrollToTheLastControlOnShortDisplays() throws {
        let defaults = try makeDefaults()
        defaults.set("appearance", forKey: "settingsTab")
        let view = NSHostingView(rootView: PreferencesView().defaultAppStorage(defaults))
        let window = NSWindow(contentViewController: NSViewController())
        window.isReleasedWhenClosed = false
        window.contentView = view
        window.setContentSize(view.fittingSize)
        window.orderFront(nil)
        defer { window.close() }
        let scroll = try waitFor { self.scrollView(in: view) }
        let document = try XCTUnwrap(scroll.documentView)
        window.layoutIfNeeded()
        XCTAssertGreaterThan(document.frame.height, 0)
        XCTAssertLessThanOrEqual(scroll.contentSize.height, 521)
        document.scrollToVisible(NSRect(x: 0, y: document.frame.height - 1, width: 1, height: 1))
        XCTAssertGreaterThanOrEqual(document.visibleRect.maxY + 1, document.frame.height)
    }

    func testMarkdownSettingsFitBelowToolbar() throws {
        let defaults = UserDefaults.standard
        let saved = defaults.volatileDomain(forName: UserDefaults.argumentDomain)
        defer { defaults.setVolatileDomain(saved, forName: UserDefaults.argumentDomain) }
        var args = saved
        args["settingsTab"] = "markdown"
        defaults.setVolatileDomain(args, forName: UserDefaults.argumentDomain)

        let host = NSWindow(contentViewController: NSHostingController(rootView: SettingsLauncher()))
        host.isReleasedWhenClosed = false
        host.orderFront(nil)
        defer { host.close() }
        let window = try waitFor { NSApp.windows.first { $0.isVisible && $0.toolbarStyle == .preference } }
        defer { window.close() }
        XCTAssertEqual(window.title, String(localized: "Markdown & Export"))
        window.layoutIfNeeded()
        let content = try XCTUnwrap(window.contentView)
        let scroll = try XCTUnwrap(scrollView(in: content))
        let document = try XCTUnwrap(scroll.documentView)
        XCTAssertGreaterThan(document.frame.height, 0)
        let insets = scroll.contentInsets
        // The fractional inset can leave the room a part of a point short.
        XCTAssertLessThan(document.frame.height, scroll.contentSize.height - insets.top - insets.bottom + 1)
    }

    private func scrollView(in view: NSView) -> NSScrollView? {
        if let scroll = view as? NSScrollView { return scroll }
        return view.subviews.lazy.compactMap { self.scrollView(in: $0) }.first
    }

    private func waitFor<T>(_ value: () -> T?) throws -> T {
        let deadline = Date().addingTimeInterval(3)
        while value() == nil && Date() < deadline {
            RunLoop.main.run(until: Date().addingTimeInterval(0.02))
        }
        return try XCTUnwrap(value())
    }
}

@MainActor
final class DigitKeyNavigatorTests: XCTestCase {
    private func digit(in window: NSWindow) throws -> NSEvent {
        try XCTUnwrap(NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0, windowNumber: window.windowNumber,
            context: nil, characters: "1", charactersIgnoringModifiers: "1", isARepeat: false, keyCode: 18))
    }

    private func makeWindow() -> NSWindow {
        let window = NSWindow(
            contentRect: NSRect(x: 80, y: 80, width: 400, height: 300),
            styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        return window
    }

    func testDigitsJumpOnlyToHeadingsWithinTheConfiguredDepth() throws {
        let previous = DocumentSession.defaults
        DocumentSession.defaults = try makeDefaults()
        defer { DocumentSession.defaults = previous }
        let window = makeWindow()
        let sidebar = SidebarViewModel()
        sidebar.tocItems = [
            TOCItem(level: 3, title: "Detail", anchor: "detail"),
            TOCItem(level: 1, title: "Chapter", anchor: "chapter")
        ]
        let renderer = RenderViewModel(settings: DocumentSession.defaults)
        let bridge = RecordingRendererBridge()
        renderer.bridge = bridge
        renderer.rendererDidLoad()
        DigitKeyNavigator.shared.activate(window: window, sidebarVM: sidebar, renderVM: renderer) { true }
        defer { DigitKeyNavigator.shared.deactivate(window: window) }
        XCTAssertNil(DigitKeyNavigator.shared.handle(try digit(in: window), keyWindow: window))
        XCTAssertEqual(bridge.commands.last, .scrollToAnchor("detail"))
        DocumentSession.defaults.set(2, forKey: "outlineMaxLevel")
        XCTAssertNil(DigitKeyNavigator.shared.handle(try digit(in: window), keyWindow: window))
        XCTAssertEqual(bridge.commands.last, .scrollToAnchor("chapter"))
    }

    func test_digitsPassThroughWhenTheSidebarIsHidden() throws {
        let window = makeWindow()
        let sidebarVM = SidebarViewModel()
        let renderVM = RenderViewModel()
        var visible = true
        DigitKeyNavigator.shared.activate(window: window, sidebarVM: sidebarVM, renderVM: renderVM) { visible }
        defer { DigitKeyNavigator.shared.deactivate(window: window) }

        XCTAssertNil(DigitKeyNavigator.shared.handle(try digit(in: window), keyWindow: window))
        visible = false
        XCTAssertNotNil(DigitKeyNavigator.shared.handle(try digit(in: window), keyWindow: window))
    }

    func test_digitsGoToAFocusedInputInThePreview() async throws {
        let window = makeWindow()
        let web = WKWebView(frame: NSRect(x: 0, y: 0, width: 400, height: 300))
        window.contentView = web
        window.makeKeyAndOrderFront(nil)
        defer { window.close() }
        window.makeFirstResponder(web)
        web.loadHTMLString("<input id=box>", baseURL: nil)
        DigitKeyNavigator.shared.activate(window: window, sidebarVM: SidebarViewModel(), renderVM: RenderViewModel()) { true }
        defer { DigitKeyNavigator.shared.deactivate(window: window) }
        for _ in 0..<100 where web.isLoading { try await Task.sleep(for: .milliseconds(50)) }
        XCTAssertNil(DigitKeyNavigator.shared.handle(try digit(in: window), keyWindow: window))

        _ = try await web.callAsyncJavaScript("document.getElementById('box').focus();", contentWorld: .page)
        try await Task.sleep(for: .seconds(1))

        XCTAssertNotNil(DigitKeyNavigator.shared.handle(try digit(in: window), keyWindow: window))
    }
}
