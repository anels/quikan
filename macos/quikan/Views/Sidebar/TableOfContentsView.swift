import SwiftUI

struct TableOfContentsView: View {
    @ObservedObject var sidebarVM: SidebarViewModel
    @ObservedObject var search: PreviewSearch
    let previewFontSize: CGFloat
    let findInPreview: ((String) -> Void)?
    let onSelect: (String) -> Void

    /// Anchors survive a re-render and the parent resets this state on a new document.
    @State private var collapsed: Set<Data> = []
    @AppStorage("outlineMaxLevel") private var outlineMaxLevel = 6
    @State private var filterQuery = ""
    @State private var filteredCollapsed: Set<Data> = []

    var body: some View {
        if sidebarVM.tocItems.isEmpty {
            ContentUnavailableView("No headings found", systemImage: "list.bullet.indent")
        } else {
            VStack(spacing: 0) {
                let filter = SidebarFilter(title: "Filter contents", text: $filterQuery)
                filter
                    .onChange(of: query) { filteredCollapsed.removeAll() }
                let nodes = tree
                if nodes.isEmpty && query.isEmpty {
                    ContentUnavailableView("No headings found", systemImage: "list.bullet.indent")
                } else if nodes.isEmpty {
                    ContentUnavailableView {
                        Label("No matching headings", systemImage: "magnifyingglass")
                    } actions: {
                        if let findInPreview {
                            Button("Find in Document") { filter.clear(then: findInPreview) }
                        }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    List(nodes) { node in
                        TOCNodeRow(node: node, currentAnchor: search.activeAnchor ?? sidebarVM.currentAnchor, depth: 0,
                                   previewFontSize: previewFontSize, collapsed: query.isEmpty ? collapsed : filteredCollapsed,
                                   onToggle: toggle, onSelect: onSelect)
                    }
                    .listStyle(.sidebar)
                }
            }
        }
    }

    private var query: String { filterQuery.trimmingCharacters(in: .whitespacesAndNewlines) }

    private func toggle(_ id: Data) {
        if !query.isEmpty {
            filteredCollapsed.formSymmetricDifference([id])
        } else if collapsed.contains(id) {
            collapsed.remove(id)
        } else {
            collapsed.insert(id)
        }
    }

    /// A heading nests under the nearest preceding heading of a smaller level,
    /// so H2s under an H1 fold together and an H1→H3 jump still nests.
    private var tree: [TOCNode] {
        // A filter searches all headings, even those hidden at this depth.
        let items = query.isEmpty ? sidebarVM.outline(through: outlineMaxLevel) : sidebarVM.tocItems
        return Self.tree(items, matching: query)
    }

    static func tree(_ items: [TOCItem], matching query: String) -> [TOCNode] {
        var children: [Int: [Int]] = [:]
        var roots: [Int] = []
        var stack: [Int] = []

        for i in items.indices {
            let level = items[i].level
            while let top = stack.last, items[top].level >= level {
                stack.removeLast()
            }
            if let parent = stack.last {
                children[parent, default: []].append(i)
            } else {
                roots.append(i)
            }
            stack.append(i)
        }

        func node(_ i: Int) -> TOCNode? {
            let descendants = (children[i] ?? []).compactMap(node)
            guard query.isEmpty || !descendants.isEmpty || items[i].title.localizedCaseInsensitiveContains(query) else { return nil }
            return TOCNode(item: items[i], children: descendants)
        }
        return roots.compactMap(node)
    }
}

struct TOCNode: Identifiable {
    let item: TOCItem
    var children: [TOCNode]
    var id: Data { Data(item.anchor.utf8) }
}

private struct TOCNodeRow: View {
    let node: TOCNode
    let currentAnchor: String
    private var isCurrent: Bool { node.item.matchesAnchor(currentAnchor) }
    let depth: Int
    let previewFontSize: CGFloat
    let collapsed: Set<Data>
    let onToggle: (Data) -> Void
    let onSelect: (String) -> Void

    private var isExpanded: Bool { !collapsed.contains(node.id) }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 4) {
                Spacer()
                    .frame(width: CGFloat(depth * 12))

                if node.children.isEmpty {
                    // Reserved space keeps titles across levels aligned.
                    Color.clear.frame(width: 14, height: 14)
                } else {
                    Button {
                        onToggle(node.id)
                    } label: {
                        Image(systemName: "chevron.down")
                            .rotationEffect(.degrees(isExpanded ? 0 : -90))
                            .foregroundColor(.secondary)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }

                Button {
                    onSelect(node.item.anchor)
                } label: {
                    Text(node.item.title)
                        .font(fontForDepth(depth, previewFontSize: previewFontSize))
                        .foregroundColor(isCurrent ? .accentColor : .primary)
                        .lineLimit(2)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(isCurrent ? .isSelected : [])
            }
            .padding(.vertical, 2)
            .overlay(alignment: .leading) {
                if isCurrent { Capsule().fill(Color.accentColor).frame(width: 2).offset(x: -3) }
            }

            if isExpanded {
                ForEach(node.children) { child in
                    TOCNodeRow(
                        node: child,
                        currentAnchor: currentAnchor,
                        depth: depth + 1,
                        previewFontSize: previewFontSize,
                        collapsed: collapsed,
                        onToggle: onToggle,
                        onSelect: onSelect
                    )
                }
            }
        }
    }

    private func fontForDepth(_ depth: Int, previewFontSize: CGFloat) -> Font {
        switch depth {
        case 0: .system(size: SidebarTypography.scaled(13, previewFontSize: previewFontSize), weight: .semibold)
        case 1: .system(size: SidebarTypography.scaled(12, previewFontSize: previewFontSize), weight: .regular)
        default: .system(size: SidebarTypography.scaled(11, previewFontSize: previewFontSize), weight: .regular)
        }
    }
}
