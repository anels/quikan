import AppKit
import Combine

/// A bookmark follows its file or folder through a move or a rename.
enum Bookmark {
    static func data(for url: URL) -> Data? {
        try? url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil)
    }

    /// nil while the item is away. A volume that is not mounted stays so: no
    /// prompt, no mount. `isStale` asks for the bookmark to be made again.
    static func resolve(_ data: Data) -> (url: URL, isStale: Bool)? {
        var isStale = false
        guard let url = try? URL(
            resolvingBookmarkData: data,
            options: [.withoutUI, .withoutMounting],
            relativeTo: nil,
            bookmarkDataIsStale: &isStale
        ) else { return nil }
        return (url, isStale)
    }
}

/// The folders opened last, the latest first, for File > Open Recent Folder. Like
/// RecentDocuments, read again on every activation: one can be renamed, or come back
/// with its volume.
@MainActor
final class RecentFolders: ObservableObject {
    static let shared = RecentFolders(
        defaults: OpenDocumentStore.sharedDefaults(isTesting: TestEnvironment.isRunningUnitTests, name: "RecentFolders")
    )
    static let limit = 10

    @Published private(set) var urls: [URL] = []

    private let defaults: UserDefaults
    private let key = "recentFolderBookmarks"
    private var didBecomeActiveObserver: AnyCancellable?

    init(defaults: UserDefaults, notificationCenter: NotificationCenter = .default) {
        self.defaults = defaults
        reload()
        didBecomeActiveObserver = notificationCenter
            .publisher(for: NSApplication.didBecomeActiveNotification)
            .sink { [weak self] _ in self?.reload() }
    }

    private func reload() {
        let latest = bookmarks.compactMap { Bookmark.resolve($0)?.url }
        if latest != urls { urls = latest }
    }

    private var bookmarks: [Data] {
        defaults.array(forKey: key) as? [Data] ?? []
    }

    func note(_ folder: URL) {
        guard let data = Bookmark.data(for: folder) else { return }
        // A folder that is away keeps its place in the stored list.
        let same = DocumentWindowRegistry.key(for: folder)
        let others = bookmarks.filter { stored in
            Bookmark.resolve(stored).map { DocumentWindowRegistry.key(for: $0.url) != same } ?? true
        }
        store([data] + others)
    }

    func clear() {
        store([])
    }

    private func store(_ list: [Data]) {
        defaults.set(Array(list.prefix(Self.limit)), forKey: key)
        reload()
    }
}
