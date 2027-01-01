import AppKit
import SwiftUI

/// Both panes search the same query and report counts; only the target pane
/// navigates.
struct SearchBarView: View {
    @Binding var searchText: String
    @Binding var replaceText: String
    @Binding var isVisible: Bool
    @Binding var target: SearchTarget
    let isEditorMode: Bool
    let focusRequest: Int
    /// For an unwritable file the replace row stays visible but disabled.
    let isReadOnly: Bool
    @ObservedObject var previewSearch: PreviewSearch
    @ObservedObject var editorSearch: EditorSearchController

    @FocusState private var isSearchFieldFocused: Bool

    var body: some View {
        VStack(spacing: 6) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass")
                    .foregroundColor(.secondary)

                // Return moves to the next match, Shift+Return to the previous one
                TextField("Search", text: $searchText)
                    .frame(minWidth: 70)
                    .textFieldStyle(.plain)
                    .focused($isSearchFieldFocused)
                    .onSubmit {
                        if NSEvent.modifierFlags.contains(.shift) {
                            findPrevious()
                        } else {
                            findNext()
                        }
                    }

                if !searchText.isEmpty {
                    if isEditorMode {
                        Picker("Search", selection: $target) {
                            paneLabel("Source", editorSearch.status, .editor).tag(SearchTarget.editor)
                            paneLabel("Preview", previewSearch.status, .preview).tag(SearchTarget.preview)
                        }
                        .labelsHidden()
                        .pickerStyle(.segmented)
                        .fixedSize()
                    } else {
                        matchCount
                    }
                    if target == .preview, let section = status?.section {
                        Text(verbatim: "· " + section)
                            .lineLimit(1)
                            .frame(maxWidth: 180, alignment: .leading)
                            .foregroundStyle(.secondary)
                            .help(Text(verbatim: section))
                    }

                    Button {
                        findPrevious()
                    } label: {
                        Image(systemName: "chevron.up")
                    }
                    .buttonStyle(.plain)
                    .help(Text("Previous Match"))
                    .disabled(total == 0)

                    Button {
                        findNext()
                    } label: {
                        Image(systemName: "chevron.down")
                    }
                    .buttonStyle(.plain)
                    .help(Text("Next Match"))
                    .disabled(total == 0)

                    Button {
                        searchText = ""
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .foregroundColor(.secondary)
                    }
                    .buttonStyle(.plain)
                }

                Button("Done") {
                    withAnimation { isVisible = false }
                }
                .keyboardShortcut(.escape, modifiers: [])
            }

            if target == .editor {
                HStack(spacing: 8) {
                    Image(systemName: "arrow.left.arrow.right")
                        .foregroundColor(.secondary)

                    TextField("Replace With", text: $replaceText)
                        .textFieldStyle(.plain)

                    Button("Replace") {
                        editorSearch.replaceCurrent(with: replaceText)
                    }
                    .disabled(total == 0)

                    Button("Replace All") {
                        editorSearch.replaceAll(with: replaceText)
                    }
                    .disabled(total == 0)
                }
                .disabled(isReadOnly)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(.bar)
        .overlay(alignment: .bottom) { Divider() }
        .onChange(of: searchText) { _, newValue in
            previewSearch.searchAsTyped(newValue, scroll: target == .preview)
            editorSearch.searchAsTyped(newValue, selecting: target == .editor)
        }
        // When ⌘F again changed the target, re-count with the new target
        .onChange(of: target) { _, newTarget in
            isSearchFieldFocused = true
            guard !searchText.isEmpty else { return }
            previewSearch.search(searchText, scroll: newTarget == .preview)
            editorSearch.search(searchText, selecting: newTarget == .editor)
        }
        // The highlight is dropped while closed, so search the same query again on reopen
        .onAppear {
            isSearchFieldFocused = true
            if !searchText.isEmpty {
                previewSearch.search(searchText, scroll: target == .preview)
                editorSearch.search(searchText, selecting: target == .editor)
            }
        }
        .onDisappear {
            previewSearch.clear()
            editorSearch.clear()
        }
        .onChange(of: focusRequest) { _, _ in
            isSearchFieldFocused = true
        }
    }

    private func paneLabel(_ name: LocalizedStringKey, _ result: SearchStatus?, _ pane: SearchTarget) -> Text {
        guard let result else { return Text(name) }
        let count = pane == target && result.current > 0 ? "\(result.current)/\(result.total)" : "\(result.total)"
        return Text("\(Text(name)) \(count)")
    }

    private var status: SearchStatus? {
        target == .editor ? editorSearch.status : previewSearch.status
    }

    private var total: Int {
        status?.total ?? 0
    }

    private func findNext() {
        switch target {
        case .editor: editorSearch.findNext()
        case .preview: previewSearch.findNext()
        }
    }

    private func findPrevious() {
        switch target {
        case .editor: editorSearch.findPrevious()
        case .preview: previewSearch.findPrevious()
        }
    }

    /// The "3/12" current-of-total label; blank until results arrive.
    @ViewBuilder
    private var matchCount: some View {
        if let status {
            Group {
                if status.total == 0 {
                    Text("No Matches")
                } else {
                    Text(verbatim: "\(status.current)/\(status.total)")
                }
            }
            .font(.callout)
            .monospacedDigit()
            .foregroundStyle(.secondary)
        }
    }
}
