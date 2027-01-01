import XCTest
@testable import Quikan

final class CommandPaletteFilterTests: XCTestCase {
    private func make(_ titles: [String]) -> [PaletteCommand] {
        titles.map { PaletteCommand(id: $0, title: $0, shortcut: nil, isEnabled: true, perform: {}) }
    }

    func testEmptyQueryKeepsEverythingInOrder() {
        let commands = make(["Save", "Open…", "New"])
        XCTAssertEqual(CommandPaletteFilter.filter(commands, query: "  ").map { $0.id }, ["Save", "Open…", "New"])
    }

    func testCaseInsensitiveMatch() {
        let commands = make(["Open…", "Save", "Toggle Sidebar"])
        XCTAssertEqual(CommandPaletteFilter.filter(commands, query: "ope").map { $0.id }, ["Open…"])
        XCTAssertEqual(CommandPaletteFilter.filter(commands, query: "sidebar").map { $0.id }, ["Toggle Sidebar"])
    }

    func testThemeAliasesAreStableAcrossLanguages() {
        let commands: [PaletteCommand] = [.theme {}, .theme("Nord") {}]
        XCTAssertEqual(commands.map(\.id), ["Theme: Use Settings Theme", "Theme: Nord"])
        XCTAssertEqual(CommandPaletteFilter.filter(commands, query: "Use Settings Theme").count, 1)
        XCTAssertEqual(CommandPaletteFilter.filter(commands, query: "Theme").count, 2)
    }

    func testCJKMatch() {
        let commands = [PaletteCommand(id: "t", title: "主题：GitHub Light", shortcut: nil, isEnabled: true, perform: {})]
        XCTAssertEqual(CommandPaletteFilter.filter(commands, query: "主题").count, 1)
        XCTAssertEqual(CommandPaletteFilter.filter(commands, query: "zzz").count, 0)
    }

    func testEnglishFallbackFollowsVisibleMatchesWithoutDuplicates() {
        let open = PaletteCommand(id: "Open…", title: "打开…", shortcut: nil, isEnabled: true, perform: {})
        let commands = [open] + make(["Open Folder…", "Save"])
        XCTAssertEqual(CommandPaletteFilter.filter(commands, query: " OPEN ").map(\.title), ["Open Folder…", "打开…"])
        XCTAssertEqual(CommandPaletteFilter.filter(commands, query: "打开").map(\.id), ["Open…"])
    }

    func testNoMatchReturnsEmpty() {
        XCTAssertTrue(CommandPaletteFilter.filter(make(["Save"]), query: "print").isEmpty)
    }
}
