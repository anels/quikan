import AppKit
import SwiftUI
import XCTest
@testable import Quikan

final class AppCommandsTests: XCTestCase {
    private let noDocument = CommandState()
    private let readOnly = CommandState(hasDocument: true, hasFileURL: true, isReadOnly: true, hasFolder: true, canGoBack: true, canGoForward: true)
    private let unsavedNew = CommandState(hasDocument: true, hasFileURL: false, isEditorMode: true, hasFolder: true, canGoBack: true, canGoForward: true)
    private let editing = CommandState(hasDocument: true, hasFileURL: true, isEditorMode: true, hasFolder: true, canGoBack: true, canGoForward: true)

    private func enabledIDs(_ state: CommandState) -> Set<String> {
        Set(AppCommands.all.filter { $0.isEnabled(state) }.map { $0.id })
    }

    func testInstalledAppUsesQuikanNameAndIdentifier() {
        XCTAssertEqual(Bundle.main.bundleIdentifier, "com.quikan.app")
        XCTAssertEqual(Bundle.main.bundleURL.lastPathComponent, "quikan.app")
        for key in ["CFBundleDisplayName", "CFBundleName", "CFBundleExecutable"] {
            XCTAssertEqual(Bundle.main.object(forInfoDictionaryKey: key) as? String, "quikan", key)
        }
    }

    // MARK: - Table shape

    func testIDsAreUnique() {
        let ids = AppCommands.all.map { $0.id }
        XCTAssertEqual(ids.count, Set(ids).count)
    }

    func testEveryCommandIsOnAtLeastOneSurface() {
        XCTAssertTrue(AppCommands.all.allSatisfy { !$0.surfaces.isEmpty })
    }

    func testShortcutsAreUnique() {
        let displays = AppCommands.all.compactMap { $0.shortcut?.display }
        XCTAssertEqual(displays.count, Set(displays).count)
    }

    func testPaletteOnlyAndMenuOnlyCommandsAreTheKnownOnes() {
        let paletteOnly = AppCommands.all.filter { $0.surfaces == .palette }.map { $0.id }
        let menuOnly = AppCommands.all.filter { $0.surfaces == .menu }.map { $0.id }
        XCTAssertEqual(paletteOnly, ["Insert Link"])
        XCTAssertEqual(menuOnly, ["Command Palette…"])
    }

    // MARK: - Menu and palette agree

    @MainActor
    func testMenuBarHasThePaletteShortcuts() throws {
        for command in AppCommands.all where command.surfaces.contains(.menu) {
            guard let shortcut = command.shortcut else { continue }
            let item = try XCTUnwrap(menuItem(titled: command.title, in: NSApp.mainMenu), "no menu item for \(command.id)")
            var shown = ""
            if item.keyEquivalentModifierMask.contains(.control) { shown += "⌃" }
            if item.keyEquivalentModifierMask.contains(.option) { shown += "⌥" }
            if item.keyEquivalentModifierMask.contains(.shift) { shown += "⇧" }
            if item.keyEquivalentModifierMask.contains(.command) { shown += "⌘" }
            switch item.keyEquivalent {
            case "\u{F700}": shown += "↑"
            case "\u{F701}": shown += "↓"
            default: shown += item.keyEquivalent.uppercased()
            }
            XCTAssertEqual(shown, shortcut.display, command.id)
        }
    }

    @MainActor
    private func menuItem(titled title: String, in menu: NSMenu?) -> NSMenuItem? {
        guard let menu else { return nil }
        // SwiftUI builds a menu's items when it is about to open.
        menu.delegate?.menuNeedsUpdate?(menu)
        for item in menu.items {
            if item.title == title, item.submenu == nil { return item }
            if let found = menuItem(titled: title, in: item.submenu) { return found }
        }
        return nil
    }

    func testShortcutDisplayStrings() {
        XCTAssertEqual(CommandShortcut("n").display, "⌘N")
        XCTAssertEqual(CommandShortcut("s", [.command, .shift]).display, "⇧⌘S")
        XCTAssertEqual(CommandShortcut("s", [.command, .shift, .option]).display, "⌥⇧⌘S")
        XCTAssertEqual(CommandShortcut("s", [.command, .control]).display, "⌃⌘S")
        XCTAssertEqual(CommandShortcut(.downArrow, .option).display, "⌥↓")
        XCTAssertEqual(CommandShortcut("+").display, "⌘+")
    }

