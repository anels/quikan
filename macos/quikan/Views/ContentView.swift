import AppKit
import SwiftUI
import UniformTypeIdentifiers

struct ContentView: View {
    var initialURL: URL?
    /// The line of it to show, from 1.
    var initialLine: Int?
    /// The folder to open, beside initialURL when that is given too.
    var initialFolder: URL?
    /// When true, opens as an empty new document at launch (for windows made by File > New).
    var startsAsNewDocument = false
    /// When false, does not restore the files from the last quit (for the welcome window after the last document closes).
    var restoresLastOpened = true
    /// What startsAsNewDocument starts with (for windows made by File > Duplicate).
    var original: DocumentViewModel.Duplicate?

    @State private var previewWidth: CGFloat = 0
    @StateObject private var session = DocumentSession()
    @Environment(\.openWindow) private var openWindow

    private var documentVM: DocumentViewModel { session.document }
    private var renderVM: RenderViewModel { session.renderer }
    private var isEditorMode: Bool { session.isEditorMode }

    // In parts, because Xcode 16 takes too long to type-check all of it as one expression.
    private var splitView: some View {
        NavigationSplitView(
            columnVisibility: Binding(
                get: { session.isSidebarVisible ? .all : .detailOnly },
                set: { session.isSidebarVisible = $0 != .detailOnly }
            ),
            sidebar: {
                DocumentSidebarView(session: session)
                    .frame(minWidth: 180, idealWidth: 240, maxWidth: 400)
            },
            detail: { detail }
        )
        .background {
            GeometryReader { geometry in
                Color.clear.onChange(of: geometry.size.width, initial: true) { _, width in
                    session.windowWidth = width
                }
            }
        }
        .background(WindowCloseInterceptor(session: session))
        .toolbar {
            MainToolbar(session: session)
        }
        // The unified toolbar draws a grey material strip behind the controls;
        // hiding it lets the window content's own background carry the chrome.
        .toolbarBackground(.hidden, for: .windowToolbar)
        .overlay(alignment: .topTrailing) {
            if session.comparingWidth {
                Button("Resume Adjustments") { session.comparingWidth = false }
                    .buttonStyle(.borderedProminent)
                    .padding()
            } else if session.exporter.isExporting {
                ProgressView().controlSize(.small).accessibilityLabel(Text("Export")).padding()
            }
        }
        .overlay {
            if let palette = session.palette {
                let dismiss = { session.palette = nil }
                PaletteOverlay(onDismiss: dismiss) {
                    switch palette {
                    case .commands:
                        CommandPaletteView(commands: paletteCommands, onDismiss: dismiss)
                    case .files:
                        QuickOpenView(folder: session.folder, onDismiss: dismiss) {
                            session.openFromFolder($0, inNewTab: $1)
                        }
                    }
                }
            }
        }
        .animation(.easeInOut(duration: 0.12), value: session.palette)
    }

