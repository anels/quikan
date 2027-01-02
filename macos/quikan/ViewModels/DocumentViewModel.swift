import Combine
import SwiftUI
import UniformTypeIdentifiers

@MainActor
final class DocumentViewModel: ObservableObject {
    /// A completed write can affect folder searches in other windows too.
    static let didSave = PassthroughSubject<URL, Never>()

    @Published var text: String = "" { didSet { textRevision += 1 } }
    private(set) var textRevision = 0
    @Published var fileURL: URL?
    @Published var errorMessage: String? {
        didSet { isRecoveryNotice = false }
    }
    private var isRecoveryNotice = false
    @Published var isDirty: Bool = false
    @Published var hasDocument: Bool = false
    /// The file on screen cannot be written (locked in Finder, or not writable). False for a new document.
    @Published private(set) var isReadOnly: Bool = false
    enum ExternalChange { case contents, target }
    @Published private(set) var externalChange: ExternalChange?
    var externalChangePending: Bool { externalChange != nil }

    /// Counts the reloads the reader asked for, which load the pictures again even when the text is the same.
    @Published private(set) var forcedReloads = 0

    /// Pre-fills the save panel on first save (for duplicated documents).
    var suggestedFileName: String?
    private var disk = DiskSnapshot()
    private var savedText: String? = ""
    private var overwriteVersion: (target: URL, bytes: Data?)?

    /// Switches in Settings > General. Both default to on when unset.
    nonisolated static let restoreOnLaunchKey = "restoreLastFile"
    nonisolated static let autoReloadKey = "autoReload"

    private let fileWatcher = FileWatcher()
    private let openDocumentStore: OpenDocumentStore
    private let settings: UserDefaults
    private let recentDocuments: RecentDocuments
    private let prompts: DocumentPrompts
    private let writeDocument: (String, URL) throws -> Void

    init(
        openDocumentStore: OpenDocumentStore = .shared,
        settings: UserDefaults = .standard,
        recentDocuments: RecentDocuments? = nil,
        prompts: DocumentPrompts? = nil,
        writeDocument: @escaping (String, URL) throws -> Void = { try DocumentViewModel.write($0, to: $1) }
    ) {
        self.writeDocument = writeDocument
        self.openDocumentStore = openDocumentStore
        self.settings = settings
        // .shared lives on the MainActor and cannot be a default argument (evaluated in a non-isolated context), so fill it in here
        self.recentDocuments = recentDocuments ?? .shared
        self.prompts = prompts ?? AppKitDocumentPrompts()
        fileWatcher.onChange = { [weak self] in
            Task { @MainActor in
                self?.fileDidChange()
            }
        }
    }

    /// An atomic write that keeps the old file's extended attributes (Finder
    /// tags among them) and permissions. Hard links still split, as they must
    /// with any rename into place.
    nonisolated static func write(_ text: String, to url: URL) throws {
        let files = FileManager.default
        guard files.fileExists(atPath: url.path) else {
            return try text.write(to: url, atomically: true, encoding: .utf8)
        }
        let folder = try files.url(for: .itemReplacementDirectory, in: .userDomainMask, appropriateFor: url, create: true)
        defer { try? files.removeItem(at: folder) }
        let replacement = folder.appendingPathComponent(url.lastPathComponent)
        try text.write(to: replacement, atomically: false, encoding: .utf8)
        _ = try files.replaceItemAt(url, withItemAt: replacement)
    }

    /// With auto-reload off the display is left alone (⌘R re-reads). The
    /// setting is read each time, so toggling applies at once.
    func fileDidChange() {
        // Even without re-reading, keep writability up to date
        refreshReadOnly()
        guard isEnabled(Self.autoReloadKey) else { return }
        reload()
    }

    private func isEnabled(_ key: String) -> Bool {
        // A launch argument (-autoReload NO and the like) arrives as a string, so read it with bool(forKey:)
        settings.object(forKey: key) == nil ? true : settings.bool(forKey: key)
    }

    var unchangedTarget: URL? {
        guard let target = disk.target else { return nil }
        let current = target.resolvingSymlinksInPath()
        return current == target || Self.isRespelled(target, as: current) ? current : nil
    }

