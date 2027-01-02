import AppKit
import Combine
import SwiftUI

/// What the menu bar, the palette and the toolbar can ask of a document window.
enum DocumentCommand: Equatable {
    case new
    case open
    case openRecent(URL)
    case openFolder
    case openRecentFolder(URL)
    case closeFolder
    case findInFolder
    case openQuickly
    case reload
    case save
    case saveAs
    case duplicate
    case rename
    case move
    case toggleEditor
    case toggleSidebar
    case showPalette
    case back
    case forward
    case nextSection
    case previousSection
    case increaseFontSize
    case decreaseFontSize
    case resetFontSize
    case find
    case findAndReplace
    case findNext
    case findPrevious
    case insertLink
    case export(ExportKind)
    /// nil restores the settings' theme.
    case selectTheme(MarkdownTheme?)
}

enum OpenMode: String {
    case reading, editor, last

    static func opensEditor(in defaults: UserDefaults) -> Bool {
        switch OpenMode(rawValue: defaults.string(forKey: "openMode") ?? "") ?? .last {
        case .reading: false
        case .editor: true
        case .last: defaults.bool(forKey: "isEditorMode")
        }
    }
}

struct SearchBarState {
    var isVisible = false
    var text = ""
    var replaceText = ""
    var target: SearchTarget = .preview
    /// How many times ⌘F was pressed; used to put the input back into the field when pressed again while open.
    var focusRequest = 0
}

/// One document window: its view models, what it shows beside the document, and
/// the commands that act on them.
@MainActor
final class DocumentSession: ObservableObject {
    /// Where a window's settings are kept. Tests put a suite of their own here.
    static var defaults = UserDefaults.standard

    let document = DocumentViewModel(settings: DocumentSession.defaults)
    let sidebar = SidebarViewModel()
    let folder = FolderViewModel()
    let folderSearch = FolderSearch()
    let renderer = RenderViewModel(settings: DocumentSession.defaults)
    let exporter = ExportViewModel()
    let editorSearch = EditorSearchController()

    /// Editor mode is per-window state. Making a new document must not change
    /// how other windows display. Only the last switched state is saved, as
    /// the initial value for the next window.
    @Published private(set) var isEditorMode = OpenMode.opensEditor(in: DocumentSession.defaults) {
        didSet {
            if !isEditorMode, search.target == .editor { search.target = .preview }
        }
    }
    @Published var search = SearchBarState()
    @Published var appearancePreview: AppearanceSnapshot? {
        didSet {
            if appearancePreview == nil {
                comparingWidth = false
                sidebarDuringAdjustment = false
            }
        }
    }
    @Published var comparingWidth = false
    @Published private var sidebarDuringAdjustment = false

    /// Settings is key when the user asks to adjust the front document.
    static var frontDocument: DocumentSession? {
        let documents = onScreen.filter { $0.document.hasDocument }
        for window in NSApp.orderedWindows where window.isVisible {
            if let session = documents.first(where: { $0.window === window }) { return session }
        }
        return nil
    }

    enum Palette { case commands, files }

    /// The list over the window, if one is open.
    @Published var palette: Palette? {
        didSet {
            if oldValue == nil, palette != nil {
                let responder = window?.firstResponder
                // A text field types through a text view that the whole window shares.
                let field = (responder as? NSTextView).flatMap { $0.isFieldEditor ? $0.delegate as? NSView : nil }
                focusBeforePalette = field ?? responder as? NSView
            } else if oldValue != nil, palette == nil {
                // Before the chosen command runs: it can act on the focus, or move it.
                if let view = focusBeforePalette, view.window === window { window?.makeFirstResponder(view) }
                focusBeforePalette = nil
            }
        }
    }
    private weak var focusBeforePalette: NSView?
    @Published var windowWidth: CGFloat = 0
    @Published private var sidebarVisibility = SidebarVisibility()
    @Published var sidebarTab = SidebarTab.outline
    /// Where the document is in the folder.
    @Published private(set) var pathInFolder: String?

    /// Set once the content lands in its window.
    weak var window: NSWindow? {
        // The same window arrives on every view update; publishing it again
        // would invalidate the view that just set it.
        didSet {
            guard window !== oldValue else { return }
            objectWillChange.send()
            syncWindowAppearance()
            DigitKeyNavigator.shared.activate(window: window, sidebarVM: sidebar, renderVM: renderer) { [weak self] in
                self?.isOutlineVisible ?? false
            }
        }
    }

