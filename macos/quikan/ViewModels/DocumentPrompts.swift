import AppKit
import UniformTypeIdentifiers

/// Closing and quitting go ahead only on `.saved`.
enum SaveOutcome: Equatable {
    case saved
    case cancelled
    /// Nothing was written; `errorMessage` says why.
    case failed
}

enum UnsavedChangesChoice {
    case save
    case discard
    case cancel
}

/// Tests answer these modal questions with a fake.
@MainActor
protocol DocumentPrompts {
    func chooseSaveURL(suggestedName: String) -> URL?
    func askAboutUnsavedChanges(name: String, folder: URL?) -> UnsavedChangesChoice
    func confirmReplacing(_ target: URL, modified: Date?) -> Bool
}

struct AppKitDocumentPrompts: DocumentPrompts {
    func chooseSaveURL(suggestedName: String) -> URL? {
        let panel = NSSavePanel()
        panel.allowedContentTypes = [.markdown]
        panel.nameFieldStringValue = suggestedName
        return panel.runModal() == .OK ? panel.url : nil
    }

    func confirmReplacing(_ target: URL, modified: Date?) -> Bool {
        let alert = NSAlert()
        alert.messageText = NSLocalizedString("replace_existing_file_title", comment: "")
        alert.informativeText = [target.lastPathComponent, modified?.formatted()].compactMap { $0 }.joined(separator: "\n")
        alert.addButton(withTitle: NSLocalizedString("cancel_button", comment: ""))
        alert.addButton(withTitle: NSLocalizedString("save_button", comment: ""))
        alert.alertStyle = .warning
        return alert.runModal() == .alertSecondButtonReturn
    }

    func askAboutUnsavedChanges(name: String, folder: URL?) -> UnsavedChangesChoice {
        let alert = NSAlert()
        alert.messageText = String(format: NSLocalizedString("unsaved_changes_title", comment: ""), name)
        alert.informativeText = [folder?.path, NSLocalizedString("unsaved_changes_message", comment: "")]
            .compactMap { $0 }.joined(separator: "\n\n")
        alert.addButton(withTitle: NSLocalizedString("save_button", comment: ""))
        alert.addButton(withTitle: NSLocalizedString("discard_button", comment: ""))
        alert.addButton(withTitle: NSLocalizedString("cancel_button", comment: ""))
        alert.alertStyle = .warning

        switch alert.runModal() {
        case .alertFirstButtonReturn: return .save
        case .alertSecondButtonReturn: return .discard
        default: return .cancel
        }
    }
}
