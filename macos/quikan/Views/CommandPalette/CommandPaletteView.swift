import SwiftUI

/// The title is pre-localized so the search matches what the user reads;
/// LocalizedStringKey cannot be resolved to text outside a view.
struct PaletteCommand: Identifiable {
    let id: String
    let title: String
    let shortcut: String?
    let isEnabled: Bool
    let perform: () -> Void

    static func theme(_ name: String? = nil, perform: @escaping () -> Void) -> PaletteCommand {
        let settings = "Use Settings Theme"
        let title = String(format: NSLocalizedString("Theme: %@", comment: ""),
                           name ?? NSLocalizedString(settings, comment: ""))
        return PaletteCommand(id: "Theme: \(name ?? settings)", title: title, shortcut: nil,
                              isEnabled: true, perform: perform)
    }
}

enum CommandPaletteFilter {
    /// Fixed commands use the English title as their ID. Prefer visible matches.
    static func filter(_ commands: [PaletteCommand], query: String) -> [PaletteCommand] {
        let trimmed = query.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty else { return commands }
        var visible: [PaletteCommand] = []
        var aliases: [PaletteCommand] = []
        for command in commands {
            if command.title.localizedCaseInsensitiveContains(trimmed) {
                visible.append(command)
            } else if command.id.localizedCaseInsensitiveContains(trimmed) {
                aliases.append(command)
            }
        }
        return visible + aliases
    }
}

struct CommandPaletteView: View {
    let commands: [PaletteCommand]
    let onDismiss: () -> Void

    @State private var query = ""
    @State private var selection = 0

    var body: some View {
        PaletteList(
            prompt: "Search commands",
            empty: "No matching commands",
            items: CommandPaletteFilter.filter(commands, query: query).filter { $0.isEnabled },
            query: $query,
            selection: $selection,
            onDismiss: onDismiss,
            onRun: { $0.perform() },
            row: { command in
                Text(command.title)
                Spacer()
                if let shortcut = command.shortcut {
                    Text(shortcut)
                        .foregroundStyle(.secondary)
                        .font(.caption.monospaced())
                }
            }
        )
        .onChange(of: query) { _, _ in selection = 0 }
    }
}

/// A search field over a list that the arrow keys walk through and Return runs.
/// The palette and Open Quickly are both this.
struct PaletteList<Item: Identifiable, Row: View>: View {
    let prompt: LocalizedStringKey
    /// Shown when there are no items.
    let empty: LocalizedStringKey
    let items: [Item]
    @Binding var query: String
    @Binding var selection: Int
    let onDismiss: () -> Void
    let onRun: (Item) -> Void
    @ViewBuilder let row: (Item) -> Row

    @FocusState private var searchFocused: Bool

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass")
                    .foregroundStyle(.secondary)
                TextField(prompt, text: $query)
                    .textFieldStyle(.plain)
                    .focused($searchFocused)
                    .onSubmit(runSelected)
                    .onKeyPress(.upArrow) { moveSelection(-1); return .handled }
                    .onKeyPress(.downArrow) { moveSelection(1); return .handled }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)

            Divider()

            if items.isEmpty {
                Text(empty)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 24)
            } else {
                ScrollViewReader { proxy in
                    ScrollView {
                        LazyVStack(spacing: 0) {
                            ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                                HStack { row(item) }
                                    .padding(.horizontal, 14)
                                    .padding(.vertical, 6)
                                    .background(index == selection ? Color.accentColor.opacity(0.18) : Color.clear)
                                    .id(item.id)
                                    .contentShape(Rectangle())
                                    .onTapGesture { run(item) }
                            }
                        }
                        .padding(.vertical, 6)
                    }
                    .frame(maxHeight: 360)
                    .onChange(of: selection) { _, newValue in
                        if items.indices.contains(newValue) {
                            proxy.scrollTo(items[newValue].id, anchor: .center)
                        }
                    }
                }
            }
        }
        .frame(width: 480)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 10))
        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(.quaternary))
        .shadow(color: .black.opacity(0.2), radius: 16, y: 6)
        .padding(40)
        .onAppear { searchFocused = true }
        .onExitCommand { onDismiss() }
        // onExitCommand misses the escape key while the field editor holds
        // focus; a hidden cancel-action button catches it there. Beside the list
        // it would be a second root, and run a caller's onAppear twice.
        .background {
            Button("") { onDismiss() }
                .keyboardShortcut(.cancelAction)
                .opacity(0)
                .frame(width: 0, height: 0)
        }
    }

    private func moveSelection(_ delta: Int) {
        guard !items.isEmpty else { return }
        selection = (selection + delta + items.count) % items.count
    }

    private func runSelected() {
        guard items.indices.contains(selection) else { return }
        run(items[selection])
    }

    private func run(_ item: Item) {
        onDismiss()
        onRun(item)
    }
}

/// Dims the window behind a palette; a click beside it closes it.
struct PaletteOverlay<Palette: View>: View {
    let onDismiss: () -> Void
    @ViewBuilder let palette: () -> Palette

    var body: some View {
        ZStack(alignment: .top) {
            Color.primary.opacity(0.08)
                .ignoresSafeArea()
                .contentShape(Rectangle())
                .onTapGesture(perform: onDismiss)
            palette()
        }
        .transition(.opacity)
    }
}