    private var window: some View {
        splitView
            .onReceive(NotificationCenter.default.publisher(for: .scrollToAnchorInWindow)) { notification in
                guard notification.object as? NSWindow === session.window,
                      let anchor = notification.userInfo?["anchor"] as? String
                else { return }
                renderVM.scrollToAnchor(anchor)
            }
            .onDisappear {
                DigitKeyNavigator.shared.deactivate(window: session.window)
            }
            // Not onReceive(renderVM.$theme): @Published emits before the value
            // changes, which left the window one theme behind.
            .onChange(of: renderVM.theme) { session.syncWindowAppearance() }
            // Finder locks and permission changes never reach the file watcher, so re-check when the window comes to the front (all windows)
            .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
                documentVM.refreshReadOnly()
            }
            .background(DocumentWindowStateView(fileURL: documentVM.fileURL, isDirty: documentVM.isDirty))
            // The menus show the front window's state through these.
            .focusedSceneObject(documentVM)
            .focusedSceneObject(renderVM)
            .focusedSceneObject(session.folder)
            .modifier(KeyDocumentReporter(
                session: session,
                isReadOnly: documentVM.isReadOnly
            ))
    }

    var body: some View {
        window
            .navigationTitle(
                documentVM.fileURL.map { Text(verbatim: $0.lastPathComponent) }
                    ?? (documentVM.hasDocument ? Text("Untitled") : Text("Welcome"))
            )
            .frame(minWidth: 800, minHeight: 600)
            .messageAlert("Error", Binding(get: { session.exporter.errorMessage }, set: { session.exporter.errorMessage = $0 }))
            .messageAlert("Error", Binding(get: { documentVM.errorMessage }, set: { documentVM.errorMessage = $0 }))
            .messageAlert("Error", Binding(get: { session.folder.errorMessage }, set: { session.folder.errorMessage = $0 }))
            // Two .alert modifiers whose conditions hold together present only
            // one, so the preview alert also requires the document alert to be
            // closed; dismissing the first lets this one present on the next
            // update instead of being swallowed.
            .messageAlert("preview_error_title", Binding(
                get: { documentVM.errorMessage == nil ? renderVM.renderFailureMessage : nil },
                set: { renderVM.renderFailureMessage = $0 }
            ))
            .onChange(of: documentVM.documentNumber) { session.exporter.exportedURL = nil }
            .onAppear(perform: openInitialContent)
    }

    private var detail: some View {
        Group {
            if !documentVM.hasDocument {
                WelcomeView(
                    documentVM: documentVM,
                    onNewFile: session.startNewDocument,
                    onFolder: { session.openFolder($0) }
                )
            } else {
                VStack(spacing: 0) {
                    if session.search.isVisible {
                        SearchBarView(
                            searchText: $session.search.text,
                            replaceText: $session.search.replaceText,
                            isVisible: $session.search.isVisible,
                            target: $session.search.target,
                            isEditorMode: isEditorMode,
                            focusRequest: session.search.focusRequest,
                            isReadOnly: documentVM.isReadOnly,
                            previewSearch: renderVM.search,
                            editorSearch: session.editorSearch
                        )
                        .transition(.move(edge: .top).combined(with: .opacity))
                    }

                    if documentVM.externalChangePending {
                        ExternalChangeBanner(documentVM: documentVM)
                            .transition(.move(edge: .top).combined(with: .opacity))
                    }

                    HSplitView {
                        if isEditorMode {
                            MarkdownEditorView(
                                documentVM: documentVM,
                                previewFontSize: renderVM.fontSize,
                                editorSearch: session.editorSearch,
                                renderVM: renderVM
                            )
                            .defaultAppStorage(DocumentSession.defaults)
                            .frame(minWidth: 250)
                        }
                        // Always mounted, so the web view is never torn down.
                        MarkdownRenderView(
                            documentVM: documentVM,
                            renderVM: renderVM,
                            sidebarVM: session.sidebar,
                            isEditorMode: isEditorMode
                        )
                        .frame(minWidth: 250)
                        .background {
                            GeometryReader { geometry in
                                Color.clear.onChange(of: geometry.size.width, initial: true) { _, width in
                                    previewWidth = width
                                }
                            }
                        }
                        if session.appearancePreview != nil && !session.comparingWidth {
                            AppearancePrefsView(preview: session, previewWidth: previewWidth)
                                .defaultAppStorage(DocumentSession.defaults)
                                .formStyle(.grouped)
                                // Reserve room for a readable column even when the split reopens at half width.
                                .frame(minWidth: 350, idealWidth: 350,
                                       maxWidth: max(350, min(500, session.windowWidth - 610)))
                        }
                    }

                    if let url = session.exporter.exportedURL {
                        exportNotice(url)
                    }
                    StatusBarView(text: documentVM.text)
                }
                .animation(.easeInOut(duration: 0.15), value: session.search.isVisible)
                .animation(.easeInOut(duration: 0.15), value: documentVM.externalChangePending)
            }
        }
    }

    private func exportNotice(_ url: URL) -> some View {
        HStack {
            Label("Exported", systemImage: "checkmark.circle")
            Text(verbatim: url.lastPathComponent)
                .lineLimit(1)
                .truncationMode(.middle)
                .help(Text(verbatim: url.path))
            Spacer()
            Button("Open") { NSWorkspace.shared.open(url) }
            Button("Show in Finder") { NSWorkspace.shared.activateFileViewerSelecting([url]) }
            Button { session.exporter.exportedURL = nil } label: {
                Label("Close", systemImage: "xmark").labelStyle(.iconOnly)
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background(.bar)
    }

    // Kept out of `body`, which the type checker otherwise gives up on.
    private func openInitialContent() {
        session.syncWindowAppearance()
        // Before the document, so that both are remembered together.
        if let initialFolder { session.openFolder(initialFolder, reveals: initialURL == nil) }
        if let url = initialURL {
            if documentVM.load(url: url), let initialLine {
                renderVM.startDocument(documentVM.text, at: url, line: initialLine)
            }
        } else if documentVM.hasDocument {
            if let url = documentVM.fileURL, let initialLine {
                renderVM.startDocument(documentVM.text, at: url, line: initialLine)
            }
        } else if startsAsNewDocument {
            session.startNewDocument()
            if let original { documentVM.newDocument(duplicating: original) }
        } else if restoresLastOpened {
            documentVM.restoreLastOpened { session.openFolder($0, reveals: false) }
        }
    }

    /// Built from the menu bar's command table, so titles, shortcuts and
    /// enablement agree. Theme entries are dynamic.
    private var paletteCommands: [PaletteCommand] {
        let state = session.commandState
        var commands = AppCommands.paletteCommands.map { command in
            PaletteCommand(
                id: command.id,
                title: command.title,
                shortcut: command.shortcut?.display,
                isEnabled: command.isEnabled(state),
                perform: { command.action.perform { openWindow(id: "help") } }
            )
        }
        commands.append(.theme { session.perform(.selectTheme(nil)) })
        for theme in MarkdownTheme.all {
            commands.append(.theme(theme.displayName) { session.perform(.selectTheme(theme)) })
        }
        return commands
    }
}

private extension View {
    /// An alert that shows while there is a message and clears it when closed.
    func messageAlert(_ title: LocalizedStringKey, _ message: Binding<String?>) -> some View {
        alert(title, isPresented: Binding(
            get: { message.wrappedValue != nil },
            set: { if !$0 { message.wrappedValue = nil } }
        )) {
            Button("OK") { message.wrappedValue = nil }
        } message: {
            Text(message.wrappedValue ?? "")
        }
    }
}


/// Reports from before the session has its window come from
/// WindowCloseInterceptor.
private struct KeyDocumentReporter: ViewModifier {
    let session: DocumentSession
    /// The session is a reference; received separately so onChange can pick up its value changes
    let isReadOnly: Bool

    func body(content: Content) -> some View {
        content
            // Notifications carry every window's share; act only on this window's
            .onReceive(NotificationCenter.default.publisher(for: NSWindow.didBecomeKeyNotification)) { notification in
                guard let window = session.window, notification.object as? NSWindow === window else { return }
                report(isKey: true)
                // Other apps change files while this one is in the back.
                session.folder.refresh()
            }
            .onReceive(NotificationCenter.default.publisher(for: NSWindow.didResignKeyNotification)) { notification in
                guard let window = session.window, notification.object as? NSWindow === window else { return }
                report(isKey: false)
            }
            .onChange(of: isReadOnly) { _, _ in
                guard let window = session.window else { return }
                report(isKey: window.isKeyWindow)
            }
    }

    private func report(isKey: Bool) {
        KeyDocumentState.shared.update(owner: session.document, isKey: isKey, isReadOnly: session.document.isReadOnly)
    }
}


struct ExternalChangeBanner: View {
    @ObservedObject var documentVM: DocumentViewModel

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "arrow.clockwise")
                .foregroundColor(.orange)

            Text(documentVM.externalChange == .target ? LocalizedStringKey("save_target_changed") : "external_change_message")
                .font(.callout)
                .lineLimit(2)

            Spacer()

            Button("external_change_keep_button") {
                documentVM.keepEditsOverExternalChange()
            }

            Button("external_change_reload_button") {
                documentVM.reload(force: true)
            }
            .buttonStyle(.borderedProminent)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(.bar)
        .overlay(alignment: .bottom) { Divider() }
    }
}


