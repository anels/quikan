import Combine
import Foundation

/// The folder open in a window: its tree, and the list the filter works on.
/// The disk is read off the main thread, and an answer that comes after the
/// folder was replaced is dropped.
@MainActor
final class FolderViewModel: ObservableObject {
    struct Row: Identifiable, Equatable {
        let entry: FolderIndex.Entry
        let depth: Int
        var isExpanded = false
        var id: String { entry.id }
    }

    /// nil while no folder is open.
    @Published private(set) var index: FolderIndex?
    /// The contents of each folder read so far, by its path; "" is the root.
    @Published private(set) var levels: [String: [FolderIndex.Entry]] = [:]
    @Published private(set) var expanded: Set<String> = []
    /// Every file of the folder. nil until something asked for it and it was read:
    /// the tree alone needs no walk through a large folder.
    @Published private(set) var files: FileList? {
        didSet { matches = ranked() }
    }
    @Published var filter = "" {
        didSet {
            if !trimmedFilter.isEmpty { readFilesOnce() }
            matches = ranked()
        }
    }
    /// The files the filter leaves. Kept, as a view asks for its rows more often than they change.
    private var matches: [FolderIndex.Entry] = []
    @Published var errorMessage: String?

    private var levelReads: [String: Task<Void, Never>] = [:]
    /// The reads under way that say so when they fail.
    private var asked: Set<String> = []
    private var walk: Task<Void, Never>?
    private var walksAgain = false

    /// A closed window needs no more of a large folder.
    deinit {
        levelReads.values.forEach { $0.cancel() }
        walk?.cancel()
    }

    var trimmedFilter: String { filter.trimmingCharacters(in: .whitespacesAndNewlines) }

    // MARK: - The folder

    func open(_ folder: URL) {
        close()
        index = FolderIndex(root: folder.standardizedFileURL)
        read("")
    }

    func close() {
        levelReads.values.forEach { $0.cancel() }
        levelReads = [:]
        asked = []
        walk?.cancel()
        walk = nil
        walksAgain = false
        index = nil
        levels = [:]
        expanded = []
        files = nil
        filter = ""
    }

    /// Reads again what is on show. Nothing watches the folder, so this runs when
    /// the window comes to the front and after a file was saved under a new name.
    func refresh() {
        guard index != nil else { return }
        read("", isAsked: false)
        for folder in expanded { read(folder, isAsked: false) }
        if files != nil || walk != nil { readFiles() }
    }

    // MARK: - The tree

    func toggle(_ folder: String) {
        if expanded.remove(folder) == nil {
            expanded.insert(folder)
            read(folder)
        }
    }

    /// The tree as shown, or with a filter the matching files in one list.
    var rows: [Row] {
        guard trimmedFilter.isEmpty else {
            return matches.map { Row(entry: $0, depth: 0) }
        }
        var rows: [Row] = []
        func add(_ folder: String, _ depth: Int) {
            for entry in levels[folder] ?? [] {
                let isExpanded = entry.isFolder && expanded.contains(entry.path)
                rows.append(Row(entry: entry, depth: depth, isExpanded: isExpanded))
                if isExpanded { add(entry.path, depth + 1) }
            }
        }
        add("", 0)
        return rows
    }

    private func ranked() -> [FolderIndex.Entry] {
        trimmedFilter.isEmpty ? [] : files?.ranked(for: filter) ?? []
    }

    /// `isAsked` is false for a read the reader did not ask for: when it fails,
    /// the tree stays as it is and nothing is said. One that takes the place of a
    /// read that was asked for speaks for it.
    private func read(_ folder: String, isAsked: Bool = true) {
        guard let index else { return }
        levelReads[folder]?.cancel()
        if isAsked { asked.insert(folder) }
        levelReads[folder] = Task { [weak self] in
            let result = await Self.offMain { Result { try index.children(of: folder) } }
            guard !Task.isCancelled, let self else { return }
            self.levelReads[folder] = nil
            let isAsked = self.asked.remove(folder) != nil
            switch result {
            case .success(let entries):
                if self.levels[folder] != entries { self.levels[folder] = entries }
            case .failure(let error) where isAsked:
                self.expanded.remove(folder)
                self.errorMessage = error.localizedDescription
            case .failure:
                break
            }
        }
    }

    // MARK: - The list of files

    private func readFilesOnce() {
        if files == nil, walk == nil { readFiles() }
    }

    /// One walk at a time. A file can be new since the one under way passed its
    /// folder, so that is followed by another.
    func readFiles() {
        guard let index else { return }
        guard walk == nil else { return walksAgain = true }
        walk = Task { [weak self, files] in
            let found = await Self.offMain {
                let found = index.files(isCancelled: { Task.isCancelled })
                return Task.isCancelled || found == files?.files ? files : FileList(found)
            }
            guard !Task.isCancelled, let self else { return }
            self.walk = nil
            if self.files != found { self.files = found }
            if self.walksAgain {
                self.walksAgain = false
                self.readFiles()
            }
        }
    }

    /// Until nothing is being read, for tests.
    func settled() async {
        while let task = levelReads.values.first ?? walk { await task.value }
    }

    /// Runs `work` on another thread and cancels it with the task that waits.
    private static func offMain<Value: Sendable>(_ work: @escaping @Sendable () -> Value) async -> Value {
        let task = Task.detached(priority: .userInitiated, operation: work)
        return await withTaskCancellationHandler { await task.value } onCancel: { task.cancel() }
    }
}