    private static let sessions = NSHashTable<DocumentSession>.weakObjects()
    private var changes: AnyCancellable?
    private var folderChanges: Set<AnyCancellable> = []

    init() {
        document.onFileOpened = { [weak self] in
            self?.isEditorMode = OpenMode.opensEditor(in: Self.defaults)
        }
        // The window's view draws from all of them.
        changes = Publishers.MergeMany(
            document.objectWillChange, sidebar.objectWillChange, renderer.objectWillChange,
            exporter.objectWillChange, editorSearch.objectWillChange, folder.objectWillChange
        ).sink { [weak self] _ in self?.objectWillChange.send() }
        folder.$index.sink { [weak self] in self?.folderSearch.use($0) }.store(in: &folderChanges)
        DocumentViewModel.didSave.sink { [weak self] url in
            self?.folderSearch.refreshAfterSave(url)
        }.store(in: &folderChanges)
        let places = Publishers.CombineLatest(document.$fileURL, folder.$index)
        places.sink { [weak self] url, index in
            let path = url.flatMap { index?.path(of: $0) }
            if self?.pathInFolder != path { self?.pathInFolder = path }
        }.store(in: &folderChanges)
        // Later than the change: the document has to be in the restore list
        // first, and a restored window sets the two one after the other.
        places.receive(on: DispatchQueue.main).sink { [weak self] _ in
            guard let self else { return }
            self.document.rememberFolder(self.folder.index?.root)
        }.store(in: &folderChanges)
        Self.sessions.add(self)
    }

    // MARK: - Commands

    /// The session in the key window. nil while a sheet, Settings or Help is key.
    private static var key: DocumentSession? {
        sessions.allObjects.first { $0.window?.isKeyWindow == true }
    }

    /// Runs a menu command in the key window. Without a document window there,
    /// AppDelegate opens what the command asks for.
    static func send(_ command: DocumentCommand) {
        if let key {
            key.perform(command)
        } else {
            NotificationCenter.default.post(name: .commandWithoutDocumentWindow, object: command)
        }
    }

    func perform(_ command: DocumentCommand) {
        switch command {
        case .new:
            if document.hasDocument {
                NotificationCenter.default.post(name: .openNewDocumentWindow, object: nil)
            } else {
                startNewDocument()
            }
        case .open: document.openFile()
        case .openRecent(let url): document.open(url: url)
        case .openFolder: if let url = Self.chooseFolder() { openFolder(url) }
        case .openRecentFolder(let url): openFolder(url)
        case .closeFolder: closeFolder()
        case .findInFolder: findInFolder()
        case .openQuickly: palette = .files
        case .reload: document.requestReload()
        case .save: listingNewName { document.save() }
        case .saveAs: if document.hasDocument { listingNewName { document.saveAs() } }
        case .duplicate: duplicate()
        case .rename: listingNewName { document.renameFile() }
        case .move: listingNewName { document.moveFile() }
        case .toggleEditor:
            isEditorMode.toggle()
            Self.defaults.set(isEditorMode, forKey: "isEditorMode")
        case .toggleSidebar: isSidebarVisible.toggle()
        case .showPalette: palette = .commands
        case .back: renderer.navigateHistory(backward: true)
        case .forward: renderer.navigateHistory(backward: false)
        case .nextSection: jumpHeading(1)
        case .previousSection: jumpHeading(-1)
        case .increaseFontSize: renderer.increaseFontSize()
        case .decreaseFontSize: renderer.decreaseFontSize()
        case .resetFontSize: renderer.resetFontSize()
        case .find: find()
        case .findAndReplace: findAndReplace()
        case .findNext: moveMatch(editorSearch.findNext, renderer.search.findNext)
        case .findPrevious: moveMatch(editorSearch.findPrevious, renderer.search.findPrevious)
        case .insertLink: insertLinkAtEditorCaret()
        case .export(let kind): exporter.export(kind, document: document, renderer: renderer)
        case .selectTheme(let theme):
            if let theme { renderer.setTheme(theme) } else { renderer.useSettingsTheme() }
        }
    }

