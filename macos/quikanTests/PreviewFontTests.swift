import XCTest
@testable import Quikan

final class PreviewFontTests: XCTestCase {

    func test_bodyCSS_empty_usesSystemFontStack() {
        XCTAssertEqual(PreviewFont.bodyCSS(""), PreviewFont.bodyFallback)
    }

    func test_bodyCSS_family_putsItFirstAndKeepsFallback() {
        XCTAssertEqual(PreviewFont.bodyCSS("Georgia"), "\"Georgia\", \(PreviewFont.bodyFallback)")
    }

    func test_headingCSS_empty_followsBodyFont() {
        XCTAssertEqual(PreviewFont.headingCSS(""), "var(--body-font)")
    }

    func test_headingCSS_family_putsItFirstAndKeepsFallback() {
        XCTAssertEqual(PreviewFont.headingCSS("Avenir Next"), "\"Avenir Next\", \(PreviewFont.bodyFallback)")
    }

    func test_codeCSS_family_keepsMonospaceFallback() {
        XCTAssertEqual(PreviewFont.codeCSS("SF Mono"), "\"SF Mono\", \(PreviewFont.codeFallback)")
    }

    func test_css_escapesQuotesInFamilyName() {
        XCTAssertEqual(PreviewFont.bodyCSS("A\"B"), "\"A\\\"B\", \(PreviewFont.bodyFallback)")
    }


    func test_codeFontChoices_putsMonospacedFirstAndKeepsOrder() {
        let choices = PreviewFont.codeFontChoices(
            families: ["Avenir", "Courier New", "Georgia", "Menlo"],
            monospaced: ["Menlo", "Courier New"],
            current: "Menlo"
        )
        XCTAssertEqual(choices.monospaced, ["Courier New", "Menlo"])
        XCTAssertEqual(choices.others, ["Avenir", "Georgia"])
        XCTAssertNil(choices.unavailable)
    }

    func test_codeFontChoices_nonMonospacedSelection_isNotUnavailable() {
        let choices = PreviewFont.codeFontChoices(
            families: ["Georgia", "Menlo"], monospaced: ["Menlo"], current: "Georgia"
        )
        XCTAssertNil(choices.unavailable)
    }

    func test_codeFontChoices_notInstalledSelection_isReportedAsUnavailable() {
        let choices = PreviewFont.codeFontChoices(
            families: ["Menlo"], monospaced: ["Menlo"], current: "JetBrains Mono"
        )
        XCTAssertEqual(choices.unavailable, "JetBrains Mono")
        XCTAssertEqual(choices.monospaced, ["Menlo"])
    }


    func test_stacks_passesAllThreeStacks() {
        let stacks = PreviewFont.stacks(body: "Georgia", heading: "", code: "Menlo")
        XCTAssertEqual(stacks.body, PreviewFont.bodyCSS("Georgia"))
        XCTAssertEqual(stacks.heading, "var(--body-font)")
        XCTAssertEqual(stacks.code, PreviewFont.codeCSS("Menlo"))
    }

    func test_stacks_noSavedSettings_usesDefaults() throws {
        let defaults = try makeDefaults()

        XCTAssertEqual(
            PreviewFont.stacks(defaults: defaults),
            PreviewFont.stacks(body: "", heading: "", code: PreviewFont.defaultCodeFont)
        )
    }
}
