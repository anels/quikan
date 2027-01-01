import SwiftUI

/// The facts command enablement depends on. Small on purpose: the menu bar and
/// the command palette each build one from what they can see, and every
/// command's enablement is a pure function of it.
struct CommandState: Equatable {
    var hasDocument = false
    /// The document is backed by a file on disk (false for an unsaved new document).
    var hasFileURL = false
    var isReadOnly = false
    var isEditorMode = false
    var hasFolder = false
    var canGoBack = false
    var canGoForward = false
}

/// A real shortcut kept as data. The menu's keyboardShortcut and the palette's
/// display string are both derived from it, so they cannot drift.
struct CommandShortcut: Equatable {
    let key: KeyEquivalent
    let modifiers: EventModifiers

    init(_ key: KeyEquivalent, _ modifiers: EventModifiers = .command) {
        self.key = key
        self.modifiers = modifiers
    }

    var keyboardShortcut: KeyboardShortcut {
        KeyboardShortcut(key, modifiers: modifiers)
    }

    /// macOS order: control, option, shift, command, then the key ("⇧⌘S").
    var display: String {
        var text = ""
        if modifiers.contains(.control) { text += "⌃" }
        if modifiers.contains(.option) { text += "⌥" }
        if modifiers.contains(.shift) { text += "⇧" }
        if modifiers.contains(.command) { text += "⌘" }
        switch key {
        case .upArrow: text += "↑"
        case .downArrow: text += "↓"
        default: text += String(key.character).uppercased()
        }
        return text
    }
}

/// What a command does, the same from the menu bar and the palette.
enum CommandAction: Equatable {
    /// Goes to the key window's DocumentSession.
    case document(DocumentCommand)
    case closeWindow
    case showHelp
    case checkForUpdates

    /// - Parameter openHelp: opening a window takes the caller's environment.
    @MainActor
    func perform(openHelp: () -> Void) {
        switch self {
        case .document(let command): DocumentSession.send(command)
        case .closeWindow: NSApp.keyWindow?.performClose(nil)
        case .showHelp: openHelp()
        case .checkForUpdates: Task { await UpdateChecker.shared.checkForUpdates() }
        }
    }
}

struct CommandSurfaces: OptionSet {
    let rawValue: Int
    static let menu = CommandSurfaces(rawValue: 1)
    static let palette = CommandSurfaces(rawValue: 2)
    static let both: CommandSurfaces = [.menu, .palette]
}

struct AppCommand: Identifiable {
    /// Also the Localizable.strings key of the title.
    let id: String
    let shortcut: CommandShortcut?
    let surfaces: CommandSurfaces
    let action: CommandAction
    let isEnabled: (CommandState) -> Bool

    var title: String { NSLocalizedString(id, comment: "") }
}

/// The one command table read by the menu bar (QuikanApp) and the command palette
/// (ContentView). Order here is the palette order. Dynamic items (Open Recent,
/// the theme list) are not commands and stay where they are built.
enum AppCommands {
    private static let always: (CommandState) -> Bool = { _ in true }
    private static let needsDocument: (CommandState) -> Bool = { $0.hasDocument }
    private static let needsFile: (CommandState) -> Bool = { $0.hasFileURL }
    private static let needsWritableDocument: (CommandState) -> Bool = { $0.hasDocument && !$0.isReadOnly }

    private static func command(
        _ id: String,
        _ shortcut: CommandShortcut?,
        _ action: CommandAction,
        surfaces: CommandSurfaces = .both,
        enabled: @escaping (CommandState) -> Bool = always
    ) -> AppCommand {
        AppCommand(id: id, shortcut: shortcut, surfaces: surfaces, action: action, isEnabled: enabled)
    }

    static let all: [AppCommand] = [
        command("New", CommandShortcut("n"), .document(.new)),
        command("Open…", CommandShortcut("o"), .document(.open)),
        command("Open Folder…", CommandShortcut("o", [.command, .option]), .document(.openFolder)),
        command("Open Quickly…", CommandShortcut("o", [.command, .shift]), .document(.openQuickly)),
        command("Close Folder", nil, .document(.closeFolder), enabled: { $0.hasFolder }),
        command("Reload", CommandShortcut("r"), .document(.reload), enabled: needsDocument),
        command("Save", CommandShortcut("s"), .document(.save), enabled: needsWritableDocument),
        command("Save As…", CommandShortcut("s", [.command, .shift, .option]), .document(.saveAs), enabled: needsDocument),
        command("Duplicate", CommandShortcut("s", [.command, .shift]), .document(.duplicate), enabled: needsDocument),
        command("Rename…", nil, .document(.rename), enabled: needsFile),
        command("Move To…", nil, .document(.move), enabled: needsFile),
        command("Close", CommandShortcut("w"), .closeWindow),
        command("Toggle Editor Mode", CommandShortcut("e"), .document(.toggleEditor)),
        command("Toggle Sidebar", CommandShortcut("s", [.command, .control]), .document(.toggleSidebar)),
        command("Back", CommandShortcut("["), .document(.back), enabled: { $0.canGoBack }),
        command("Forward", CommandShortcut("]"), .document(.forward), enabled: { $0.canGoForward }),
        command("Next Section", CommandShortcut(.downArrow, .option), .document(.nextSection), enabled: needsDocument),
        command("Previous Section", CommandShortcut(.upArrow, .option), .document(.previousSection), enabled: needsDocument),
        command("Increase Font Size", CommandShortcut("+"), .document(.increaseFontSize)),
        command("Decrease Font Size", CommandShortcut("-"), .document(.decreaseFontSize)),
        command("Reset Font Size", CommandShortcut("0"), .document(.resetFontSize)),
        command("Find…", CommandShortcut("f"), .document(.find), enabled: needsDocument),
        command("Find and Replace…", CommandShortcut("f", [.command, .option]), .document(.findAndReplace), enabled: needsDocument),
        // Palette only: acts on the editor caret, which the menu cannot see.
        command("Insert Link", nil, .document(.insertLink), surfaces: .palette, enabled: { $0.hasDocument && !$0.isReadOnly && $0.isEditorMode }),
        command("Find in Folder…", CommandShortcut("f", [.command, .shift]), .document(.findInFolder), enabled: { $0.hasFolder }),
        command("Find Next", CommandShortcut("g"), .document(.findNext), enabled: needsDocument),
        command("Find Previous", CommandShortcut("g", [.command, .shift]), .document(.findPrevious), enabled: needsDocument),
        command("Export as PDF…", CommandShortcut("p", [.command, .shift]), .document(.export(.pdf)), enabled: needsDocument),
        command("Export as HTML…", CommandShortcut("e", [.command, .shift]), .document(.export(.html)), enabled: needsDocument),
        command("Print…", CommandShortcut("p"), .document(.export(.print)), enabled: needsDocument),
        command("quikan Help", nil, .showHelp),
        command("Check for Updates…", nil, .checkForUpdates),
        // Menu only: the palette is already open when you could pick it.
        command("Command Palette…", CommandShortcut("k"), .document(.showPalette), surfaces: .menu),
    ]

    static func command(withID id: String) -> AppCommand {
        guard let found = all.first(where: { $0.id == id }) else {
            preconditionFailure("Unknown command id: \(id)")
        }
        return found
    }

    static var paletteCommands: [AppCommand] { all.filter { $0.surfaces.contains(.palette) } }
}
