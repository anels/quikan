import Foundation

/// The matches one pane reports for the search bar's query.
struct SearchStatus: Equatable {
    /// The current match number (1-based); 0 when there is no match
    var current: Int
    var total: Int
    var section: String? = nil
    var anchor: String? = nil
}

/// The search bar's query in the preview. The page finds and counts; this keeps
/// what it was asked, because a renderer that loads again has forgotten.
@MainActor
final class PreviewSearch: ObservableObject {
    /// nil from the moment the query changes until the page reports back.
    @Published private(set) var status: SearchStatus?

    private(set) var query = ""
    /// While the editor is the search target, the preview only highlights.
    private var scrolls = true
    /// Only the outline indicator follows a hit. Preserve the actual reading position.
    var activeAnchor: String? { scrolls ? status?.anchor : nil }
    /// The typed query still waiting for a pause.
    private(set) var pendingQuery: String?
    private let typing = Debounce()

    /// Reaches the page, or does nothing while there is none.
    private let send: (RendererCommand) -> Void

    init(send: @escaping (RendererCommand) -> Void) {
        self.send = send
    }

    /// Input into the search bar. Search after typing pauses instead of
    /// scanning the whole text per character; clearing the query removes the
    /// highlight immediately.
    func searchAsTyped(_ query: String, scroll: Bool = true, delay: Duration = Debounce.typing) {
        guard !query.isEmpty else {
            clear()
            return
        }
        pendingQuery = query
        scrolls = scroll
        typing.schedule(after: delay) { [weak self] in self?.search(query, scroll: scroll) }
    }

    /// - Parameter scroll: false only highlights the matches and keeps the reading position.
    func search(_ query: String, scroll: Bool = true) {
        guard !query.isEmpty else {
            clear()
            return
        }
        stopWaiting()
        self.query = query
        scrolls = scroll
        status = nil
        send(.search(query: query, scroll: scroll))
    }

    /// Pressed right after typing, moves to the first match for the not-yet-searched query.
    func findNext() {
        guard !typing.flush(), !query.isEmpty else { return }
        send(.searchNext)
    }

    func findPrevious() {
        guard !typing.flush(), !query.isEmpty else { return }
        send(.searchPrevious)
    }

    func clear() {
        stopWaiting()
        query = ""
        status = nil
        send(.clearSearch)
    }

    /// For a page that has just loaded. A query waiting for typing to pause
    /// runs instead: searching the older one would cancel it.
    func searchAgain() {
        let query = pendingQuery ?? query
        if !query.isEmpty { search(query, scroll: scrolls) }
    }

    func resultsChanged(_ status: SearchStatus) {
        // A result that arrives after the search closed must not refresh the count
        guard !query.isEmpty else { return }
        self.status = status
    }

    private func stopWaiting() {
        typing.cancel()
        pendingQuery = nil
    }
}
