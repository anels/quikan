import AppKit
import SwiftUI
import XCTest
@testable import Quikan

/// The key window's document state that disables the Save menu item (#37).
/// Test-host windows do not always become key, so key transitions are reproduced
/// through update's arguments without a window.
@MainActor
final class KeyDocumentStateTests: XCTestCase {
    func test_initial_isNotReadOnly() {
        XCTAssertFalse(KeyDocumentState().isReadOnly)
    }

    func test_keyWindowReadOnly_isReadOnly() {
        let sut = KeyDocumentState()

        sut.update(owner: NSObject(), isKey: true, isReadOnly: true)

        XCTAssertTrue(sut.isReadOnly)
    }

    func test_keyWindowWritable_isNotReadOnly() {
        let sut = KeyDocumentState()

        sut.update(owner: NSObject(), isKey: true, isReadOnly: false)

        XCTAssertFalse(sut.isReadOnly)
    }

    func test_nonKeyWindowReadOnly_isIgnored() {
        let sut = KeyDocumentState()
        let key = NSObject()
        sut.update(owner: key, isKey: true, isReadOnly: false)

        sut.update(owner: NSObject(), isKey: false, isReadOnly: true)

        XCTAssertFalse(sut.isReadOnly)
    }


    func test_switchToWritableWindow_becomesNotReadOnly() {
        let sut = KeyDocumentState()
        let readOnly = NSObject()
        let writable = NSObject()
        sut.update(owner: readOnly, isKey: true, isReadOnly: true)

        sut.update(owner: readOnly, isKey: false, isReadOnly: true)
        sut.update(owner: writable, isKey: true, isReadOnly: false)

        XCTAssertFalse(sut.isReadOnly)
    }

    func test_switchToReadOnlyWindow_becomesReadOnly() {
        let sut = KeyDocumentState()
        let writable = NSObject()
        let readOnly = NSObject()
        sut.update(owner: writable, isKey: true, isReadOnly: false)

        sut.update(owner: writable, isKey: false, isReadOnly: false)
        sut.update(owner: readOnly, isKey: true, isReadOnly: true)

        XCTAssertTrue(sut.isReadOnly)
    }

    /// A new window's became-key report arriving before the old window's lost-key report must not be overwritten
    func test_resignAfterOtherBecameKey_keepsNewValue() {
        let sut = KeyDocumentState()
        let old = NSObject()
        let new = NSObject()
        sut.update(owner: old, isKey: true, isReadOnly: false)

        sut.update(owner: new, isKey: true, isReadOnly: true)
        sut.update(owner: old, isKey: false, isReadOnly: false)

        XCTAssertTrue(sut.isReadOnly)
    }

    /// Moving from a read-only document to Help or Settings must not leave Save disabled
    func test_resignKeyWithoutOtherDocument_becomesNotReadOnly() {
        let sut = KeyDocumentState()
        let readOnly = NSObject()
        sut.update(owner: readOnly, isKey: true, isReadOnly: true)

        sut.update(owner: readOnly, isKey: false, isReadOnly: true)

        XCTAssertFalse(sut.isReadOnly)
    }


    func test_keyWindowBecomesReadOnly_updates() {
        let sut = KeyDocumentState()
        let owner = NSObject()
        sut.update(owner: owner, isKey: true, isReadOnly: false)

        sut.update(owner: owner, isKey: true, isReadOnly: true)
        XCTAssertTrue(sut.isReadOnly)

        sut.update(owner: owner, isKey: true, isReadOnly: false)
        XCTAssertFalse(sut.isReadOnly)
    }

    func test_backgroundWindowBecomesReadOnly_isIgnored() {
        let sut = KeyDocumentState()
        let key = NSObject()
        let background = NSObject()
        sut.update(owner: background, isKey: true, isReadOnly: false)
        sut.update(owner: background, isKey: false, isReadOnly: false)
        sut.update(owner: key, isKey: true, isReadOnly: false)

        sut.update(owner: background, isKey: false, isReadOnly: true)

        XCTAssertFalse(sut.isReadOnly)
    }

    /// Repeated update calls with the same value must not rebuild the menu
    func test_sameValue_doesNotPublish() {
        let sut = KeyDocumentState()
        let owner = NSObject()
        sut.update(owner: owner, isKey: true, isReadOnly: true)
        var published = 0
        let cancellable = sut.objectWillChange.sink { published += 1 }
        defer { cancellable.cancel() }

        sut.update(owner: owner, isKey: true, isReadOnly: true)
        sut.update(owner: NSObject(), isKey: false, isReadOnly: false)

        XCTAssertEqual(published, 0)
    }