    /// Every menu command is built in QuikanApp.swift through CommandMenuItem and
    /// no other command is, so the table's menu set and the real menu agree.
    func testMenuBarBuildsExactlyTheMenuCommands() throws {
        let source = try String(contentsOf: repoFile("macos/quikan/App/QuikanApp.swift"), encoding: .utf8)
        let regex = try NSRegularExpression(pattern: #"CommandMenuItem\("([^"]+)"\)"#)
        let range = NSRange(source.startIndex..., in: source)
        let used = regex.matches(in: source, range: range).compactMap { match -> String? in
            Range(match.range(at: 1), in: source).map { String(source[$0]) }
        }
        XCTAssertEqual(used.count, Set(used).count, "a command appears twice in the menu bar")
        XCTAssertEqual(Set(used), Set(AppCommands.all.filter { $0.surfaces.contains(.menu) }.map { $0.id }))
    }

    func testPaletteCommandsAreTheTablePaletteSubsetInOrder() {
        XCTAssertEqual(
            AppCommands.paletteCommands.map { $0.id },
            AppCommands.all.filter { $0.surfaces.contains(.palette) }.map { $0.id }
        )
        XCTAssertFalse(AppCommands.paletteCommands.contains { $0.id == "Command Palette…" })
    }

    func test_previewHistoryHasIndependentShortcutsAndEnablement() {
        let back = AppCommands.command(withID: "Back")
        let forward = AppCommands.command(withID: "Forward")
        XCTAssertEqual(back.shortcut?.display, "⌘[")
        XCTAssertEqual(forward.shortcut?.display, "⌘]")
        XCTAssertEqual(back.action, .document(.back))
        XCTAssertEqual(forward.action, .document(.forward))
        let state = CommandState(hasDocument: true, canGoBack: true)
        XCTAssertTrue(back.isEnabled(state))
        XCTAssertFalse(forward.isEnabled(state))
    }

    func testSectionJumpGoesToTheDocument() {
        XCTAssertEqual(AppCommands.command(withID: "Next Section").action, .document(.nextSection))
        XCTAssertEqual(AppCommands.command(withID: "Previous Section").action, .document(.previousSection))
    }

    // MARK: - Enablement

    func testNoDocumentEnablesOnlyDocumentIndependentCommands() {
        XCTAssertEqual(enabledIDs(noDocument), [
            "New", "Open…", "Open Folder…", "Open Quickly…", "Close", "Toggle Editor Mode", "Toggle Sidebar",
            "Increase Font Size", "Decrease Font Size", "Reset Font Size",
            "quikan Help", "Check for Updates…", "Command Palette…",
        ])
    }

    func testReadOnlyDisablesSaveAndInsertLinkOnly() {
        let disabled = Set(AppCommands.all.map { $0.id }).subtracting(enabledIDs(readOnly))
        XCTAssertEqual(disabled, ["Save", "Insert Link"])
    }

    func testUnsavedNewDocumentCannotRenameOrMove() {
        let disabled = Set(AppCommands.all.map { $0.id }).subtracting(enabledIDs(unsavedNew))
        XCTAssertEqual(disabled, ["Rename…", "Move To…"])
    }

    func testEditingFileEnablesEverything() {
        XCTAssertEqual(enabledIDs(editing), Set(AppCommands.all.map { $0.id }))
    }

    func testFolderCommandsNeedAFolder() {
        var noFolder = editing
        noFolder.hasFolder = false
        let disabled = Set(AppCommands.all.map { $0.id }).subtracting(enabledIDs(noFolder))
        XCTAssertEqual(disabled, ["Close Folder", "Find in Folder…"])
    }

    func testInsertLinkNeedsEditorMode() {
        let preview = CommandState(hasDocument: true, hasFileURL: true, isEditorMode: false)
        XCTAssertFalse(AppCommands.command(withID: "Insert Link").isEnabled(preview))
    }

    // MARK: - Localization

    /// Every locale has exactly the keys English has: a key added to one
    /// table and not the others shows the raw key to those users.
    func testEveryLocaleHasTheSameKeys() throws {
        let folder = repoFile("macos/quikan")
        let locales = try FileManager.default.contentsOfDirectory(atPath: folder.path)
            .filter { $0.hasSuffix(".lproj") }
            .filter { FileManager.default.fileExists(atPath: folder.appendingPathComponent("\($0)/Localizable.strings").path) }
            .sorted()
        XCTAssertGreaterThanOrEqual(locales.count, 7, "\(locales)")
        func keys(_ locale: String) throws -> Set<String> {
            let url = folder.appendingPathComponent("\(locale)/Localizable.strings")
            let table = try XCTUnwrap(NSDictionary(contentsOf: url) as? [String: String], locale)
            return Set(table.keys)
        }
        let english = try keys("en.lproj")
        XCTAssertFalse(english.isEmpty)
        for locale in locales where locale != "en.lproj" {
            let other = try keys(locale)
            XCTAssertEqual(english.subtracting(other).sorted(), [], "\(locale) is missing these keys")
            XCTAssertEqual(other.subtracting(english).sorted(), [], "\(locale) has keys English lacks")
        }
    }

    func testEveryTitleKeyExistsInAllThreeLocales() throws {
        for locale in ["en", "ja", "zh-Hans"] {
            let url = repoFile("macos/quikan/\(locale).lproj/Localizable.strings")
            let table = try XCTUnwrap(NSDictionary(contentsOf: url) as? [String: String], locale)
            for command in AppCommands.all {
                XCTAssertNotNil(table[command.id], "\(locale) is missing \"\(command.id)\"")
            }
        }
    }
}

/// Lives here because adding a test file needs XcodeGen to regenerate the project.
@MainActor
final class UpdateCheckerTests: XCTestCase {
    private func json(tag: String = "v1.2.0", page: String? = "https://github.com/anels/quikan/releases/tag/v1.2.0") -> Data {
        var object: [String: Any] = ["tag_name": tag]
        if let page { object["html_url"] = page }
        return try! JSONSerialization.data(withJSONObject: object)
    }

