import Foundation

/// If the content itself crashes the WebContent process, re-rendering it on
/// recovery would crash again forever. Pure state, so tests can fabricate
/// timestamps.
struct CrashLoopGuard {
    enum Verdict: Equatable {
        case recover
        /// Over budget: reload once more, without the content that keeps crashing.
        case resetAndReload
        /// Still over budget after that reload: stop; nothing reloads on its own.
        case halt
    }

    let maxConsecutiveFailures = 3
    let failureWindow: Duration = .seconds(10)

    private(set) var consecutiveFailures = 0
    private(set) var lastFailureTime: ContinuousClock.Instant?
    /// Cleared only by `resume()`.
    private(set) var isHalted = false

    var hasFailures: Bool { consecutiveFailures != 0 || lastFailureTime != nil }

    /// Failures further apart than the window start a new count.
    mutating func recordFailure(now: ContinuousClock.Instant) -> Verdict {
        if let last = lastFailureTime, now >= last, now - last < failureWindow {
            consecutiveFailures += 1
        } else {
            consecutiveFailures = 1
        }
        lastFailureTime = now

        guard consecutiveFailures <= maxConsecutiveFailures else {
            if consecutiveFailures == maxConsecutiveFailures + 1 { return .resetAndReload }
            isHalted = true
            return .halt
        }
        return .recover
    }

    /// Does not leave the halted state.
    mutating func recordSuccess() {
        consecutiveFailures = 0
        lastFailureTime = nil
    }

    mutating func resume() {
        isHalted = false
        recordSuccess()
    }
}
