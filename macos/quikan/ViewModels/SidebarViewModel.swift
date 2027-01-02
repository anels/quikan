import SwiftUI

@MainActor
final class SidebarViewModel: ObservableObject {
    @Published var currentAnchor = ""
    /// Filled by the renderer's headingsExtracted message, which is the only
    /// source: the JS side owns the heading and anchor rules.
    @Published var tocItems: [TOCItem] = []

    func outline(through level: Int) -> [TOCItem] {
        guard (1...5).contains(level) else { return tocItems }
        return tocItems.filter { $0.level <= level }
    }
}

enum SidebarTab: CaseIterable {
    case outline
    case files
    case search

    /// Also the Localizable.strings key.
    var title: String {
        switch self {
        case .outline: "Contents"
        case .files: "Files"
        case .search: "Search"
        }
    }

    var symbol: String {
        switch self {
        case .outline: "list.bullet.indent"
        case .files: "folder"
        case .search: "magnifyingglass"
        }
    }
}

/// An editing override never changes the reader's choice.
struct SidebarVisibility {
    private var reading: Bool?
    private var editing: Bool?

    /// `hasContent`: the document has headings, or a folder is open.
    func isVisible(hasContent: Bool, editing: Bool, width: CGFloat) -> Bool {
        if editing, let override = self.editing { return override }
        if editing && width < 1120 { return false }
        return reading ?? hasContent
    }

    mutating func setVisible(_ visible: Bool, editing: Bool) {
        if editing { self.editing = visible } else { reading = visible }
    }
}
