import Combine
import XCTest
@testable import Quikan

/// Render and recovery state machine, driven through the in-memory renderer
/// bridge: no web process, no timing.
@MainActor
final class RenderViewModelRecoveryTests: XCTestCase {
    var defaults: UserDefaults!

    override func setUp() async throws {
        try await super.setUp()
        defaults = try makeDefaults()
    }

    private func makeSUT() -> (RenderViewModel, RecordingRendererBridge) {
        let vm = RenderViewModel(
            settings: defaults, systemIsDark: false,
            systemAppearanceChanges: Empty<Bool, Never>().eraseToAnyPublisher()
        )
        let bridge = RecordingRendererBridge()
        vm.bridge = bridge
        return (vm, bridge)
    }

    private func isSetTheme(_ c: RendererCommand) -> Bool {
        if case .setTheme = c { return true }
        return false
    }

    private func isSetContent(_ c: RendererCommand) -> Bool {
        if case .setContent = c { return true }
        return false
    }

    private func failRepeatedly(_ vm: RenderViewModel, times: Int, from start: ContinuousClock.Instant) {
        for step in 1 ... times {
            vm.rendererDidFail(now: start + .seconds(Double(step) * 0.5))
        }
    }

    func test_crashWithinBudget_redrawsTheContentOnLoad() {
        let (vm, bridge) = makeSUT()
        vm.rendererDidLoad()
        vm.renderMarkdown("# doc")
        vm.noteRenderSucceeded()
        bridge.clear()

        XCTAssertTrue(vm.rendererDidFail(now: .now))
        vm.rendererDidLoad()

        XCTAssertEqual(bridge.drawnContent, ["# doc"])
    }

    func test_crashLoop_neverRedrawsTheCrashingContent() {
        let (vm, bridge) = makeSUT()
        vm.rendererDidLoad()
        vm.renderMarkdown("# crashes")
        bridge.clear()

        failRepeatedly(vm, times: 4, from: .now)
        vm.rendererDidLoad()

        XCTAssertEqual(bridge.drawnContent, [])
        XCTAssertTrue(vm.isPreviewInterrupted)
    }

    func test_crashLoop_haltsAfterTheResetReload() {
        let (vm, bridge) = makeSUT()
        vm.rendererDidLoad()
        vm.renderMarkdown("# crashes")
        bridge.clear()
        let start = ContinuousClock.now

        failRepeatedly(vm, times: 4, from: start)
        XCTAssertFalse(vm.isRecoveryHalted)
        let reloadsAfterFifth = vm.rendererDidFail(now: start + .seconds(3))

        XCTAssertFalse(reloadsAfterFifth)
        XCTAssertTrue(vm.isRecoveryHalted)
        XCTAssertEqual(bridge.drawnContent, [])
    }

    func test_retryAfterHalt_reloadsAndDrawsTheRetriedContent() {
        let (vm, bridge) = makeSUT()
        var reloads = 0
        vm.reloadRenderer = { reloads += 1; return true }
        vm.rendererDidLoad()
        vm.renderMarkdown("# crashes")
        failRepeatedly(vm, times: 5, from: .now)
        XCTAssertTrue(vm.isRecoveryHalted)
        bridge.clear()

        vm.retryRendering("# fixed")

        XCTAssertEqual(reloads, 1)
        XCTAssertFalse(vm.isRecoveryHalted)
        XCTAssertEqual(bridge.drawnContent, [], "the page is gone until the reload finishes")
        vm.rendererDidLoad()
        XCTAssertEqual(bridge.drawnContent, ["# fixed"])
        vm.noteRenderSucceeded()
        XCTAssertFalse(vm.isPreviewInterrupted)
        XCTAssertNil(vm.renderFailureMessage)
    }

    /// Retry on a healthy preview does nothing, so a stray press cannot redraw.
    func test_retryWhenNotInterrupted_sendsNothing() {
        let (vm, bridge) = makeSUT()
        vm.rendererDidLoad()
        bridge.clear()

        vm.retryRendering("# x")

        XCTAssertEqual(bridge.commands, [])
    }

