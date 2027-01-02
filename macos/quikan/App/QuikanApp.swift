import SwiftUI

@main
struct QuikanApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) var appDelegate

    var body: some Scene {
        WindowGroup {
            ContentView()
        }
        // AppDelegate owns URL opening; this keeps SwiftUI from building an empty window per external event.
        .handlesExternalEvents(matching: [])
        .windowStyle(.titleBar)
        .windowToolbarStyle(.unified(showsTitle: true))
        .commands {
            CommandGroup(replacing: .help) {
                CommandMenuItem("quikan Help")

                CommandMenuItem("Check for Updates…")
            }

            CommandGroup(replacing: .newItem) {
                CommandMenuItem("New")

                CommandMenuItem("Open…")

                OpenRecentMenu(recentDocuments: RecentDocuments.shared)

                Divider()

                CommandMenuItem("Open Folder…")

                OpenRecentFolderMenu(recentFolders: RecentFolders.shared)

                CommandMenuItem("Open Quickly…")

                CommandMenuItem("Close Folder")
            }

            CommandGroup(after: .newItem) {
                CommandMenuItem("Reload")
            }

            CommandGroup(replacing: .saveItem) {
                CommandMenuItem("Close")

                CommandMenuItem("Save")

                CommandMenuItem("Duplicate")

                // SwiftUI menus cannot offer Option-key alternates, so show it alongside Duplicate.
                CommandMenuItem("Save As…")

                CommandMenuItem("Rename…")

                CommandMenuItem("Move To…")
            }

            CommandGroup(replacing: .printItem) {
                Menu("Export") {
                    CommandMenuItem("Export as PDF…")

                    CommandMenuItem("Export as HTML…")
                }

                CommandMenuItem("Print…")
            }

            // A custom CommandMenu("View") would sit next to the system View
            // menu (the one holding the tab bar and full-screen items), so
            // insert into the system View menu instead.
            CommandGroup(before: .toolbar) {
                CommandMenuItem("Toggle Editor Mode")

                Divider()

                CommandMenuItem("Toggle Sidebar")

                Divider()

                CommandMenuItem("Back")
                CommandMenuItem("Forward")

                CommandMenuItem("Next Section")

                CommandMenuItem("Previous Section")

                ThemeMenu()

                Divider()

                CommandMenuItem("Increase Font Size")

                CommandMenuItem("Decrease Font Size")

                CommandMenuItem("Reset Font Size")

                Divider()

                CommandMenuItem("Command Palette…")
            }

            CommandGroup(after: .textEditing) {
                FindMenu()
            }
        }

        Settings {
            PreferencesView()
                .background(WindowTabbingDisabler())
        }

        Window("quikan Help", id: "help") {
            HelpView()
                .background(WindowTabbingDisabler())
        }
        .windowStyle(.titleBar)
        .windowToolbarStyle(.unified(showsTitle: true))
        .handlesExternalEvents(matching: [])
        .defaultSize(width: 900, height: 700)
    }
}


extension Notification.Name {
    static let readingStyleChanged = Notification.Name("Quikan.readingStyleChanged")
    static let syncScrollingChanged = Notification.Name("Quikan.syncScrollingChanged")
    static let readingSavesCancelled = Notification.Name("Quikan.readingSavesCancelled")
    static let pdfPageSizeChanged = Notification.Name("Quikan.pdfPageSizeChanged")
    static let previewPageWidthChanged = Notification.Name("Quikan.previewPageWidthChanged")
    static let previewFontsChanged = Notification.Name("Quikan.previewFontsChanged")
    static let mathOptionsChanged = Notification.Name("Quikan.mathOptionsChanged")
    static let frontMatterChanged = Notification.Name("Quikan.frontMatterChanged")
    /// object is nil: observers reload the theme preference from the settings.
    static let previewThemeChanged = Notification.Name("Quikan.previewThemeChanged")
    /// object carries the font size (Double). Sent only when the settings slider moves.
    static let previewFontSizeChanged = Notification.Name("Quikan.previewFontSizeChanged")
}


private struct WindowTabbingDisabler: NSViewRepresentable {
    final class AttachView: NSView {
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            window?.tabbingMode = .disallowed
        }
    }

    func makeNSView(context _: Context) -> NSView {
        AttachView()
    }

    func updateNSView(_: NSView, context _: Context) {}
}


/// A view, so the menu rebuilds when the list changes.
struct OpenRecentMenu: View {
    @ObservedObject var recentDocuments: RecentDocuments

    var body: some View {
        RecentItemsMenu(
            title: "Open Recent", urls: recentDocuments.urls,
            open: { DocumentSession.send(.openRecent($0)) }, clear: { recentDocuments.clear() }
        )
    }
}

struct OpenRecentFolderMenu: View {
    @ObservedObject var recentFolders: RecentFolders

