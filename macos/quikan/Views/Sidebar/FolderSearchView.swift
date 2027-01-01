import SwiftUI

/// The search field of the folder, and the lines found by file.
struct FolderSearchView: View {
    @ObservedObject var search: FolderSearch
    let previewFontSize: CGFloat
    /// The path of the file, the line, and whether it goes to a new tab.
    let onOpen: (String, Int, Bool) -> Void

    @FocusState private var isFieldFocused: Bool

    private func size(_ base: CGFloat) -> CGFloat {
        SidebarTypography.scaled(base, previewFontSize: previewFontSize)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            TextField("Search in folder", text: $search.query)
                .textFieldStyle(.roundedBorder)
                .focused($isFieldFocused)
                .padding(.horizontal, 10)
                .padding(.top, 8)
                .padding(.bottom, 4)
            if search.hasQuery {
                status
                    .font(.system(size: size(11)))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 12)
                    .padding(.bottom, 4)
                Text("Saved files only")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 12)
            }
            List(search.results) { file in
                Section {
                    ForEach(file.hits) { hit in
                        row(hit, in: file)
                    }
                } header: {
                    Text(verbatim: file.name)
                        .font(.system(size: size(11), weight: .semibold))
                        .help(Text(verbatim: file.path))
                }
            }
            .listStyle(.sidebar)
        }
        .onAppear(perform: takeFocus)
        .onChange(of: search.wantsFocus) { _, _ in takeFocus() }
    }

    private func takeFocus() {
        guard search.wantsFocus else { return }
        search.wantsFocus = false
        isFieldFocused = true
    }

    private var status: Text {
        if search.isSearching { return Text("Searching…") }
        if search.results.isEmpty { return Text("No matches") }
        let summary = Text(verbatim: Self.summary(hits: search.hitCount, lines: search.lineCount, files: search.results.count))
        return search.isCut ? Text("\(summary) · \(Text("Showing the first results"))") : summary
    }

    /// The plural rules live in Localizable.stringsdict.
    static func summary(hits: Int, lines: Int, files: Int) -> String {
        String(format: NSLocalizedString("folder_search_summary", comment: ""), hits, files, lines)
    }

    private func excerpt(_ hit: FolderIndex.Hit) -> Text {
        var tail = AttributedString(hit.after)
        for match in hit.additionalMatches {
            if let range = Range(match, in: tail) { tail[range].inlinePresentationIntent = .stronglyEmphasized }
        }
        return Text(verbatim: hit.before) + Text(verbatim: hit.match).bold() + Text(tail)
    }

    private func row(_ hit: FolderIndex.Hit, in file: FolderIndex.FileHits) -> some View {
        Button {
            onOpen(file.path, hit.line, NSEvent.modifierFlags.contains(.command))
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(verbatim: String(hit.line))
                    .font(.system(size: size(10)).monospacedDigit())
                    .foregroundStyle(.secondary)
                excerpt(hit)
                    .font(.system(size: size(12)))
                    .lineLimit(2)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}
