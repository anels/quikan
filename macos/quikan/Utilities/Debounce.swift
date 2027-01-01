import Foundation

/// Runs an action once a burst of calls pauses.
@MainActor
final class Debounce {
    /// The pause-after-typing wait, the same for both search panes.
    nonisolated static let typing: Duration = .milliseconds(150)

    private var action: (() -> Void)?
    private var wait: Task<Void, Never>?

    /// Replaces an action that is still waiting.
    func schedule(after delay: Duration = Debounce.typing, _ action: @escaping () -> Void) {
        cancel()
        self.action = action
        wait = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            self?.flush()
        }
    }

    /// Runs a waiting action now.
    /// - Returns: Whether there was one
    @discardableResult
    func flush() -> Bool {
        guard let action else { return false }
        cancel()
        action()
        return true
    }

    func cancel() {
        wait?.cancel()
        wait = nil
        action = nil
    }
}