    var body: some View {
        RecentItemsMenu(
            title: "Open Recent Folder", urls: recentFolders.urls,
            open: { DocumentSession.send(.openRecentFolder($0)) }, clear: { recentFolders.clear() }
        )
    }
}

private struct RecentItemsMenu: View {
    let title: LocalizedStringKey
    let urls: [URL]
    let open: (URL) -> Void
    let clear: () -> Void

    var body: some View {
        Menu(title) {
            ForEach(Array(zip(urls, RecentDocuments.menuTitles(for: urls))), id: \.0) { url, title in
                Button {
                    open(url)
                } label: {
                    Text(verbatim: title)
                }
            }

            Divider()

            Button("Clear Menu", action: clear)
                .disabled(urls.isEmpty)
        }
    }
}

struct HelpView: View {
    @StateObject private var renderVM = RenderViewModel()
    @StateObject private var sidebarVM = SidebarViewModel()
    @State private var helpText: String = ""

    var body: some View {
        NavigationSplitView(
            sidebar: {
                SidebarView(sidebarVM: sidebarVM, renderVM: renderVM)
                    .frame(minWidth: 180, idealWidth: 220, maxWidth: 320)
            },
            detail: {
                WebRendererView(renderVM: renderVM, sidebarVM: sidebarVM)
                    .background(renderVM.theme.backgroundColor)
                    .frame(minWidth: 500, minHeight: 400)
            }
        )
        .onAppear {
            helpText = Self.loadHelpMarkdown()
            renderVM.applyCurrentThemeAndFontSize()
            renderVM.renderMarkdown(helpText)
        }
    }

    private static func loadHelpMarkdown() -> String {
        let preferred = Locale.preferredLanguages.first ?? "en"
        let languageCode = preferred.hasPrefix("zh") ? "zh" : "en"
        let fileName = "help.\(languageCode)"
        guard
            let url = Bundle.main.url(forResource: fileName, withExtension: "md", subdirectory: "Web/help"),
            let contents = try? String(contentsOf: url, encoding: .utf8)
        else {
            return "# Help content not found"
        }
        return contents
    }
}


/// The checkmark needs the front window's view model; the choice goes to that window.
struct ThemeMenu: View {
    @FocusedObject private var renderVM: RenderViewModel?

    var body: some View {
        Menu("Theme") {
            ThemeChoices(
                followsSettings: renderVM.map { $0.windowThemeOverride == nil } ?? false,
                pinned: renderVM?.windowThemeOverride
            ) { DocumentSession.send(.selectTheme($0)) }
        }
    }
}

/// The theme list of the menu bar and the toolbar. Toggles, so the menu shows
/// the current choice with its standard checkmark. Choosing a checked item
/// again does nothing.
struct ThemeChoices: View {
    let followsSettings: Bool
    let pinned: MarkdownTheme?
    /// nil restores the settings' theme.
    let choose: (MarkdownTheme?) -> Void

    var body: some View {
        Toggle("Use Settings Theme", isOn: Binding(get: { followsSettings }, set: { if $0 { choose(nil) } }))

        Divider()

        ForEach(MarkdownTheme.all) { theme in
            Toggle(theme.displayName, isOn: Binding(get: { pinned == theme }, set: { if $0 { choose(theme) } }))
        }
    }
}


struct FindMenu: View {
    var body: some View {
        Menu("Find") {
            CommandMenuItem("Find…")
            CommandMenuItem("Find and Replace…")
            CommandMenuItem("Find in Folder…")
            CommandMenuItem("Find Next")
            CommandMenuItem("Find Previous")
        }
    }
}


/// When the front window's view model cannot be reached (windows AppDelegate
/// created may not provide it), assume a file-backed document and stay
/// enabled; the session does nothing when there is none.
struct CommandMenuItem: View {
    private let command: AppCommand
    @FocusedObject private var documentVM: DocumentViewModel?
    @FocusedObject private var folder: FolderViewModel?
    @FocusedObject private var renderer: RenderViewModel?
    @ObservedObject private var keyDocument = KeyDocumentState.shared
    @Environment(\.openWindow) private var openWindow

    init(_ id: String) {
        command = AppCommands.command(withID: id)
    }

    private var state: CommandState {
        CommandState(
            hasDocument: documentVM?.hasDocument ?? true,
            hasFileURL: documentVM.map { $0.fileURL != nil } ?? true,
            isReadOnly: keyDocument.isReadOnly,
            isEditorMode: false,
            hasFolder: folder.map { $0.index != nil } ?? true,
            canGoBack: renderer?.canGoBack ?? true,
            canGoForward: renderer?.canGoForward ?? true
        )
    }

    var body: some View {
        Button(LocalizedStringKey(command.id)) { command.action.perform { openWindow(id: "help") } }
            .keyboardShortcut(command.shortcut?.keyboardShortcut)
            .disabled(!command.isEnabled(state))
    }
}
