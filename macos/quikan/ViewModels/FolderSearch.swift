import Combine
import Foundation

/// Find in Folder: the query, and what was found so far. Each file's hits show
/// as they come, and a new query drops the search under way.
@MainActor
final class FolderSearch: ObservableObject {
    @Published var query = "" {
        didSet { if query != oldValue { start() } }
    }
    @Published private(set) var results: [FolderIndex.FileHits] = []
    @Published private(set) var isSearching = false
    /// There are more hits than are listed.
    @Published private(set) var isCut = false
    /// The command asked for the field; the view takes the focus and clears it.
    @Published var wantsFocus = false

    var lineCount: Int { results.reduce(0) { $0 + $1.hits.count } }
    var hitCount: Int { results.lazy.flatMap(\.hits).reduce(0) { $0 + $1.matchCount } }
    var hasQuery: Bool { !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    private var folder: FolderIndex?
    private var task: Task<Void, Never>?
    private let delay: Duration

    init(delay: Duration = .milliseconds(200)) {
        self.delay = delay
    }

    deinit {
        task?.cancel()
    }

    /// Another folder, or none, starts without a query.
    func use(_ folder: FolderIndex?) {
        guard folder != self.folder else { return }
        self.folder = folder
        query = ""
        wantsFocus = false
    }

    func refreshAfterSave(_ url: URL) {
        guard hasQuery, folder?.path(of: url) != nil else { return }
        start(refreshing: true)
    }

    private func start(refreshing: Bool = false) {
        task?.cancel()
        // Keep row identities and the reader's place while refreshing the same query.
        if !refreshing {
            results = []
            isCut = false
        }
        guard let folder, let expression = EditorSearchController.expression(for: query) else {
            isSearching = false
            return
        }
        isSearching = true
        task = Task { [weak self, delay] in
            if !refreshing { try? await Task.sleep(for: delay) }
            guard !Task.isCancelled else { return }
            let (files, found) = AsyncStream.makeStream(of: FolderIndex.FileHits.self)
            let search = Task.detached(priority: .userInitiated) {
                defer { found.finish() }
                return folder.search(for: expression, isCancelled: { Task.isCancelled }) { found.yield($0) }
            }
            await withTaskCancellationHandler {
                var updated: [FolderIndex.FileHits] = []
                for await file in files {
                    guard !Task.isCancelled else { return }
                    if refreshing { updated.append(file) } else { self?.results.append(file) }
                }
                let isCut = await search.value
                guard !Task.isCancelled else { return }
                if refreshing { self?.results = updated }
                self?.isCut = isCut
                self?.isSearching = false
            } onCancel: {
                search.cancel()
            }
        }
    }

    /// Until the search has ended, for tests.
    func settled() async {
        await task?.value
    }
}
