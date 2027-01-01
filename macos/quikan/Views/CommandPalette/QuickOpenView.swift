import SwiftUI

struct QuickOpenView: View {
    @ObservedObject var folder: FolderViewModel
    let onDismiss: () -> Void
    /// The path of the file, and whether it goes to a new tab.
    let onOpen: (String, Bool) -> Void

    @StateObject private var model = QuickOpen()

    private var empty: LocalizedStringKey {
        if folder.index == nil { return "Open a folder to browse its Markdown files" }
        return folder.files == nil ? "Searching…" : "No matching files"
    }

    var body: some View {
        PaletteList(
            prompt: "Filter files",
            empty: empty,
            items: model.matches,
            query: $model.query,
            selection: $model.selection,
            onDismiss: onDismiss,
            onRun: { onOpen($0.path, NSEvent.modifierFlags.contains(.command)) },
            row: { file in
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: file.name)
                    if !file.folder.isEmpty {
                        Text(verbatim: file.folder)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
                .lineLimit(1)
                .truncationMode(.middle)
                Spacer()
            }
        )
        .onAppear {
            model.use(folder.files)
            // Files may have come since; what is known shows at once.
            folder.readFiles()
        }
        .onChange(of: folder.files) { _, files in model.use(files) }
    }
}
