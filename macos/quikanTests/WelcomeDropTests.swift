import SwiftUI
import UniformTypeIdentifiers
import XCTest
@testable import Quikan

@MainActor
final class WelcomeDropTests: XCTestCase {
    private var folders: [String] = []
    /// The file that the welcome window itself shows after the drop.
    private var openedHere: String?
    private var errorHere: String?

    /// Drops the files on a welcome window, as Finder does, and returns the names
    /// that were sent to other windows. Waits for `count` answers in all.
    private func drop(
        _ urls: [URL], beside text: String? = nil, expecting count: Int
    ) async throws -> Set<String> {
        let window = NSWindow(contentRect: NSRect(x: 60, y: 60, width: 600, height: 400),
                              styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        var opened: Set<String> = []
        folders = []
        openedHere = nil
        let defaults = try makeDefaults()
        let document = DocumentViewModel(
            openDocumentStore: OpenDocumentStore(defaults: defaults), settings: defaults
        )
        // The app delegate does not open windows for this in the test host.
        let observer = NotificationCenter.default.publisher(for: .openDocumentInWindow)
            .sink { opened.insert(($0.object as? URL)?.lastPathComponent ?? "?") }
        defer { observer.cancel() }
        window.contentView = NSHostingView(rootView: WelcomeView(
            documentVM: document, onNewFile: {},
            onFolder: { [weak self] in self?.folders.append($0.lastPathComponent) }
        ))
        window.orderFront(nil)
        defer { window.close() }
        try await waitUntil { self.dropTarget(in: window.contentView) != nil }
        let target = try XCTUnwrap(dropTarget(in: window.contentView), "nothing takes drops")
        let drag = FileDrag(urls, beside: text, window: window)
        defer { drag.draggingPasteboard.releaseGlobally() }
        // The drop's place takes it once it is laid out.
        try await waitUntil { target.draggingEntered(drag) != [] }
        perform(drag, on: target)
        try await waitUntil { opened.count + self.folders.count + (document.hasDocument ? 1 : 0) >= count }
        // A second drop that must open: what the first one must not open has had its time by then.
        // A folder that is not first gets its own window, so this one stays as it is.
        let control = try makeTemporaryDirectory()
        let controlDrag = try FileDrag(files("control.png") + [control], window: window)
        defer { controlDrag.draggingPasteboard.releaseGlobally() }
        _ = target.draggingEntered(controlDrag)
        perform(controlDrag, on: target)
        try await waitUntil { opened.contains(control.lastPathComponent) }
        openedHere = document.fileURL?.lastPathComponent
        errorHere = document.errorMessage
        return opened.subtracting([control.lastPathComponent])
    }

    private func perform(_ drag: FileDrag, on target: NSView) {
        _ = target.draggingUpdated(drag)
        if target.prepareForDragOperation(drag), target.performDragOperation(drag) {
            target.concludeDragOperation(drag)
        }
    }

    private func dropTarget(in view: NSView?) -> NSView? {
        guard let view else { return nil }
        if !view.registeredDraggedTypes.isEmpty { return view }
        return view.subviews.lazy.compactMap { self.dropTarget(in: $0) }.first
    }

    private func files(_ names: String...) throws -> [URL] {
        let folder = try makeTemporaryDirectory()
        return try names.map { name in
            let url = folder.appendingPathComponent(name)
            try Data("x".utf8).write(to: url)
            return url
        }
    }

    func test_droppedMarkdownAndTextFiles_open() async throws {
        let dropped = try files("notes.md", "LONG.markdown", "plain.txt")
        let link = dropped[0].deletingLastPathComponent().appendingPathComponent("link.md")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: dropped[0])
        let opened = try await drop(dropped + [link], expecting: 4)
        XCTAssertEqual(openedHere, "notes.md")
        XCTAssertEqual(opened, ["LONG.markdown", "plain.txt", "link.md"])
    }

    func test_mixedDrop_opensOnlyWhatTheAppReads() async throws {
        let opened = try await drop(files("photo.png", "notes.md", "archive.zip"), expecting: 1)
        XCTAssertEqual(openedHere, "notes.md")
        XCTAssertEqual(opened, [])
    }

    func test_folderAndFilesDroppedTogether_shareTheWindow() async throws {
        let folder = try makeTemporaryDirectory()
        let opened = try await drop([folder] + files("notes.md", "plain.txt"), expecting: 3)
        XCTAssertEqual(folders, [folder.lastPathComponent])
        XCTAssertEqual(openedHere, "notes.md")
        XCTAssertEqual(opened, ["plain.txt"])
    }

