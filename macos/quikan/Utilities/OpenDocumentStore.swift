import Foundation

/// Stores the list of open documents to restore at the next launch. Files are
/// held as bookmarks, so moves and renames stay tracked.
final class OpenDocumentStore {
    /// The test host runs with the production bundle id, so during tests the
    /// list goes to an emptied throwaway suite, not the user's restore list.
    static let shared = OpenDocumentStore(
        defaults: sharedDefaults(isTesting: TestEnvironment.isRunningUnitTests)
    )

    static func sharedDefaults(isTesting: Bool, name: String = "OpenDocumentStore") -> UserDefaults {
        let testSuite = "com.quikan.app.tests.\(name)"
        guard isTesting, let defaults = UserDefaults(suiteName: testSuite) else {
            return .standard
        }
        defaults.removePersistentDomain(forName: testSuite)
        return defaults
    }

    private struct Entry {
        let data: Data
        /// nil while the bookmark does not resolve (the file is away); the
        /// entry is kept so it can come back.
        let url: URL?
    }

    private let defaults: UserDefaults
    private let listKey = "openDocumentBookmarks"
    /// The key of the old version that stored a single entry; for carrying over when the list is empty.
    private let legacyKey = "lastOpenedBookmark"
    /// The folder open beside a document, as a bookmark by the document's path.
    /// Apart from the list, which older versions read.
    private let foldersKey = "openDocumentFolders"
    private var didClaimLaunchURLs = false
    /// The list holds a file of this launch, so it is no longer only the last session's.
    private var hasAdded = false
    /// The files kept in the list for the next launch when the last window
    /// closes. Once another file is opened from the welcome window, the closed
    /// one drops out of the list.
    private var keptAfterCloseKey: String?

    /// True while quitting; keeps the quit-time window closures from emptying the list.
    var isTerminating = false

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    func add(url: URL) {
        hasAdded = true
        let url = url.withoutFragment
        var entries = loadEntries()
        let target = Self.key(for: url)
        var changed = false
        if let kept = keptAfterCloseKey {
            keptAfterCloseKey = nil
            if kept != target {
                entries.removeAll { Self.key(of: $0) == kept }
                changed = true
            }
        }
        if !entries.contains(where: { Self.key(of: $0) == target }),
           let data = Bookmark.data(for: url) {
            entries.append(Entry(data: data, url: url))
            changed = true
        }
        if changed {
            saveEntries(entries)
        }
    }

    /// Kept when nothing else could be restored, so the last closed file opens
    /// again next launch.
    func remove(url: URL) {
        guard !isTerminating else { return }
        let target = Self.key(for: url)
        let entries = loadEntries()
        let remaining = entries.filter { Self.key(of: $0) != target }
        guard remaining.contains(where: { $0.url.map(Self.canReopen) ?? false }) else {
            keptAfterCloseKey = target
            return
        }
        saveEntries(remaining)
    }

    /// Remembers the folder open in the document's window, nil for none. One that is
    /// away could not be opened with the document, and is kept for when it is back.
    func setFolder(_ folder: URL?, for document: URL) {
        let entries = loadEntries()
        var folders = storedFolders
        let key = Self.key(for: document.withoutFragment)
        if folder == nil, let stored = folders[key], Bookmark.resolve(stored) == nil { return }
        folders[key] = folder.flatMap(Bookmark.data(for:))
        saveFolders(folders, for: entries)
    }

    /// nil also while the folder is away, on a volume that is not mounted for one.
    func folder(for document: URL) -> URL? {
        _ = loadEntries() // A renamed document takes its folder along.
        guard let data = storedFolders[Self.key(for: document.withoutFragment)],
              let folder = Bookmark.resolve(data)?.url,
              (try? folder.resourceValues(forKeys: [.isDirectoryKey]))?.isDirectory == true else { return nil }
        return folder
    }