    /// After a rename by letter case alone, of the file or a folder above it,
    /// the old path still leads to the file where the volume ignores case. The
    /// document takes the new spelling, as no link leads anywhere else.
    private func followCaseRename() {
        guard let url = fileURL, let target = disk.target else { return }
        let current = DiskSnapshot.resolvedTarget(for: url)
        guard current != target, Self.isRespelled(target, as: current) else { return }
        disk.target = current
        if overwriteVersion?.target == target { overwriteVersion?.target = current }
        let respelled = Self.spelledAsOnDisk(url)
        if respelled != url { follow(from: url, to: respelled) }
    }

    private weak var registeredWindow: NSWindow?

    func registerWindow(_ window: NSWindow) {
        registeredWindow = window
        // The display link can change while the window still shows its original target.
        DocumentWindowRegistry.shared.register(window: window) { self.unchangedTarget }
    }

    func openFile() {
        if let url = Self.chooseDocument() { open(url: url) }
    }

    static func chooseDocument() -> URL? {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = UTType.markdownFileTypes + [.plainText]
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = false

        return panel.runModal() == .OK ? panel.url : nil
    }

    /// File > Open. A window already showing a document, or a file open in
    /// another window, goes to another window (fronting it); otherwise it
    /// loads here.
    func open(url: URL) {
        if hasDocument || DocumentWindowRegistry.shared.window(for: url) != nil {
            NotificationCenter.default.post(name: .openDocumentInWindow, object: url)
        } else {
            load(url: url)
        }
    }

    /// A file picked in the window's folder takes the place of the document. A
    /// file open in another window is shown there. Returns whether this window
    /// shows the file now; the document stays when its changes are to be kept or
    /// the file cannot be read.
    @discardableResult
    func replace(with url: URL) -> Bool {
        guard DocumentWindowRegistry.shared.window(for: url) == nil else {
            NotificationCenter.default.post(name: .openDocumentInWindow, object: url)
            return false
        }
        guard confirmClose() else { return false }
        // Asked after the question: saving an untitled document gives it a file.
        let previous = fileURL
        guard load(url: url) else { return false }
        suggestedFileName = nil
        // Added before the old one is removed: the store never empties its list.
        if let previous { forget(previous, for: url) }
        return true
    }

    func forgetClosedDocument() {
        guard let fileURL,
              DocumentWindowRegistry.shared.window(for: unchangedTarget ?? fileURL) == nil else { return }
        openDocumentStore.remove(url: fileURL)
    }

    private func forget(_ previous: URL, for url: URL) {
        guard DocumentWindowRegistry.key(for: previous) != DocumentWindowRegistry.key(for: url) else { return }
        openDocumentStore.remove(url: previous)
    }

    /// Grows each time another document takes the window, unlike a reload.
    private(set) var documentNumber = 0
    var onFileOpened: (() -> Void)?

    @discardableResult
    func load(url: URL) -> Bool {
        errorMessage = nil
        // A write after the read must already have a watcher to report it.
        fileWatcher.start(url: url)

        do {
            let (snapshot, contents) = try DiskSnapshot.read(DiskSnapshot.resolvedTarget(for: url))
            disk = snapshot
            documentNumber += 1
            fileURL = url
            text = contents
            savedText = contents
            isDirty = false
            externalChange = nil
            hasDocument = true
            refreshReadOnly()
            saveLastOpened(url: url)
            recentDocuments.note(url: url)
            onFileOpened?()
            return true
        } catch {
            if let fileURL {
                fileWatcher.start(url: fileURL)
                fileDidChange()
            } else {
                fileWatcher.stop()
            }
            errorMessage = error.localizedDescription
            return false
        }
    }

    /// Does not ask about unsaved changes: only a window without a document calls this.
    func newDocument() {
        fileWatcher.stop()
        documentNumber += 1
        fileURL = nil
        text = ""
        savedText = ""
        isDirty = false
        externalChange = nil
        suggestedFileName = nil
        disk = DiskSnapshot()
        hasDocument = true
        refreshReadOnly()
    }

    var saveName: String {
        fileURL?.lastPathComponent ?? suggestedFileName ?? (NSLocalizedString("Untitled", comment: "") + ".md")
    }

    /// Only the explicit discard button can skip the unsaved changes prompt.
    func requestReload() {
        guard fileURL != nil, confirmClose() else { return }
        reload(force: true)
    }