    var commandState: CommandState {
        CommandState(
            hasDocument: document.hasDocument,
            hasFileURL: document.fileURL != nil,
            isReadOnly: document.isReadOnly,
            isEditorMode: isEditorMode,
            hasFolder: folder.index != nil,
            canGoBack: renderer.canGoBack,
            canGoForward: renderer.canGoForward
        )
    }

    // MARK: - Folder

    static func chooseFolder() -> URL? {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        return panel.runModal() == .OK ? panel.url : nil
    }

    /// A session can outlive its window for a while.
    private static var onScreen: [DocumentSession] {
        sessions.allObjects.filter { $0.window.map(DocumentWindowRegistry.shared.contains) ?? false }
    }

    /// The window that has this folder open.
    static func window(showing folder: URL) -> NSWindow? {
        let key = DocumentWindowRegistry.key(for: folder)
        return onScreen.first { session in
            session.folder.index.map { DocumentWindowRegistry.key(for: $0.root) == key } ?? false
        }?.window
    }

    /// Opening a folder is a request to see it. `reveals` is false for one that
    /// comes back with its document at launch.
    func openFolder(_ url: URL, reveals: Bool = true) {
        guard (try? url.resourceValues(forKeys: [.isDirectoryKey]))?.isDirectory == true else {
            // A recent one can be gone. The folder that is open stays.
            folder.errorMessage = CocoaError(.fileNoSuchFile).localizedDescription
            return
        }
        folder.open(url)
        sidebarTab = .files
        guard reveals else { return }
        isSidebarVisible = true
        RecentFolders.shared.note(url)
    }

    private func closeFolder() {
        folder.close()
        if palette == .files { palette = nil }
        sidebarTab = .outline
    }

    private func findInFolder() {
        guard folder.index != nil else { return }
        sidebarTab = .search
        isSidebarVisible = true
        folderSearch.wantsFocus = true
    }

    /// The session of the window that shows this file.
    static func session(showing url: URL) -> DocumentSession? {
        onScreen.first { $0.isShowing(url) }
    }

    /// Shows a file of the folder in this window, or in a tab of its own.
    /// `line`, from 1, is the one a search found.
    func openFromFolder(_ path: String, inNewTab: Bool = false, line: Int? = nil) {
        guard let url = folder.index?.url(for: path) else {
            // Deleted or moved since the list was read.
            folder.errorMessage = CocoaError(.fileNoSuchFile).localizedDescription
            folder.refresh()
            return
        }
        let existing = Self.session(showing: url)
        if inNewTab || (existing != nil && existing !== self) {
            existing?.showFolderNavigation(from: self)
            if line != nil { existing?.useFolderHit(folderSearch.query) }
            var info: [String: Any] = ["folderSource": self]
            info["line"] = line
            NotificationCenter.default.post(name: .openLocalDocument, object: url, userInfo: info)
        } else if isShowing(url) {
            if let line {
                useFolderHit(folderSearch.query)
                renderer.scrollToLine(line)
            }
        } else if document.replace(with: url) {
            if line != nil { useFolderHit(folderSearch.query) }
            renderer.startDocument(document.text, at: url, line: line)
        }
    }

    /// Seed Find only when a result was opened, never merely from typing in the sidebar.
    func useFolderHit(_ query: String) {
        guard !query.isEmpty else { return }
        search.target = .preview
        search.text = query
    }

    /// Keep the existing editor and its unsaved text. A different workspace belongs to that window.
    func showFolderNavigation(from source: DocumentSession) {
        guard source !== self, let index = source.folder.index else { return }
        if let current = folder.index {
            guard current == index else { return }
        } else {
            openFolder(index.root, reveals: false)
            guard folder.index != nil else { return }
        }
        for path in folder.expanded.symmetricDifference(source.folder.expanded) { folder.toggle(path) }
        folder.filter = source.folder.filter
        folderSearch.query = source.folderSearch.query
        sidebarTab = source.sidebarTab == .search ? .search : .files
        isSidebarVisible = true
    }

    private func isShowing(_ url: URL) -> Bool {
        document.unchangedTarget.map { DocumentWindowRegistry.key(for: $0) == DocumentWindowRegistry.key(for: url) } ?? false
    }

    /// A file that got a new name or place is in no list yet.
    private func listingNewName<Outcome>(_ change: () -> Outcome) {
        let before = document.fileURL
        _ = change()
        if document.fileURL != before { folder.refresh() }
    }