    private var storedFolders: [String: Data] {
        defaults.dictionary(forKey: foldersKey) as? [String: Data] ?? [:]
    }

    /// A folder goes with its document when that leaves the list.
    private func saveFolders(_ folders: [String: Data], for entries: [Entry]) {
        let kept = Set(entries.compactMap(Self.key(of:)))
        defaults.set(folders.filter { kept.contains($0.key) }, forKey: foldersKey)
    }

    /// Returns the files to restore at launch. Yields a value once per launch,
    /// then empty. Files that no longer exist or are in the Trash are left out,
    /// and stay in the list for when they are back.
    func claimLaunchURLs() -> [URL] {
        guard !didClaimLaunchURLs else { return [] }
        didClaimLaunchURLs = true
        return loadEntries().compactMap(\.url).filter(Self.canReopen)
    }

    /// A bookmark follows its file into the Trash: `.Trash` in the home and iCloud
    /// Drive folders, `.Trashes` at the top of other volumes.
    private static func canReopen(_ url: URL) -> Bool {
        FileManager.default.fileExists(atPath: url.path)
            && !url.pathComponents.contains { $0 == ".Trash" || $0 == ".Trashes" }
    }

    /// For when files are not reopened: without it, the files of every session
    /// would pile up until they are. Does nothing once this launch has begun.
    func forgetEarlierSessions() {
        guard !didClaimLaunchURLs, !hasAdded else { return }
        didClaimLaunchURLs = true
        defaults.removeObject(forKey: listKey)
        defaults.removeObject(forKey: legacyKey)
        defaults.removeObject(forKey: foldersKey)
    }

    private static func key(of entry: Entry) -> String? {
        // A deleted file's bookmark does not resolve but still records its path.
        entry.url.map { key(for: $0) } ?? recordedKey(of: entry.data)
    }

    /// The key of the path the file had when the bookmark was made.
    private static func recordedKey(of bookmark: Data) -> String? {
        URL.resourceValues(forKeys: [.pathKey], fromBookmarkData: bookmark)?.path
            .map { key(for: URL(fileURLWithPath: $0)) }
    }

    private static func key(for url: URL) -> String {
        // The registry key drops "/private" only while the file exists.
        let key = DocumentWindowRegistry.key(for: url)
        return key.hasPrefix("/private/") ? String(key.dropFirst("/private".count)) : key
    }

    private func loadEntries() -> [Entry] {
        var blobs = (defaults.array(forKey: listKey) as? [Data]) ?? []
        if blobs.isEmpty, let legacy = defaults.data(forKey: legacyKey), !legacy.isEmpty {
            blobs = [legacy]
        }
        var refreshed = false
        var folders = storedFolders
        let entries = blobs.map { data -> Entry in
            guard let (url, isStale) = Bookmark.resolve(data) else { return Entry(data: data, url: nil) }
            // A stale flag or another path means the file moved or renamed since
            // it was recorded; re-record from the resolved URL so the new location
            // stays tracked, as the bookmark contract promises. Its folder is
            // stored by its path and moves along.
            let (recorded, key) = (Self.recordedKey(of: data), Self.key(for: url))
            let hasMoved = recorded != nil && recorded != key
            if isStale || hasMoved, let fresh = Bookmark.data(for: url) {
                refreshed = true
                if hasMoved, let recorded, let folder = folders.removeValue(forKey: recorded) {
                    folders[key] = folders[key] ?? folder
                }
                return Entry(data: fresh, url: url)
            }
            return Entry(data: data, url: url)
        }
        if refreshed {
            if !folders.isEmpty { defaults.set(folders, forKey: foldersKey) }
            saveEntries(entries)
        }
        return entries
    }

    private func saveEntries(_ entries: [Entry]) {
        defaults.set(entries.map(\.data), forKey: listKey)
        let folders = storedFolders
        if !folders.isEmpty { saveFolders(folders, for: entries) }
    }
}