    /// Keep permits a content overwrite, never a change of save destination.
    func keepEditsOverExternalChange() {
        if externalChange == .target { externalChange = nil; return }
        followCaseRename()
        guard externalChange == .contents, let url = fileURL, let target = disk.target,
              DiskSnapshot.resolvedTarget(for: url) == target, let offered = overwriteVersion,
              offered.target == target else { return }
        do {
            guard try DiskSnapshot.comparisonBytes(target) == offered.bytes else {
                _ = refuseOverExternalChange(url)
                return
            }
            disk.data = offered.bytes
            savedText = offered.bytes.flatMap(DiskSnapshot.editableText(from:))
            isDirty = differsFromSave(text)
            overwriteVersion = nil
            externalChange = nil
        } catch is DocumentTooLargeError {
            _ = refuseUnverifiableReplacement()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func reload(force: Bool = false) {
        followCaseRename()
        guard let url = fileURL else { return }
        // A watcher read can clear a transient read error, but the user must see where edits went.
        let updateAlert = force || !isRecoveryNotice
        do {
            let target = DiskSnapshot.resolvedTarget(for: url)
            if !force && target != disk.target {
                externalChange = .target
                refreshReadOnly()
                return
            }
            let (snapshot, contents) = try DiskSnapshot.read(target)
            if updateAlert && errorMessage != nil { errorMessage = nil }
            if force { forcedReloads += 1 }
            // A directory change or the editor's own write-back can deliver a
            // read identical to the current contents; assigning text again
            // re-renders the whole document, a visible stall on long files.
            // Bytes, here and in updateText: == calls NFC and NFD the same text.
            if contents.utf8.elementsEqual(text.utf8) {
                if force || snapshot.data != disk.data { textRevision += 1 }
                // Undo must compare against the same version as the next save.
                savedText = contents
                if force { isDirty = false }
                disk = snapshot
                refreshReadOnly()
                externalChange = nil
                return
            }
            // The disk still holds what was last read or written, so nothing
            // external happened: a late watcher event for our own save must
            // not raise the banner over what was typed since.
            if !force && snapshot.data == disk.data {
                refreshReadOnly()
                externalChange = nil
                return
            }
            if isDirty && !force {
                // Keep the user's version on screen and let the banner offer
                // the choice. The snapshot stays at the older read, so a save
                // over the external change still hits the conflict check.
                if externalChange != .contents {
                    overwriteVersion = (target, snapshot.data)
                }
                externalChange = .contents
                refreshReadOnly()
                return
            }
            disk = snapshot
            savedText = contents
            isDirty = false
            text = contents
            externalChange = nil
            refreshReadOnly()
        } catch {
            if updateAlert { errorMessage = error.localizedDescription }
        }
    }

    func updateText(_ newText: String) {
        guard !text.utf8.elementsEqual(newText.utf8) else { return }
        isDirty = differsFromSave(newText)
        text = newText
    }

    private func differsFromSave(_ value: String) -> Bool {
        guard let savedText else { return true }
        return !value.utf8.elementsEqual(savedText.utf8)
    }

    @discardableResult
    func save() -> SaveOutcome {
        followCaseRename()
        guard let url = fileURL else {
            return saveAs()
        }
        let target = DiskSnapshot.resolvedTarget(for: url)
        guard target == disk.target else {
            externalChange = .target
            errorMessage = NSLocalizedString("save_target_changed", comment: "")
            return .failed
        }
        // Even on a file without write permission, an atomic write (a temp
        // file renamed in) succeeds and replaces the contents as long as the
        // folder is writable, so check before writing. isDirty is kept so the
        // close-time confirmation does not lose the changes.
        refreshReadOnly()
        if isReadOnly {
            errorMessage = String(
                format: NSLocalizedString("read_only_save_failed_message", comment: ""),
                url.lastPathComponent
            )
            return .failed
        }
        do {
            guard let written = try writeAndVerify(target, via: url, expected: disk.data) else { return .failed }
            savedText = text
            isDirty = false
            disk.data = written
            externalChange = nil
            Self.didSave.send(url)
            return .saved
        } catch is SaveVersionChanged {
            return refuseOverExternalChange(url)
        } catch is DocumentTooLargeError {
            return refuseUnverifiableReplacement()
        } catch {
            errorMessage = error.localizedDescription
            return .failed
        }
    }

    private func refuseUnverifiableReplacement() -> SaveOutcome {
        externalChange = nil
        overwriteVersion = nil
        errorMessage = SaveCoordinationError().localizedDescription
        return .failed
    }

    /// Nothing is written. The banner is the way out: keep the edits, or take
    /// the disk version.
    private func refuseOverExternalChange(_ url: URL) -> SaveOutcome {
        if let target = disk.target {
            do { overwriteVersion = (target, try DiskSnapshot.comparisonBytes(target)) }
            catch is DocumentTooLargeError { return refuseUnverifiableReplacement() }
            catch { overwriteVersion = nil }
        }
        externalChange = .contents
        errorMessage = String(
            format: NSLocalizedString("save_conflicts_with_external_change_format", comment: ""),
            url.lastPathComponent
        )
        return .failed
    }

    /// Returns the written bytes, or nil when the write did not stick.
    private func writeAndVerify(_ target: URL, via url: URL, expected: Data?) throws -> Data? {
        let output = disk.format.apply(to: text)
        // What `DiskSnapshot.read` would refuse could not be opened again.
        guard output.utf8.count <= DiskSnapshot.maxBytes else {
            errorMessage = NSLocalizedString("error_file_too_large_to_save", comment: "")
            return nil
        }
        let written = Data(output.utf8)
        var verified = false
        func commit(at coordinatedTarget: URL) throws {
            let currentTarget = DiskSnapshot.resolvedTarget(for: url)
            guard coordinatedTarget.resolvingSymlinksInPath() == target,
                  currentTarget == target,
                  try DiskSnapshot.comparisonBytes(target) == expected else { throw SaveVersionChanged() }
            if expected == nil {
                try DiskSnapshot.writeNew(written, to: target)
            } else {
                try writeDocument(output, target)
            }
            // Never adopt a link installed by a competing writer, even if the bytes match.
            guard DiskSnapshot.resolvedTarget(for: url) == target else {
                errorMessage = NSLocalizedString("save_target_changed", comment: "")
                return
            }
            // A third-party editor may not use the same coordinator.
            guard try DiskSnapshot.comparisonBytes(target) == written else {
                saveConflictCopy(output, nextTo: target)
                return
            }
            verified = true
        }
        if expected != nil {
            guard try DiskSnapshot.comparisonBytes(target) != nil else { throw SaveVersionChanged() }
            try DiskSnapshot.coordinateReplacement(target, write: commit)
        } else {
            try commit(at: target)
        }
        return verified ? written : nil
    }

    private func saveConflictCopy(_ output: String, nextTo url: URL) {
        var copy = url.appendingPathExtension("quikan-conflict")
        var number = 2
        while FileManager.default.fileExists(atPath: copy.path) {
            copy = url.appendingPathExtension("quikan-conflict-\(number)")
            number += 1
        }
        do {
            try Data(output.utf8).write(to: copy, options: .withoutOverwriting)
            errorMessage = String(
                format: NSLocalizedString("save_conflict_copy_format", comment: ""),
                copy.path
            )
        } catch {
            errorMessage = NSLocalizedString("save_conflict_copy_failed", comment: "")
        }
        isRecoveryNotice = true
    }

    @discardableResult
    func saveAs() -> SaveOutcome {
        let name = saveName
        let originalNumber = documentNumber
        let originalRevision = textRevision
        let originalURL = fileURL
        guard let url = prompts.chooseSaveURL(suggestedName: name) else { return .cancelled }

        do {
            // Resolve the parent separately when the selected file does not exist yet.
            let target = DiskSnapshot.resolvedTarget(for: url)
            guard canSaveAs(to: target) else { return .failed }
            // Resolution leaves a dangling link in place. An atomic rename would destroy it.
            if (try? FileManager.default.destinationOfSymbolicLink(atPath: target.path)) != nil {
                throw CocoaError(.fileNoSuchFile)
            }
            if (try? target.resourceValues(forKeys: [.isWritableKey]))?.isWritable == false {
                throw CocoaError(.fileWriteNoPermission)
            }
            var written: Data
            while true {
                let expected = try DiskSnapshot.comparisonBytes(target)
                if expected != nil {
                    let modified = try target.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate
                    guard prompts.confirmReplacing(target, modified: modified) else { return .cancelled }
                }
                guard documentNumber == originalNumber, textRevision == originalRevision,
                      fileURL == originalURL else { return .cancelled }
                guard canSaveAs(to: target) else { return .failed }
                do {
                    guard let committed = try writeAndVerify(target, via: url, expected: expected) else { return .failed }
                    written = committed
                    break
                } catch is SaveVersionChanged {
                    let current = DiskSnapshot.resolvedTarget(for: url)
                    // A new version at this destination can be confirmed. A
                    // redirect or disappearance needs a new Save As choice.
                    guard current == target, try DiskSnapshot.comparisonBytes(target) != nil else {
                        throw SaveVersionChanged()
                    }
                }
            }
            let previousURL = fileURL
            disk.target = target
            disk.data = written
            fileURL = url
            savedText = text
            isDirty = false
            externalChange = nil
            suggestedFileName = nil
            fileWatcher.start(url: url)
            // A second writer can arrive between verification and attaching the watcher.
            fileDidChange()
            // Added before the old one is removed: the store never empties its list.
            saveLastOpened(url: url)
            if let previousURL { forget(previousURL, for: url) }
            recentDocuments.note(url: url)
            Self.didSave.send(url)
            return .saved
        } catch is SaveVersionChanged {
            errorMessage = String(format: NSLocalizedString("save_conflicts_with_external_change_format", comment: ""), url.lastPathComponent)
            return .failed
        } catch {
            errorMessage = error.localizedDescription
            return .failed
        }
    }

    private func canSaveAs(to target: URL) -> Bool {
        guard let owner = DocumentWindowRegistry.shared.window(for: target), owner !== registeredWindow else {
            return true
        }
        errorMessage = NSLocalizedString("save_target_open_elsewhere", comment: "")
        return false
    }

    /// Whether the document may go away (its window closing, the app
    /// quitting). Unsaved changes are asked about, and a save that did not
    /// write keeps the document.
    func confirmClose() -> Bool {
        guard isDirty else { return true }
        switch prompts.askAboutUnsavedChanges(name: saveName, folder: fileURL?.deletingLastPathComponent()) {
        case .save: return save() == .saved
        case .discard: return true
        case .cancel: return false
        }
    }

    /// Re-checks whether the file on screen can be written. Locks in Finder
    /// and permission changes do not reach the file watcher, so this also
    /// runs when the app comes to the front. If it cannot be checked, treat
    /// the file as writable.
    func refreshReadOnly() {
        let readOnly: Bool
        if var url = unchangedTarget {
            // The run loop holds a fetched URL value for one pass, so re-read even right after a change
            url.removeCachedResourceValue(forKey: .isWritableKey)
            readOnly = (try? url.resourceValues(forKeys: [.isWritableKey]))?.isWritable == false
        } else {
            readOnly = false
        }
        if isReadOnly != readOnly {
            isReadOnly = readOnly
        }
    }

    /// The first file loads into this window, the rest open in new windows.
    /// Runs once per launch (later welcome windows do nothing). `openFolder`
    /// gets the folder that was open beside the first one.
    func restoreLastOpened(openFolder: (URL) -> Void = { _ in }) {
        guard isEnabled(Self.restoreOnLaunchKey) else { return openDocumentStore.forgetEarlierSessions() }
        let urls = openDocumentStore.claimLaunchURLs()
        guard let first = urls.first else { return }
        // Read before the windows open: each records the folder it has.
        let folders = urls.map(openDocumentStore.folder(for:))
        if let folder = folders[0] { openFolder(folder) }
        load(url: first)
        for (url, folder) in zip(urls, folders).dropFirst() {
            NotificationCenter.default.post(
                name: .openDocumentInWindow, object: url, userInfo: folder.map { ["folder": $0] }
            )
        }
    }

    /// Remembers the folder open beside the document for the next launch.
    func rememberFolder(_ folder: URL?) {
        guard let fileURL else { return }
        openDocumentStore.setFolder(folder, for: fileURL)
    }

    private func saveLastOpened(url: URL) {
        // A launch by opening a file asks for no restoration.
        if !isEnabled(Self.restoreOnLaunchKey) { openDocumentStore.forgetEarlierSessions() }
        openDocumentStore.add(url: url)
    }
}


enum DocumentRelocationError: LocalizedError, Equatable {
    case invalidName
    case alreadyExists(String)

    var errorDescription: String? {
        switch self {
        case .invalidName:
            return NSLocalizedString("rename_invalid_name", comment: "")
        case let .alreadyExists(name):
            return String(format: NSLocalizedString("relocate_already_exists %@", comment: ""), name)
        }
    }
}

extension DocumentViewModel {
    /// What File > Duplicate hands to the new window.
    struct Duplicate {
        let text: String
        /// For the save panel.
        let suggestedFileName: String
        /// The line endings and byte order mark of the original.
        let format: DiskFormat
    }

    var duplicate: Duplicate {
        Duplicate(text: text, suggestedFileName: Self.duplicateFileName(for: fileURL), format: disk.format)
    }

    func newDocument(duplicating original: Duplicate) {
        newDocument()
        text = original.text
        savedText = nil
        isDirty = true
        suggestedFileName = original.suggestedFileName
        disk.format = original.format
    }

    /// The name for the duplicate's save panel: "a.md" becomes "a copy.md"; with no file, "Untitled copy.md".
    nonisolated static func duplicateFileName(for url: URL?) -> String {
        let base = url?.deletingPathExtension().lastPathComponent ?? NSLocalizedString("Untitled", comment: "")
        let ext = url?.pathExtension ?? ""
        let name = String(format: NSLocalizedString("%@ copy", comment: ""), base)
        return name + "." + (ext.isEmpty ? "md" : ext)
    }

    /// The URL for a rename within the same folder. The original extension is
    /// appended when the name omits one, also in "v1.2" or a date, where the
    /// dot starts no extension.
    /// An empty name, or a name crossing folders (containing / or :, or . or ..), yields nil.
    nonisolated static func renamedURL(from url: URL, newName: String) -> URL? {
        let name = newName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, name != ".", name != "..",
              !name.contains("/"), !name.contains(":") else { return nil }
        let folder = url.deletingLastPathComponent()
        let ext = url.pathExtension
        if !ext.isEmpty, (name as NSString).pathExtension.first?.isLetter != true {
            return folder.appendingPathComponent(name).appendingPathExtension(ext)
        }
        return folder.appendingPathComponent(name)
    }

    nonisolated static func movedURL(from url: URL, toFolder folder: URL) -> URL {
        folder.appendingPathComponent(url.lastPathComponent)
    }

    /// Moves the file on screen to newURL (a rename included) and follows the
    /// move with the watcher, the restore list and recents.
    /// Nothing happens when the location is unchanged. A file already at the
    /// destination is an error, not an overwrite.
    func relocate(to newURL: URL) throws {
        followCaseRename()
        guard let oldURL = fileURL else { return }
        let newURL = newURL.standardizedFileURL
        guard newURL != oldURL.standardizedFileURL else { return }
        if FileManager.default.fileExists(atPath: newURL.path),
           !Self.isSameFile(oldURL, newURL) {
            throw DocumentRelocationError.alreadyExists(newURL.lastPathComponent)
        }
        let files = FileManager.default
        let link = try? files.destinationOfSymbolicLink(atPath: oldURL.path)
        let currentTarget = DiskSnapshot.resolvedTarget(for: oldURL)
        let movesTarget = link == nil && currentTarget == disk.target
        // Stop the watcher first so the move does not re-trigger a read of the old path
        fileWatcher.stop()
        do {
            if let link, !link.hasPrefix("/"), oldURL.deletingLastPathComponent() != newURL.deletingLastPathComponent() {
                guard currentTarget == disk.target, files.fileExists(atPath: currentTarget.path) else {
                    throw CocoaError(.fileNoSuchFile)
                }
                // A relative link moved verbatim would be interpreted from the new folder.
                try files.createSymbolicLink(at: newURL, withDestinationURL: currentTarget)
                do {
                    try files.removeItem(at: oldURL)
                } catch {
                    try? files.removeItem(at: newURL)
                    throw error
                }
            } else {
                try files.moveItem(at: oldURL, to: newURL)
            }
        } catch {
            fileWatcher.start(url: oldURL)
            fileDidChange()
            throw error
        }
        if movesTarget {
            let target = DiskSnapshot.resolvedTarget(for: newURL)
            disk.target = target
            // Keep still has to compare the exact bytes offered before the move.
            if overwriteVersion?.target == currentTarget { overwriteVersion?.target = target }
        }
        follow(from: oldURL, to: newURL)
    }

    private func follow(from oldURL: URL, to newURL: URL) {
        fileURL = newURL
        fileWatcher.start(url: newURL)
        fileDidChange()
        openDocumentStore.remove(url: oldURL)
        openDocumentStore.add(url: newURL)
        ReadingHistory.moveSavedPosition(from: oldURL, to: newURL, settings: settings)
        recentDocuments.note(url: newURL)
    }

    /// The test that keeps a case-only rename from counting as a collision on
    /// case-insensitive volumes. URLs cache resource values, so rebuild from
    /// the paths to compare.
    private nonisolated static func isSameFile(_ lhs: URL, _ rhs: URL) -> Bool {
        let key: Set<URLResourceKey> = [.fileResourceIdentifierKey]
        guard
            let left = try? URL(fileURLWithPath: lhs.path).resourceValues(forKeys: key).fileResourceIdentifier,
            let right = try? URL(fileURLWithPath: rhs.path).resourceValues(forKeys: key).fileResourceIdentifier
        else { return false }
        return left.isEqual(right)
    }

    /// Both paths are looked up now, so a file that another program replaced
    /// still counts. Where letter case matters they lead to two files.
    private nonisolated static func isRespelled(_ old: URL, as new: URL) -> Bool {
        old.path.caseInsensitiveCompare(new.path) == .orderedSame && isSameFile(old, new)
    }

    /// `url` with its last names in the letter case they have on disk. What comes
    /// before a link to a folder stays as the user opened it, and so does the fragment.
    private nonisolated static func spelledAsOnDisk(_ url: URL) -> URL {
        // A new URL, because a URL keeps the values it has read. A link itself is not followed.
        let values = try? URL(fileURLWithPath: url.path).resourceValues(forKeys: [.canonicalPathKey])
        guard let onDisk = values?.canonicalPath else { return url }
        var names = url.pathComponents
        for (index, name) in zip(names.indices.reversed(), URL(fileURLWithPath: onDisk).pathComponents.reversed()) {
            guard names[index].caseInsensitiveCompare(name) == .orderedSame else { break }
            names[index] = name
        }
        var parts = URLComponents(url: url, resolvingAgainstBaseURL: true)
        parts?.path = NSString.path(withComponents: names)
        return parts?.url ?? url
    }

    func renameFile() {
        guard let url = fileURL else { return }
        let alert = NSAlert()
        alert.messageText = NSLocalizedString("rename_title", comment: "")
        alert.informativeText = NSLocalizedString("rename_message", comment: "")
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 260, height: 24))
        field.stringValue = url.lastPathComponent
        alert.accessoryView = field
        alert.addButton(withTitle: NSLocalizedString("rename_button", comment: ""))
        alert.addButton(withTitle: NSLocalizedString("cancel_button", comment: ""))
        alert.window.initialFirstResponder = field
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        do {
            guard let newURL = Self.renamedURL(from: url, newName: field.stringValue) else {
                throw DocumentRelocationError.invalidName
            }
            try relocate(to: newURL)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func moveFile() {
        guard let url = fileURL else { return }
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.canCreateDirectories = true
        panel.allowsMultipleSelection = false
        panel.directoryURL = url.deletingLastPathComponent()
        panel.prompt = NSLocalizedString("move_button", comment: "")
        guard panel.runModal() == .OK, let folder = panel.url else { return }
        do {
            try relocate(to: Self.movedURL(from: url, toFolder: folder))
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}

extension UTType {
    /// Through macOS 26 there is no system-defined Markdown type: other apps
    /// declare .md under their own types, or no app declares it and it becomes
    /// a dynamic type (dyn.*). Declare it here (also shadows the macOS-27-only
    /// system member, keeping the 14.0 deployment target buildable) and resolve
    /// .md/.markdown from the extension at runtime so .md is selectable
    /// everywhere.
    static let markdown = UTType(importedAs: "net.daringfireball.markdown")

    static let markdownExtensions = ["md", "markdown"]

    static var markdownFileTypes: [UTType] {
        var types: [UTType] = [.markdown]
        for ext in markdownExtensions {
            if let type = UTType(filenameExtension: ext), !types.contains(type) {
                types.append(type)
            }
        }
        return types
    }

    /// Whether the file is of a type the app registers: Markdown or plain text.
    static func isReadable(_ url: URL) -> Bool {
        let target = url.resolvingSymlinksInPath()
        guard let type = (try? target.resourceValues(forKeys: [.contentTypeKey]))?.contentType else { return false }
        return (markdownFileTypes + [.plainText]).contains { type.conforms(to: $0) }
    }
}