struct WelcomeView: View {
    @ObservedObject var recents: RecentDocuments = .shared
    let documentVM: DocumentViewModel
    let onNewFile: () -> Void
    let onFolder: (URL) -> Void

    var body: some View {
        ContentUnavailableView {
            Image(nsImage: NSApp.applicationIconImage)
                .resizable()
                .frame(width: 68, height: 68)
                .accessibilityLabel(Text("quikan"))
        } description: {
            Text("Open a Markdown file or drop it here")
        } actions: {
            HStack(spacing: 12) {
                Button("Open File…") {
                    documentVM.openFile()
                }
                .keyboardShortcut("o", modifiers: .command)
                .buttonStyle(.borderedProminent)

                Button("New File", action: onNewFile)
                    .keyboardShortcut("n", modifiers: .command)

                Button("Open Folder…") {
                    if let folder = DocumentSession.chooseFolder() { onFolder(folder) }
                }
            }
            if !recents.urls.isEmpty {
                VStack(spacing: 6) {
                    Text("Open Recent").foregroundStyle(.secondary)
                    ForEach(recents.welcomeItems, id: \.url) { item in
                        Button { documentVM.open(url: item.url) } label: {
                            Text(verbatim: item.title).lineLimit(1).truncationMode(.middle)
                        }
                        .buttonStyle(.link)
                        .help(Text(verbatim: item.url.path))
                    }
                }
                .frame(maxWidth: 360)
                .padding(.top, 12)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .contentShape(Rectangle())
        .onDrop(of: [.fileURL], isTargeted: nil) { providers in
            // A drop can hold other things beside its files, and those never answer.
            let files = providers.filter { $0.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) }
            let drop = DroppedFiles(count: files.count, whenComplete: openDropped)
            for (index, provider) in files.enumerated() {
                provider.loadItem(forTypeIdentifier: UTType.fileURL.identifier, options: nil) { item, _ in
                    let url: URL?
                    if let direct = item as? URL {
                        url = direct
                    } else if let data = item as? Data {
                        url = URL(dataRepresentation: data, relativeTo: nil)
                    } else {
                        url = nil
                    }
                    let isFolder = (try? url?.resourceValues(forKeys: [.isDirectoryKey]))?.isDirectory == true
                    // Other types are skipped rather than answered with an error alert.
                    let opens = url.map { isFolder || UTType.isReadable($0) } ?? false
                    Task { @MainActor in
                        drop.add(opens ? url : nil, isFolder: isFolder, at: index)
                    }
                }
            }
            return !files.isEmpty
        }
    }

    /// This window has room for one folder and one document. The rest get
    /// windows of their own.
    private func openDropped(_ files: [DroppedFiles.File]) {
        var hasOpenedFile = false
        for file in files {
            if file.isFolder, file.index == 0 {
                onFolder(file.url)
            } else if !file.isFolder, !hasOpenedFile {
                hasOpenedFile = true
                documentVM.open(url: file.url)
            } else {
                // A window that shows it already comes to the front.
                NotificationCenter.default.post(name: .openDocumentInWindow, object: file.url)
            }
        }
    }
}

/// The files of one drop. They load in any order and are handed over together,
/// in the order they were dropped.
@MainActor
final class DroppedFiles {
    struct File: Equatable {
        let url: URL
        let isFolder: Bool
        let index: Int
    }

