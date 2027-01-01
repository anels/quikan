import SwiftUI

/// The folder's files as a tree, or the ones the filter leaves as a list.
struct FolderTreeView: View {
    @ObservedObject var folder: FolderViewModel
    /// The document on screen, when it is in the folder.
    let currentPath: String?
    let previewFontSize: CGFloat
    /// The path of the file, and whether it goes to a new tab.
    let onOpen: (String, Bool) -> Void

    var body: some View {
        VStack(spacing: 0) {
            SidebarFilter(title: "Filter files", text: $folder.filter)
                .padding(.bottom, 4)
            let rows = folder.rows
            if rows.isEmpty {
                Text(placeholder)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .padding()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                List(rows) { row in
                    FolderRow(
                        row: row,
                        isCurrent: row.entry.path == currentPath,
                        showsFolder: !folder.trimmedFilter.isEmpty,
                        previewFontSize: previewFontSize
                    ) {
                        if row.entry.isFolder {
                            folder.toggle(row.entry.path)
                        } else {
                            onOpen(row.entry.path, NSEvent.modifierFlags.contains(.command))
                        }
                    }
                }
                .listStyle(.sidebar)
            }
        }
    }

    /// Nothing while the folder is still being read.
    private var placeholder: LocalizedStringKey {
        if folder.trimmedFilter.isEmpty {
            return folder.levels[""] == nil ? "" : "No Markdown files in this folder"
        }
        return folder.files == nil ? "" : "No matching files"
    }
}

/// Typing in the editor redraws the window, but changes nothing here.
extension FolderTreeView: Equatable {
    nonisolated static func == (old: Self, new: Self) -> Bool {
        old.currentPath == new.currentPath && old.previewFontSize == new.previewFontSize
    }
}

private struct FolderRow: View {
    let row: FolderViewModel.Row
    let isCurrent: Bool
    let showsFolder: Bool
    let previewFontSize: CGFloat
    let onSelect: () -> Void

    private func size(_ base: CGFloat) -> CGFloat {
        SidebarTypography.scaled(base, previewFontSize: previewFontSize)
    }

    private var state: LocalizedStringKey {
        guard row.entry.isFolder else { return "" }
        return row.isExpanded ? "Expanded" : "Collapsed"
    }

    var body: some View {
        Button(action: onSelect) {
            HStack(spacing: 4) {
                Image(systemName: "chevron.down")
                    .rotationEffect(.degrees(row.isExpanded ? 0 : -90))
                    .foregroundStyle(.secondary)
                    // Reserved space keeps the names of a level aligned.
                    .opacity(row.entry.isFolder ? 1 : 0)
                    .frame(width: 14, height: 14)
                VStack(alignment: .leading, spacing: 0) {
                    Text(verbatim: row.entry.name)
                        .font(.system(size: size(12), weight: row.entry.isFolder ? .semibold : .regular))
                        .foregroundStyle(isCurrent ? Color.accentColor : .primary)
                    if showsFolder, !row.entry.folder.isEmpty {
                        Text(verbatim: row.entry.folder)
                            .font(.system(size: size(10)))
                            .foregroundStyle(.secondary)
                    }
                }
                .lineLimit(1)
                .truncationMode(.middle)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.leading, CGFloat(row.depth * 12))
            .padding(.vertical, 2)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(Text(verbatim: row.entry.path))
        .accessibilityAddTraits(isCurrent ? .isSelected : [])
        .accessibilityValue(Text(state))
    }
}
