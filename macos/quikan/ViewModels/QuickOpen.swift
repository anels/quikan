import Combine
import Foundation

/// Open Quickly: the files of the folder ranked for what is typed.
@MainActor
final class QuickOpen: ObservableObject {
    @Published var query = "" {
        didSet {
            guard query != oldValue else { return }
            matches = ranked()
            selection = 0
        }
    }
    @Published var selection = 0
    @Published private(set) var matches: [FolderIndex.Entry] = []
    /// nil until the folder has been read once.
    private var files: FileList?

    /// The folder was read again. The selection stays on its file.
    func use(_ files: FileList?) {
        guard files != self.files else { return }
        let selected = matches.indices.contains(selection) ? matches[selection] : nil
        self.files = files
        matches = ranked()
        selection = selected.flatMap(matches.firstIndex) ?? 0
    }

    private func ranked() -> [FolderIndex.Entry] {
        files?.ranked(for: query) ?? []
    }
}