    private var files: [File] = []
    private var waiting: Int
    private let whenComplete: ([File]) -> Void

    init(count: Int, whenComplete: @escaping ([File]) -> Void) {
        waiting = count
        self.whenComplete = whenComplete
    }

    /// `url` is nil for one that does not open.
    func add(_ url: URL?, isFolder: Bool, at index: Int) {
        if let url { files.append(File(url: url, isFolder: isFolder, index: index)) }
        waiting -= 1
        if waiting == 0 { whenComplete(files.sorted { $0.index < $1.index }) }
    }
}


private struct DocumentWindowStateView: NSViewRepresentable {
    let fileURL: URL?
    let isDirty: Bool

    final class StateView: NSView {
        var fileURL: URL?
        var isDirty = false

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            apply()
        }

        func apply() {
            guard let window else { return }
            if window.representedURL != fileURL {
                window.representedURL = fileURL
            }
            if window.isDocumentEdited != isDirty {
                window.isDocumentEdited = isDirty
            }
        }
    }

    func makeNSView(context _: Context) -> StateView {
        let view = StateView()
        view.fileURL = fileURL
        view.isDirty = isDirty
        return view
    }

    func updateNSView(_ nsView: StateView, context _: Context) {
        nsView.fileURL = fileURL
        nsView.isDirty = isDirty
        nsView.apply()
    }
}

extension ContentView {
    init(openedSession: DocumentSession, initialLine: Int? = nil) {
        _session = StateObject(wrappedValue: openedSession)
        self.initialLine = initialLine
    }
}