    func test_retryAfterReset_resetsTheBudgetAndDraws() {
        let (vm, bridge) = makeSUT()
        vm.rendererDidLoad()
        vm.renderMarkdown("# crashes")
        let start = ContinuousClock.now
        failRepeatedly(vm, times: 4, from: start)
        vm.rendererDidLoad()
        bridge.clear()

        vm.retryRendering("# again")
        XCTAssertEqual(bridge.drawnContent, ["# again"])
        vm.noteRenderSucceeded()

        // A crash now counts as the first one of a fresh budget.
        XCTAssertTrue(vm.rendererDidFail(now: start + .seconds(3)))
        XCTAssertFalse(vm.isRecoveryHalted)
    }

    /// The page reports the text before it draws the diagrams, so a diagram can
    /// still kill it afterwards, every time.
    func test_crashAfterEachRender_isGivenUpToo() {
        let (vm, _) = makeSUT()
        let start = ContinuousClock.now
        vm.rendererDidLoad()
        vm.renderMarkdown("```mermaid\ngraph TD; A-->B\n```")
        for step in 1 ... 3 {
            vm.noteRenderSucceeded(hasDiagrams: true)
            XCTAssertTrue(vm.rendererDidFail(now: start + .seconds(Double(step))))
            vm.rendererDidLoad()
        }
        vm.noteRenderSucceeded(hasDiagrams: true)
        vm.rendererDidFail(now: start + .seconds(4))
        XCTAssertTrue(vm.isPreviewInterrupted)
    }

    func test_crashesFarApart_neverAddUp() {
        let (vm, _) = makeSUT()
        let start = ContinuousClock.now
        for step in 1 ... 6 {
            vm.rendererDidLoad()
            vm.noteRenderSucceeded()
            XCTAssertTrue(vm.rendererDidFail(now: start + .seconds(Double(step) * 11)))
        }
        XCTAssertFalse(vm.isPreviewInterrupted)
    }

    func test_themeFlipDuringRender_redrawsOnceAfterSuccess() {
        let (vm, bridge) = makeSUT()
        vm.rendererDidLoad()
        vm.renderMarkdown("```mermaid\ngraph TD; A-->B\n```")
        bridge.clear()

        vm.applySystemAppearance(isDark: true)
        XCTAssertEqual(bridge.drawnContent, [])
        vm.noteRenderSucceeded(hasDiagrams: true)
        XCTAssertEqual(bridge.drawnContent.count, 1)
        vm.noteRenderSucceeded(hasDiagrams: true)

        XCTAssertEqual(bridge.drawnContent.count, 1, "the queued redraw is consumed")
    }

    func test_crashWithQueuedThemeRedraw_drawsNothingUntilLoad() {
        let (vm, bridge) = makeSUT()
        vm.rendererDidLoad()
        vm.renderMarkdown("```mermaid\ngraph TD; A-->B\n```")
        vm.applySystemAppearance(isDark: true)
        bridge.clear()

        vm.rendererDidFail(now: .now)
        vm.noteRenderSucceeded(hasDiagrams: true)

        XCTAssertEqual(bridge.drawnContent, [])
    }

    /// A fresh page gets theme, size, fonts, scroll sync and math options before any content.
    func test_rendererDidLoad_replaysSettingsBeforeContent() throws {
        let (vm, bridge) = makeSUT()
        vm.renderMarkdown("# queued")
        bridge.clear()

        vm.rendererDidLoad()

        let contentIndex = try XCTUnwrap(bridge.firstIndex(where: isSetContent))
        let before = Array(bridge.commands[..<contentIndex])
        XCTAssertTrue(before.contains(where: isSetTheme))
        XCTAssertTrue(before.contains(.setFontSize(16)))
        XCTAssertTrue(before.contains { if case .setFonts = $0 { true } else { false } })
        XCTAssertTrue(before.contains(.setScrollSyncEnabled(false, tasksEditable: false)))
        XCTAssertTrue(before.contains(.setMathOptions(bracketDelimiters: false)))
        XCTAssertTrue(before.contains(.setFrontMatterShown(false)))
    }

