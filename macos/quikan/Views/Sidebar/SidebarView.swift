import SwiftUI

/// Sidebar text follows the preview font size (⌘+ / ⌘−), scaled from the
/// 16 pt default so the ratio between preview and sidebar text holds at
/// every size, with a floor and a ceiling to keep rows readable.
enum SidebarTypography {
    static func scaled(_ base: CGFloat, previewFontSize: CGFloat) -> CGFloat {
        let clampedPreview = min(max(previewFontSize, 10), 32)
        return min(max(base * clampedPreview / 16, 9), 28)
    }
}

struct SidebarFilter: View {
    let title: LocalizedStringKey
    @Binding var text: String
    @FocusState private var focused: Bool

    /// A handoff to Find uses the old term and restores the unfiltered list.
    func clear(then find: ((String) -> Void)? = nil) {
        let term = text.trimmingCharacters(in: .whitespacesAndNewlines)
        text = ""
        find?(term)
    }

    var body: some View {
        HStack {
            TextField(title, text: $text)
                .textFieldStyle(.plain)
                .focused($focused)
                .onExitCommand { clear() }
            if !text.isEmpty {
                Button {
                    clear()
                    focused = true
                } label: {
                    Label("Clear Filter", systemImage: "xmark.circle.fill").labelStyle(.iconOnly)
                }
                .buttonStyle(.plain)
                .foregroundStyle(.secondary)
                .help("Clear Filter")
            }
        }
        .padding(6)
        .background(.quaternary, in: RoundedRectangle(cornerRadius: 6))
        .padding(.horizontal, 10)
        .padding(.top, 8)
    }
}

struct SidebarView: View {
    @ObservedObject var sidebarVM: SidebarViewModel
    @ObservedObject var renderVM: RenderViewModel
    var findInPreview: ((String) -> Void)?

    var body: some View {
        TableOfContentsView(
            sidebarVM: sidebarVM, search: renderVM.search,
            previewFontSize: renderVM.fontSize, findInPreview: findInPreview
        ) { anchor in
            renderVM.scrollToAnchor(anchor)
        }
        .defaultAppStorage(DocumentSession.defaults)
    }
}

/// A document window's sidebar. The tabs come with a folder: without one there
/// is only the outline.
struct DocumentSidebarView: View {
    @ObservedObject var session: DocumentSession

    var body: some View {
        VStack(spacing: 0) {
            if session.folder.index != nil {
                Picker("Sidebar", selection: $session.sidebarTab) {
                    ForEach(SidebarTab.allCases, id: \.self) { tab in
                        Image(systemName: tab.symbol)
                            .accessibilityLabel(Text(LocalizedStringKey(tab.title)))
                            .help(Text(LocalizedStringKey(tab.title)))
                            .tag(tab)
                    }
                }
                .onChange(of: session.sidebarTab) { _, tab in
                    if tab == .search { session.folderSearch.wantsFocus = true }
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
            }
            switch session.sidebarTab {
            case .outline:
                SidebarView(sidebarVM: session.sidebar, renderVM: session.renderer, findInPreview: session.findInPreview)
                    .id(session.document.documentNumber)
                    .frame(maxHeight: .infinity)
            case .files:
                FolderTreeView(
                    folder: session.folder,
                    currentPath: session.pathInFolder,
                    previewFontSize: session.renderer.fontSize,
                    onOpen: { session.openFromFolder($0, inNewTab: $1) }
                )
                .equatable()
            case .search:
                FolderSearchView(
                    search: session.folderSearch,
                    previewFontSize: session.renderer.fontSize,
                    onOpen: { session.openFromFolder($0, inNewTab: $2, line: $1) }
                )
            }
        }
    }
}

/// Bare 1-9 while the TOC sidebar is open jumps to the Nth heading. A local
/// key monitor sees every keystroke in the app, so it acts only when the key
/// window owns this sidebar, no modifier is held, and no text view (editor,
/// search field, filter field) holds focus.
@MainActor
final class DigitKeyNavigator {
    static let shared = DigitKeyNavigator()

    private struct Entry {
        weak var window: NSWindow?
        let isOutlineVisible: () -> Bool
        let jump: (Int) -> Void
    }

    private var entries: [ObjectIdentifier: Entry] = [:]
    private var monitor: Any?

    func activate(
        window: NSWindow?, sidebarVM: SidebarViewModel, renderVM: RenderViewModel,
        isOutlineVisible: @escaping () -> Bool
    ) {
        guard let window else { return }
        entries[ObjectIdentifier(window)] = Entry(window: window, isOutlineVisible: isOutlineVisible) { [weak sidebarVM, weak renderVM] digit in
            let items = sidebarVM?.outline(through: DocumentSession.defaults.integer(forKey: "outlineMaxLevel")) ?? []
            guard items.indices.contains(digit - 1) else { return }
            renderVM?.scrollToAnchor(items[digit - 1].anchor)
        }
        if monitor == nil { install() }
    }

    func deactivate(window: NSWindow?) {
        guard let window else { return }
        entries.removeValue(forKey: ObjectIdentifier(window))
        stopIfIdle()
    }

    private func install() {
        monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            guard let self else { return event }
            return MainActor.assumeIsolated { self.handle(event) }
        }
    }

    func handle(_ event: NSEvent, keyWindow: NSWindow? = NSApp.keyWindow) -> NSEvent? {
        guard let keyWindow,
              let entry = entries.values.first(where: { $0.window === keyWindow })
        else { return pruneAndReturn(event) }
        guard event.modifierFlags.intersection([.command, .option, .control, .shift]).isEmpty,
              let digit = Int(event.charactersIgnoringModifiers ?? ""), (1...9).contains(digit),
              !(keyWindow.firstResponder is NSTextView),
              // A web view has an input context only while an editable element has focus.
              (keyWindow.firstResponder as? NSView)?.inputContext == nil,
              entry.isOutlineVisible()
        else { return event }
        entry.jump(digit)
        return nil
    }

    /// Windows close without an explicit deactivate, so dead entries drop here.
    private func pruneAndReturn(_ event: NSEvent) -> NSEvent {
        entries = entries.filter { $0.value.window != nil }
        stopIfIdle()
        return event
    }

    private func stopIfIdle() {
        if entries.isEmpty, let monitor {
            NSEvent.removeMonitor(monitor)
            self.monitor = nil
        }
    }
}