    func test_parseRelease_keepsThisAppsReleasePage() {
        let release = UpdateChecker.parseRelease(json())
        XCTAssertEqual(release?.version, "1.2.0")
        XCTAssertEqual(release?.pageURL.absoluteString, "https://github.com/anels/quikan/releases/tag/v1.2.0")
    }

    /// The page opens in the browser, so a response cannot send the user elsewhere.
    func test_parseRelease_anyOtherPage_fallsBackToTheReleasesPage() {
        for page in [
            "https://evil.example/anels/quikan/releases/tag/v1.2.0",
            "http://github.com/anels/quikan/releases/tag/v1.2.0",
            "https://github.com/someone/quikan/releases/tag/v1.2.0",
            "https://github.com/anels/quikan/releases/../../evil/releases",
            "https://github.com/anels/quikan/releases/%2e%2e/%2e%2e/evil",
            "https://github.com@evil.example/anels/quikan/releases/tag/v1",
            "https://github.com:8443/anels/quikan/releases/tag/v1",
            "https://someone@github.com/anels/quikan/releases/tag/v1",
            "https://github.com/anels/quikan/releases/./tag/v1",
            "javascript:alert(1)",
            "",
        ] {
            XCTAssertEqual(UpdateChecker.parseRelease(json(page: page))?.pageURL, UpdateChecker.releasesPage, page)
        }
        XCTAssertEqual(UpdateChecker.parseRelease(json(page: nil))?.pageURL, UpdateChecker.releasesPage)
    }

    func test_parseRelease_unreadableTagOrJSON_isNil() {
        XCTAssertNil(UpdateChecker.parseRelease(json(tag: "nightly")))
        XCTAssertNil(UpdateChecker.parseRelease(Data("not json".utf8)))
    }

    func test_isNewer_comparesNumerically() {
        XCTAssertTrue(UpdateChecker.isNewer("1.10.0", than: "1.9.0"))
        XCTAssertTrue(UpdateChecker.isNewer("v1.2.1", than: "1.2"))
        XCTAssertFalse(UpdateChecker.isNewer("1.2", than: "1.2.0"))
        XCTAssertFalse(UpdateChecker.isNewer("1.2.0-beta", than: "1.0.0"))
    }

    func test_outcome() {
        let release = UpdateChecker.Release(version: "2.0.0", pageURL: UpdateChecker.releasesPage)
        XCTAssertEqual(UpdateChecker.outcome(latest: release, currentVersion: "1.0"), .updateAvailable(release))
        XCTAssertEqual(UpdateChecker.outcome(latest: release, currentVersion: "2.0.0"), .upToDate)
        XCTAssertEqual(UpdateChecker.outcome(latest: nil, currentVersion: "1.0"), .failed)
    }

    func test_fetchLatestRelease_readsOnlyA200() async {
        let body = json()
        func checker(status: Int) -> UpdateChecker {
            UpdateChecker { request in
                XCTAssertEqual(request.url, UpdateChecker.latestReleaseAPI)
                let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
                return (body, response)
            }
        }
        let fetched = await checker(status: 200).fetchLatestRelease()
        XCTAssertEqual(fetched?.version, "1.2.0")
        let refused = await checker(status: 403).fetchLatestRelease()
        XCTAssertNil(refused)
        let failing = UpdateChecker { _ in throw URLError(.notConnectedToInternet) }
        let unreachable = await failing.fetchLatestRelease()
        XCTAssertNil(unreachable)
    }
}