    func test_droppedFolder_opensInTheWindow() async throws {
        let folder = try makeTemporaryDirectory()
        let opened = try await drop([folder], expecting: 1)
        XCTAssertEqual(opened, [])
        XCTAssertEqual(folders, [folder.lastPathComponent])
    }

    func test_foldersDroppedTogether_allOpen() async throws {
        let dropped = try [makeTemporaryDirectory(), makeTemporaryDirectory()]
        let opened = try await drop(dropped, expecting: 2)
        XCTAssertEqual(folders, [dropped[0].lastPathComponent])
        XCTAssertEqual(opened, [dropped[1].lastPathComponent])
    }

    func test_folderDroppedAfterAFile_getsItsOwnWindow() async throws {
        let folder = try makeTemporaryDirectory()
        let opened = try await drop(files("notes.md") + [folder], expecting: 2)
        XCTAssertEqual(folders, [])
        XCTAssertEqual(openedHere, "notes.md")
        XCTAssertEqual(opened, [folder.lastPathComponent])
    }

    func test_itemsDroppedBesideText_open() async throws {
        let folder = try makeTemporaryDirectory()
        let opened = try await drop([folder] + files("notes.md"), beside: "some text", expecting: 2)
        XCTAssertEqual(folders, [folder.lastPathComponent])
        XCTAssertEqual(openedHere, "notes.md")
        XCTAssertEqual(opened, [])
    }

    func test_firstFileThatFails_keepsItsErrorAndTheNextGetsAWindow() async throws {
        let dropped = try files("broken.md", "notes.md")
        try Data([0xC3, 0x28, 0xA0, 0xA1]).write(to: dropped[0])
        let opened = try await drop(dropped, expecting: 1)
        XCTAssertNil(openedHere)
        XCTAssertNotNil(errorHere)
        XCTAssertEqual(opened, ["notes.md"])
    }

    func test_droppedFiles_waitForAllAnswersAndKeepTheirOrder() {
        let first = URL(fileURLWithPath: "/first.md"), last = URL(fileURLWithPath: "/last")
        var calls: [[DroppedFiles.File]] = []
        let drop = DroppedFiles(count: 3) { calls.append($0) }
        drop.add(last, isFolder: true, at: 2)
        drop.add(nil, isFolder: false, at: 1)
        XCTAssertEqual(calls, [])
        drop.add(first, isFolder: false, at: 0)
        XCTAssertEqual(calls, [[
            .init(url: first, isFolder: false, index: 0), .init(url: last, isFolder: true, index: 2),
        ]])
    }

    func test_dropWithNothingToRead_opensNothing() async throws {
        let opened = try await drop(files("photo.png"), expecting: 0)
        XCTAssertNil(openedHere)
        XCTAssertEqual(opened, [])
    }
}

private final class FileDrag: NSObject, NSDraggingInfo {
    let draggingPasteboard = NSPasteboard.withUniqueName()
    let draggingDestinationWindow: NSWindow?

    init(_ urls: [URL], beside text: String? = nil, window: NSWindow) {
        draggingDestinationWindow = window
        super.init()
        draggingPasteboard.clearContents()
        let texts: [NSPasteboardWriting] = text.map { [$0 as NSString] } ?? []
        draggingPasteboard.writeObjects(texts + urls.map { $0 as NSURL })
    }

    var draggingSourceOperationMask: NSDragOperation { [.copy, .generic, .link] }
    var draggingLocation: NSPoint { NSPoint(x: 300, y: 200) }
    var draggedImageLocation: NSPoint { draggingLocation }
    var draggedImage: NSImage? { nil }
    var draggingSource: Any? { nil }
    var draggingSequenceNumber: Int { 1 }
    var draggingFormation: NSDraggingFormation = .default
    var animatesToDestination = false
    var numberOfValidItemsForDrop = 1
    var springLoadingHighlight: NSSpringLoadingHighlight { .none }
    func slideDraggedImage(to _: NSPoint) {}
    func resetSpringLoading() {}
    func enumerateDraggingItems(
        options _: NSDraggingItemEnumerationOptions, for _: NSView?, classes: [AnyClass],
        searchOptions: [NSPasteboard.ReadingOptionKey: Any],
        using block: @escaping (NSDraggingItem, Int, UnsafeMutablePointer<ObjCBool>) -> Void
    ) {
        var stop = ObjCBool(false)
        let objects = draggingPasteboard.readObjects(forClasses: classes, options: searchOptions) ?? []
        for (index, object) in objects.enumerated() where !stop.boolValue {
            guard let writer = object as? NSPasteboardWriting else { continue }
            block(NSDraggingItem(pasteboardWriter: writer), index, &stop)
        }
    }
}
