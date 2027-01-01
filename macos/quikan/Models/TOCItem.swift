import Foundation

struct TOCItem: Identifiable, Hashable {
    let id: UUID
    let level: Int
    let title: String
    let anchor: String

    // DOM IDs distinguish composed and decomposed forms of the same text.
    func matchesAnchor(_ value: String) -> Bool {
        anchor.utf8.elementsEqual(value.utf8)
    }

    init(level: Int, title: String, anchor: String) {
        id = UUID()
        self.level = level
        self.title = title
        self.anchor = anchor
    }
}
