import AppKit

/// Lets Finder or the Dock reopening a file bring its existing window to the
/// front.
final class DocumentWindowRegistry {
    static let shared = DocumentWindowRegistry()

    /// The tab identifier shared by document windows. The WindowGroup's first
    /// window and windows made by AppDelegate default differently, and without
    /// matching, "Merge All Windows" would strand the first window.
    static let tabbingIdentifier: NSWindow.TabbingIdentifier = "Quikan.document"

    private final class Entry {
        let urlProvider: () -> URL?
        init(urlProvider: @escaping () -> URL?) {
            self.urlProvider = urlProvider
        }
    }

    /// Windows are held weakly (closed windows disappear on their own).
    private let entries = NSMapTable<NSWindow, Entry>(keyOptions: .weakMemory, valueOptions: .strongMemory)

    /// Records the file a window shows. A nil `url` (no file) clears the record.
    func register(window: NSWindow, url: URL?) {
        if url != nil {
            register(window: window) { url }
        } else {
            entries.removeObject(forKey: window)
        }
    }

    /// Records a window with a urlProvider consulted on every lookup, so the
    /// match always sees the current file even after the window's contents
    /// change later.
    func register(window: NSWindow, urlProvider: @escaping () -> URL?) {
        entries.setObject(Entry(urlProvider: urlProvider), forKey: window)
    }

    /// Whether registered as a document window (to tell Help and Settings windows apart).
    func contains(_ window: NSWindow) -> Bool {
        entries.object(forKey: window) != nil
    }

    func window(for url: URL) -> NSWindow? {
        let target = Self.key(for: url)
        let enumerator = entries.keyEnumerator()
        while let window = enumerator.nextObject() as? NSWindow {
            if let current = entries.object(forKey: window)?.urlProvider(), Self.key(for: current) == target {
                return window
            }
        }
        return nil
    }

    /// The key that absorbs symlink and ".." differences for same-file checks.
    static func key(for url: URL) -> String {
        url.standardizedFileURL.resolvingSymlinksInPath().path
    }
}
