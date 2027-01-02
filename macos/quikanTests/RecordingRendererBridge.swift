import Foundation
@testable import Quikan

/// In-memory RendererBridge: records every command in call order, touching
/// no web process. Lets the render and recovery state machine run in a plain
/// unit test with no WebKit timing.
@MainActor
final class RecordingRendererBridge: RendererBridge {
    private(set) var commands: [RendererCommand] = []

    func send(_ command: RendererCommand) {
        commands.append(command)
    }

    var onReplace: ((@escaping @MainActor (ReadingPosition) -> Void) -> Void)?

    func replaceDocument(captureOutgoing: @escaping @MainActor (ReadingPosition) -> Void) {
        onReplace?(captureOutgoing)
        send(.newDocument)
    }

    var onCancel: ((@escaping @MainActor () -> Void) -> Void)?

    func cancelReadingSave(completion: @escaping @MainActor () -> Void) {
        if let onCancel { onCancel(completion) } else { completion() }
    }

    var onReturn: ((ReadingPosition, @MainActor (ReadingPosition?) -> Void) -> Void)?

    func returnToPlace(_ position: ReadingPosition, completion: @escaping @MainActor (ReadingPosition?) -> Void) {
        if let onReturn { onReturn(position, completion) } else { completion(nil) }
    }

    func clear() {
        commands.removeAll()
    }

    var drawnContent: [String] {
        commands.compactMap {
            if case .setContent(let markdown, _, _) = $0 { return markdown }
            return nil
        }
    }

    func contains(where predicate: (RendererCommand) -> Bool) -> Bool {
        commands.contains(where: predicate)
    }

    func firstIndex(where predicate: (RendererCommand) -> Bool) -> Int? {
        commands.firstIndex(where: predicate)
    }
}