    func test_setTheme_sendsInstallThemeAndBackgroundInOrder() throws {
        let (vm, bridge) = makeSUT()
        let nord = try XCTUnwrap(MarkdownTheme.withId("nord"))

        vm.setTheme(nord)

        XCTAssertEqual(bridge.commands, [
            .installInitialTheme(nord),
            .setTheme(cssFileName: "nord", isDark: true),
            .setUnderPageBackground(nord)
        ])
    }

    // MARK: - Command to script mapping

    /// Pins each command to the exact quikan.js function and the argument names its body reads.
    func test_scriptCall_mapsEachCommandToItsQuikanFunction() throws {
        let cases: [(RendererCommand, String, Set<String>)] = [
            (.newDocument, "Quikan.newDocument()", []),
            (.setContent(markdown: "x", line: 3), "Quikan.setContent(markdown, line, revision)", ["markdown", "line", "revision"]),
            (.scrollToLine(3), "Quikan.scrollToLine(line, true)", ["line"]),
            (.setContent(markdown: "x"), "Quikan.setContent(markdown, undefined, revision)", ["markdown", "revision"]),
            (.setTheme(cssFileName: "nord", isDark: true), "Quikan.setTheme(cssFileName, isDark)", ["cssFileName", "isDark"]),
            (.setFontSize(18), "Quikan.setFontSize(size)", ["size"]),
            (.setFonts(PreviewFont.stacks(body: "", heading: "", code: "Menlo")), "Quikan.setFonts(fonts)", ["fonts"]),
            (.setMathOptions(bracketDelimiters: true), "Quikan.setMathOptions({ bracketDelimiters: bracketDelimiters })", ["bracketDelimiters"]),
            (.setFrontMatterShown(true), "Quikan.setFrontMatterShown(shown)", ["shown"]),
            (.setBaseURL("quikan-local://localhost/"), "Quikan.setBaseURL(url)", ["url"]),
            (.setScrollSyncEnabled(true, tasksEditable: true), "Quikan.setScrollSyncEnabled(enabled, false, tasksEditable)", ["enabled", "tasksEditable"]),
            (.syncFromEditor(line: 3, fraction: 0.5), "Quikan.syncFromEditor(line, fraction)", ["line", "fraction"]),
            (.search(query: "q", scroll: true), "Quikan.search(query, scroll, { highlightCurrent: scroll })", ["query", "scroll"]),
            (.searchNext, "Quikan.searchNext()", []),
            (.searchPrevious, "Quikan.searchPrevious()", []),
            (.clearSearch, "Quikan.clearSearch()", []),
            (.scrollToAnchor("a'b"), "Quikan.scrollToAnchor(anchor, true)", ["anchor"]),
            (.scrollHeading(-1), "Quikan.scrollHeading(dir)", ["dir"])
        ]
        for (command, call, names) in cases {
            let script = try XCTUnwrap(command.scriptCall, "\(command)")
            XCTAssertTrue(script.body.contains(call), "\(command)")
            XCTAssertEqual(Set(script.arguments.keys), names, "\(command)")
            // The name a failed command is logged under
            XCTAssertTrue(call.hasPrefix("Quikan.\(script.name)("), "\(command): \(script.name)")
        }
    }

    func test_scriptCall_documentTextTravelsAsArgumentNotSource() throws {
        let hostile = "'); alert(1); //"
        let script = try XCTUnwrap(RendererCommand.scrollToAnchor(hostile).scriptCall)

        XCTAssertFalse(script.body.contains(hostile))
        XCTAssertEqual(script.arguments["anchor"] as? String, hostile)
    }

    func test_scriptCall_pdfPageSize_buildsPageRuleArgument() throws {
        let script = try XCTUnwrap(RendererCommand.setPDFPageSize(.a4).scriptCall)

        XCTAssertEqual(script.arguments["css"] as? String, "@page { size: \(PDFPageSize.a4.cssSize); margin: 15mm; }")
        XCTAssertTrue(script.body.contains("quikan-page-style"))
        XCTAssertEqual(script.name, "setPDFPageSize")
    }

    func test_scriptCall_nativeCommands_haveNoScript() {
        XCTAssertNil(RendererCommand.installInitialTheme(.githubLight).scriptCall)
        XCTAssertNil(RendererCommand.setUnderPageBackground(.githubLight).scriptCall)
    }
}