    func startNewDocument() {
        document.newDocument()
        isEditorMode = true
    }

    private func duplicate() {
        guard document.hasDocument else { return }
        NotificationCenter.default.post(
            name: .openNewDocumentWindow,
            object: nil,
            userInfo: ["duplicate": document.duplicate]
        )
    }

    /// ⌥↓ / ⌥↑. In editor mode the caret walks the headings in the source;
    /// otherwise the preview scrolls. Read-only files keep the preview jump.
    private func jumpHeading(_ direction: Int) {
        guard document.hasDocument else { return }
        if isEditorMode, let textView = editorSearch.textView, textView.isEditable {
            EditorHeadingNavigation.move(textView, direction: direction)
        } else {
            renderer.scrollHeading(direction)
        }
    }

    private func insertLinkAtEditorCaret() {
        guard let textView = editorSearch.textView, textView.isEditable else { return }
        EditorFormatting.apply(textView, MarkdownFormat.insertLink(text: textView.string, selectedRange: textView.selectedRange()))
    }

    // MARK: - Search

    private func find() {
        guard let window, document.hasDocument else { return }
        search.target = Self.findTarget(
            editorHasFocus: isEditorMode && editorSearch.isTextViewFirstResponder,
            searchFieldHasFocus: search.isVisible && window.firstResponder is NSTextView,
            current: search.target
        )
        showSearchBar()
    }

    func findInPreview(_ query: String) {
        guard document.hasDocument else { return }
        search.target = .preview
        search.text = query
        showSearchBar()
    }

    private func findAndReplace() {
        guard document.hasDocument else { return }
        // Replace is impossible outside editor mode, so behave like ⌘F
        guard isEditorMode else { return find() }
        search.target = .editor
        if editorSearch.isTextViewFirstResponder, let view = editorSearch.textView,
           view.isEditable, let range = Range(view.selectedRange(), in: view.string) {
            let selection = view.string[range]
            if !selection.allSatisfy(\.isWhitespace), !selection.contains(where: \.isNewline) {
                search.text = String(selection)
                // Pin this occurrence before the search field becomes first responder,
                // even when the same query was already open.
                editorSearch.search(search.text, selecting: true)
            }
        }
        showSearchBar()
    }

    private func showSearchBar() {
        withAnimation { search.isVisible = true }
        search.focusRequest += 1
    }

    private func moveMatch(_ inEditor: () -> Void, _ inPreview: () -> Void) {
        guard document.hasDocument, search.isVisible, !search.text.isEmpty else { return }
        switch search.target {
        case .editor: inEditor()
        case .preview: inPreview()
        }
    }

    /// ⌘F targets the editor when it has focus, otherwise the preview. Pressed
    /// again while the search field has focus, the target is kept.
    /// Checks the editor first. It is an NSTextView too, so it cannot be told apart from the search field's field editor.
    nonisolated static func findTarget(
        editorHasFocus: Bool, searchFieldHasFocus: Bool, current: SearchTarget
    ) -> SearchTarget {
        if editorHasFocus { return .editor }
        if searchFieldHasFocus { return current }
        return .preview
    }

    // MARK: - Window

    /// Whether the digit keys have headings to go to.
    var isOutlineVisible: Bool { isSidebarVisible && sidebarTab == .outline }

    var isSidebarVisible: Bool {
        get {
            if appearancePreview != nil { return sidebarDuringAdjustment }
            return sidebarVisibility.isVisible(
                hasContent: !sidebar.tocItems.isEmpty || folder.index != nil,
                editing: isEditorMode, width: windowWidth
            )
        }
        set {
            guard newValue != isSidebarVisible else { return }
            if appearancePreview != nil {
                sidebarDuringAdjustment = newValue
            } else {
                sidebarVisibility.setVisible(newValue, editing: isEditorMode)
            }
        }
    }

    /// Pins the window appearance to the theme on screen, so a dark theme in a
    /// light-appearance window does not get washed-out controls and an
    /// unreadable title. A theme that follows the system tracks it anyway.
    func syncWindowAppearance() {
        window?.appearance = NSAppearance(named: renderer.theme.isDark ? .darkAqua : .aqua)
    }
}

extension Notification.Name {
    /// object carries the DocumentCommand.
    static let commandWithoutDocumentWindow = Notification.Name("Quikan.commandWithoutDocumentWindow")
}