    func test_closeKeyWindow_becomesNotReadOnly() {
        let sut = KeyDocumentState()
        let owner = NSObject()
        sut.update(owner: owner, isKey: true, isReadOnly: true)

        sut.windowClosed(owner: owner)

        XCTAssertFalse(sut.isReadOnly)
    }

    func test_closeBackgroundWindow_keepsKeyWindowValue() {
        let sut = KeyDocumentState()
        let key = NSObject()
        sut.update(owner: key, isKey: true, isReadOnly: true)

        sut.windowClosed(owner: NSObject())

        XCTAssertTrue(sut.isReadOnly)
    }

    /// The shared state returns through the window-close path
    /// (WindowCloseInterceptor). No file is loaded, so closing never touches
    /// OpenDocumentStore.
    func test_windowCloseInterceptor_windowWillClose_resetsSharedState() throws {
        let defaults = try makeDefaults()
        let documentVM = DocumentViewModel(openDocumentStore: OpenDocumentStore(defaults: defaults), settings: defaults)
        let coordinator = WindowCloseInterceptor.Coordinator(documentVM: documentVM)
        let window = NSWindow()
        window.isReleasedWhenClosed = false
        KeyDocumentState.shared.update(owner: documentVM, isKey: true, isReadOnly: true)
        XCTAssertTrue(KeyDocumentState.shared.isReadOnly)

        coordinator.windowWillClose(Notification(name: NSWindow.willCloseNotification, object: window))

        XCTAssertFalse(KeyDocumentState.shared.isReadOnly)
    }


    /// QuikanApp's Save menu item (⌘S) enables and disables with the shared
    /// state. SwiftUI rebuilds menu items when the menu opens, so drive
    /// NSMenuDelegate in the same order as opening before reading.
    func test_mainMenuSaveItem_followsSharedState() async throws {
        // Where the test host has the focus, as on CI, Save also needs a document in the front window.
        DocumentSession.defaults = try makeDefaults()
        addTeardownBlock { @MainActor in DocumentSession.defaults = .standard }
        let url = try makeFile("doc.md", in: makeTemporaryDirectory())
        let window = NSWindow(contentViewController: NSHostingController(
            rootView: ContentView(initialURL: url, restoresLastOpened: false)
        ))
        window.isReleasedWhenClosed = false
        window.makeKeyAndOrderFront(nil)
        addTeardownBlock { @MainActor in window.close() }
        try await waitUntil { DocumentWindowRegistry.shared.window(for: url) === window }
        // The window reports its own state on the next pass of the run loop; later it would undo the one set below.
        try await Task.sleep(for: .milliseconds(300))

        let owner = NSObject()
        defer { KeyDocumentState.shared.windowClosed(owner: owner) }
        try await waitForSaveMenuItem(isEnabled: true)

        KeyDocumentState.shared.update(owner: owner, isKey: true, isReadOnly: true)
        try await waitForSaveMenuItem(isEnabled: false)

        KeyDocumentState.shared.update(owner: owner, isKey: false, isReadOnly: true)
        try await waitForSaveMenuItem(isEnabled: true)
    }

    private func waitForSaveMenuItem(isEnabled: Bool, line: UInt = #line) async throws {
        for _ in 0..<200 {
            if try saveMenuItemIsEnabled() == isEnabled { return }
            try await Task.sleep(for: .milliseconds(25))
        }
        XCTFail("timed out", line: line)
    }

    private func saveMenuItemIsEnabled() throws -> Bool {
        let menu = try XCTUnwrap(saveMenuItem()?.menu, "no ⌘S item in the menu")
        menu.delegate?.menuNeedsUpdate?(menu)
        menu.delegate?.menuWillOpen?(menu)
        menu.update()
        menu.delegate?.menuDidClose?(menu)
        // A rebuild can swap the item out, so find it again before reading
        return try XCTUnwrap(saveMenuItem()).isEnabled
    }

    private func saveMenuItem() -> NSMenuItem? {
        for top in NSApp.mainMenu?.items ?? [] {
            for item in top.submenu?.items ?? []
                where item.keyEquivalent == "s" && item.keyEquivalentModifierMask == [.command] {
                return item
            }
        }
        return nil
    }
}
