import Foundation

/// The menu belongs to no window, so each window reports here when it becomes
/// key, loses key, changes state or closes.
@MainActor
final class KeyDocumentState: ObservableObject {
    static let shared = KeyDocumentState()

    /// Whether the key window's document is read-only; false when the key window is not a document (Help, Settings).
    @Published private(set) var isReadOnly = false

    /// The DocumentViewModel whose window reported the current value.
    private weak var owner: AnyObject?

    /// Reports the state of the window showing `owner`'s document. A report
    /// from a window that lost key restores the value only when that window is
    /// the owner of the current value (ignored when another window went key
    /// first).
    func update(owner: AnyObject, isKey: Bool, isReadOnly: Bool) {
        if isKey {
            self.owner = owner
            setReadOnly(isReadOnly)
        } else if self.owner === owner {
            self.owner = nil
            setReadOnly(false)
        }
    }

    func windowClosed(owner: AnyObject) {
        update(owner: owner, isKey: false, isReadOnly: false)
    }

    // Called on every window update, so assign only on change to keep the menu from rebuilding
    private func setReadOnly(_ value: Bool) {
        if isReadOnly != value {
            isReadOnly = value
        }
    }
}
