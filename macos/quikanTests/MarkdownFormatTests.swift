import XCTest
@testable import Quikan

final class MarkdownFormatTests: XCTestCase {
    func testHeadingLevelDetection() {
        XCTAssertEqual(MarkdownFormat.headingLevel(ofLine: "# Title"), 1)
        XCTAssertEqual(MarkdownFormat.headingLevel(ofLine: "###### Deep"), 6)
        XCTAssertEqual(MarkdownFormat.headingLevel(ofLine: "#"), 1)
        XCTAssertNil(MarkdownFormat.headingLevel(ofLine: "#tag"))
        XCTAssertNil(MarkdownFormat.headingLevel(ofLine: "####### Seven"))
        XCTAssertNil(MarkdownFormat.headingLevel(ofLine: "  # Indented"))
        XCTAssertNil(MarkdownFormat.headingLevel(ofLine: "Plain"))
        XCTAssertNil(MarkdownFormat.headingLevel(ofLine: ""))
    }

    /// windows/src/text.test.ts runs the same file. Read from the source tree:
    /// a file under macos/quikanTests/ would change the generated project.
    func testAgreesWithTheSharedCases() throws {
        struct Cases: Decodable {
            struct Level: Decodable {
                let line: String
                let level: Int?
            }
            struct Toggle: Decodable {
                let name, text, expected: String
                let from, to: Int
                let level: Int?
                let marker: String?
                let selection: [Int]
            }
            let headingLevel: [Level]
            let toggleHeading, toggleWrapper, insertLink: [Toggle]
        }
        let url = repoFile("shared/fixtures/markdown-format.json")
        let cases = try JSONDecoder().decode(Cases.self, from: Data(contentsOf: url))
        XCTAssertFalse(cases.headingLevel.isEmpty || cases.toggleHeading.isEmpty || cases.toggleWrapper.isEmpty)
        XCTAssertFalse(cases.insertLink.isEmpty)
        for vector in cases.headingLevel {
            XCTAssertEqual(MarkdownFormat.headingLevel(ofLine: vector.line), vector.level, vector.line.debugDescription)
        }
        for vector in cases.toggleHeading + cases.toggleWrapper + cases.insertLink {
            let range = NSRange(location: vector.from, length: vector.to - vector.from)
            let edit: MarkdownFormat.Edit?
            if let marker = vector.marker {
                edit = MarkdownFormat.toggleWrapper(marker, text: vector.text, selectedRange: range)
            } else if let level = vector.level {
                edit = MarkdownFormat.toggleHeading(text: vector.text, selectedRange: range, level: level)
            } else {
                edit = MarkdownFormat.insertLink(text: vector.text, selectedRange: range)
            }
            let result = try XCTUnwrap(edit, vector.name)
            // Compared as code units: String == treats canonically equivalent text as equal.
            XCTAssertEqual(Array(result.text.utf16), Array(vector.expected.utf16), vector.name)
            let selected = result.selectedRange
            XCTAssertEqual([selected.location, selected.location + selected.length], vector.selection, vector.name)
        }
    }

    func testToggleHeadingAddsMarker() {
        let edit = MarkdownFormat.toggleHeading(text: "Hello\nWorld", selectedRange: NSRange(location: 0, length: 5), level: 2)
        XCTAssertEqual(edit?.text, "## Hello\nWorld")
        XCTAssertEqual(edit?.selectedRange, NSRange(location: 0, length: 8))
        XCTAssertEqual(edit?.replacedRange, NSRange(location: 0, length: 5))
        XCTAssertEqual(edit?.replacement, "## Hello")
    }

    func testToggleHeadingRemovesMarkerAtSameLevel() {
        let edit = MarkdownFormat.toggleHeading(text: "# Hello", selectedRange: NSRange(location: 0, length: 7), level: 1)
        XCTAssertEqual(edit?.text, "Hello")
        XCTAssertEqual(edit?.selectedRange, NSRange(location: 0, length: 5))
    }

    func testToggleHeadingRetargetsDifferentLevel() {
        let edit = MarkdownFormat.toggleHeading(text: "# A\nb", selectedRange: NSRange(location: 0, length: 3), level: 3)
        XCTAssertEqual(edit?.text, "### A\nb")
    }

    func testToggleHeadingSpansSelectedLines() {
        let edit = MarkdownFormat.toggleHeading(text: "a\nb\nc", selectedRange: NSRange(location: 0, length: 3), level: 2)
        XCTAssertEqual(edit?.text, "## a\n## b\nc")
    }

    /// The caret after the last newline is on the empty last line, not on the
    /// line above it.
    func testToggleHeadingAtTheEndOfTheDocumentEditsTheLastLine() {
        let edit = MarkdownFormat.toggleHeading(text: "a\n", selectedRange: NSRange(location: 2, length: 0), level: 2)
        XCTAssertEqual(edit?.text, "a\n## ")
        let second = MarkdownFormat.toggleHeading(text: "a\nb\n", selectedRange: NSRange(location: 4, length: 0), level: 1)
        XCTAssertEqual(second?.text, "a\nb\n# ")
    }

    func testToggleHeadingAfterCRLFPreservesLineBreak() {
        let edit = MarkdownFormat.toggleHeading(text: "a\r\nb", selectedRange: NSRange(location: 3, length: 0), level: 2)
        XCTAssertEqual(edit?.text, "a\r\n## b")
        XCTAssertEqual(edit?.replacedRange, NSRange(location: 3, length: 1))
    }

    func testHeadingThenBoldKeepsCRLFOutsideSelection() throws {
        let edit = try XCTUnwrap(MarkdownFormat.toggleHeading(text: "a\r\nb", selectedRange: NSRange(location: 0, length: 0), level: 2))
        XCTAssertEqual(edit.replacedRange, NSRange(location: 0, length: 1))
        XCTAssertEqual(edit.selectedRange, NSRange(location: 3, length: 0))
        let bold = MarkdownFormat.toggleWrapper("**", text: edit.text, selectedRange: NSRange(location: 0, length: 4))
        XCTAssertEqual(bold?.text, "**## a**\r\nb")
    }

    @MainActor
    func testHeadingAndNavigationUseCRLineEndings() throws {
        let text = "one\rtwo\rthree"
        let edit = try XCTUnwrap(MarkdownFormat.toggleHeading(
            text: text, selectedRange: NSRange(location: 9, length: 0), level: 1
        ))
        XCTAssertEqual(edit.text, "one\rtwo\r# three")
        let editor = MarkdownEditorView.makeTextView().1
        editor.string = edit.text
        editor.setSelectedRange(NSRange(location: 0, length: 0))
        EditorHeadingNavigation.move(editor, direction: 1)
        XCTAssertEqual(editor.selectedRange().location, 8)
    }

    func testHeadingAfterACombiningMarkUsesTheCaretLine() throws {
        let text = "one\n\u{0301}two\nthree\nfour"
        let position = (text as NSString).range(of: "three").location
        let edit = try XCTUnwrap(MarkdownFormat.toggleHeading(
            text: text, selectedRange: NSRange(location: position + 2, length: 0), level: 1
        ))
        XCTAssertEqual(Array(edit.text.utf16), Array("one\n\u{0301}two\n# three\nfour".utf16))
    }

    func testHeadingSelectionPreservesInteriorCRLFAndExcludesLastCRLF() {
        let edit = MarkdownFormat.toggleHeading(text: "#\r\nb\r\nc", selectedRange: NSRange(location: 0, length: 4), level: 1)
        XCTAssertEqual(edit?.text, "\r\n# b\r\nc")
        XCTAssertEqual(edit?.replacement, "\r\n# b")
    }

    func testHeadingAfterMixedLineBreaksAndCombiningMark() {
        let edit = MarkdownFormat.toggleHeading(text: "A\r\nb\n\u{0301}Z", selectedRange: NSRange(location: 7, length: 0), level: 1)
        XCTAssertEqual(edit?.text, "A\r\nb\n# \u{0301}Z")
    }

    /// Every offset of any text maps to one of the lines `lines(of:)` returns:
    /// the two used to disagree on "\r" and on the end of the text.
    func testLineIndexStaysInsideTheLinesItSplits() {
        for text in ["a\n", "a\n\n", "a\rb", "a\r\nb", "", "x\nx"] {
            let ns = text as NSString
            let count = MarkdownFormat.lines(of: text).count
            for offset in 0...ns.length {
                let index = MarkdownFormat.lineIndex(at: offset, in: ns)
                XCTAssertTrue((0..<count).contains(index), "\(text.debugDescription) at \(offset) gave \(index)")
            }
        }
    }

    func testToggleWrapperWrapsSelection() {
        let edit = MarkdownFormat.toggleWrapper("*", text: "abc", selectedRange: NSRange(location: 0, length: 3))
        XCTAssertEqual(edit?.text, "*abc*")
        XCTAssertEqual(edit?.selectedRange, NSRange(location: 1, length: 3))
    }

    func testToggleWrapperUnwrapsSelection() {
        let edit = MarkdownFormat.toggleWrapper("*", text: "*abc*", selectedRange: NSRange(location: 0, length: 5))
        XCTAssertEqual(edit?.text, "abc")
        XCTAssertEqual(edit?.selectedRange, NSRange(location: 0, length: 3))
    }

    func testToggleWrapperInsertsPairOnEmptySelection() {
        let edit = MarkdownFormat.toggleWrapper("**", text: "ab", selectedRange: NSRange(location: 2, length: 0))
        XCTAssertEqual(edit?.text, "ab****")
        XCTAssertEqual(edit?.selectedRange, NSRange(location: 4, length: 0))
    }

    func testToggleWrapperRemovesPairHuggingCaret() {
        let edit = MarkdownFormat.toggleWrapper("**", text: "****", selectedRange: NSRange(location: 2, length: 0))
        XCTAssertEqual(edit?.text, "")
        XCTAssertEqual(edit?.selectedRange, NSRange(location: 0, length: 0))
    }

    func testInsertLinkWrapsSelection() {
        let edit = MarkdownFormat.insertLink(text: "abc", selectedRange: NSRange(location: 0, length: 3))
        XCTAssertEqual(edit?.text, "[abc]()")
        XCTAssertEqual(edit?.selectedRange, NSRange(location: 6, length: 0))
    }

    func testInsertLinkEmptySelection() {
        let edit = MarkdownFormat.insertLink(text: "ab", selectedRange: NSRange(location: 2, length: 0))
        XCTAssertEqual(edit?.text, "ab[]()")
        XCTAssertEqual(edit?.selectedRange, NSRange(location: 3, length: 0))
    }

    func testHeadingNavigationKnowsFencesAndUnderlinedHeadings() {
        func headings(_ text: String) -> [Int] {
            let lines = MarkdownFormat.lines(of: text)
            var found: [Int] = []
            var at = -1
            while let next = EditorHeadingNavigation.targetLineIndex(in: lines, selectedLine: at, direction: 1) {
                found.append(next)
                at = next
            }
            return found
        }
        XCTAssertEqual(headings("# a\n```sh\n# not one\n```\n## b"), [0, 4])
        XCTAssertEqual(headings("~~~\n# x\n```\n# x\n~~~~\n# b"), [5])
        XCTAssertEqual(headings("````\n```\n# x\n````\n# b"), [4])
        XCTAssertEqual(headings("- item\n  ```\n  # x\n  ```\n# b"), [4])
        XCTAssertEqual(headings("```a`b\n# b"), [1], "a backtick after the fence makes it a code span")
        XCTAssertEqual(headings("Title\n=====\n\nSub\ntitle\n---\n\nx"), [0, 3])
        XCTAssertEqual(headings("Intro\n\n    ```\n\n# Real"), [4])
        XCTAssertEqual(headings("Intro\n\n  # Heading\n    # Code\n# Later"), [2, 4])
        XCTAssertEqual(headings("Intro\n\nText\n    ---\n\n# Real"), [5])
        XCTAssertEqual(headings("Title\r\n===\r\n\r\n# b\r\n"), [0, 3])
        // A break, a list, a quote, a table and front matter are no underlined headings.
        XCTAssertEqual(headings("a\n\n---\n\n- b\n---\n\n> c\n---\n\n| d |\n| --- |\n| e |"), [])
        XCTAssertEqual(headings("a\n\n- b\nmore\n---\n\n    code\n---\n\n| d\n---\n\n<b>\n---"), [])
        // A break ends what is above it and begins nothing itself.
        for rule in ["---", "***", "* * *", "_ _ _"] {
            XCTAssertEqual(headings("a\n\n\(rule)\nTitle\n---\nx"), [3], rule)
            XCTAssertEqual(headings("a\n\n\(rule)\n---"), [], rule)
        }
        XCTAssertEqual(headings("---\nno key\n# b\n---"), [2])
        XCTAssertEqual(headings("---\n\nNote: x\n\n# b\n\n---\n\n# c"), [4, 8], "a blank first line: no front matter")
        XCTAssertEqual(headings("- a\n  b\n  c\n---\n\n> a\nb\nc\n---"), [])
        XCTAssertEqual(headings("- ```sh\n  # x\n  ```\n\n# b\n\n1. ~~~\n   # x\n   ~~~\n\n# c"), [4, 10])
        XCTAssertEqual(headings("---\ntitle: x\n# note\n---\n# b"), [4])
        XCTAssertEqual(headings("---\n# a\n"), [1])
    }

    func testHeadingNavigationFindsNeighbours() {
        let lines = ["a", "# h1", "b", "## h2"]
        XCTAssertEqual(EditorHeadingNavigation.targetLineIndex(in: lines, selectedLine: 0, direction: 1), 1)
        XCTAssertEqual(EditorHeadingNavigation.targetLineIndex(in: lines, selectedLine: 2, direction: 1), 3)
        XCTAssertEqual(EditorHeadingNavigation.targetLineIndex(in: lines, selectedLine: 3, direction: -1), 1)
        XCTAssertNil(EditorHeadingNavigation.targetLineIndex(in: lines, selectedLine: 1, direction: -1))
        XCTAssertNil(EditorHeadingNavigation.targetLineIndex(in: lines, selectedLine: 3, direction: 1))
    }

    /// A bare caret stays put, or typing would replace the heading line.
    func testToggleHeadingKeepsABareCaret() {
        let add = MarkdownFormat.toggleHeading(text: "a\nTitle", selectedRange: NSRange(location: 4, length: 0), level: 2)
        XCTAssertEqual(add?.selectedRange, NSRange(location: 7, length: 0))
        let remove = MarkdownFormat.toggleHeading(text: "## Title", selectedRange: NSRange(location: 1, length: 0), level: 2)
        XCTAssertEqual(remove?.selectedRange, NSRange(location: 0, length: 0))
    }

    func testToggleWrapperTwiceOnASelectionRestoresTheText() throws {
        for marker in ["**", "*"] {
            let first = try XCTUnwrap(MarkdownFormat.toggleWrapper(marker, text: "a word b", selectedRange: NSRange(location: 2, length: 4)))
            let second = MarkdownFormat.toggleWrapper(marker, text: first.text, selectedRange: first.selectedRange)
            XCTAssertEqual(second?.text, "a word b")
            XCTAssertEqual(second?.selectedRange, NSRange(location: 2, length: 4))
        }
    }

    /// Italic inside bold adds italic; inside bold italic it removes italic.
    func testToggleWrapperTellsItalicFromBold() {
        let inBold = MarkdownFormat.toggleWrapper("*", text: "**word**", selectedRange: NSRange(location: 2, length: 4))
        XCTAssertEqual(inBold?.text, "***word***")
        let inBoth = MarkdownFormat.toggleWrapper("*", text: "***word***", selectedRange: NSRange(location: 3, length: 4))
        XCTAssertEqual(inBoth?.text, "**word**")
    }

    /// A closing marker before the caret is not half of an empty pair.
    func testToggleWrapperKeepsAClosingMarkerBeforeTheCaret() {
        let edit = MarkdownFormat.toggleWrapper("**", text: "**bold**", selectedRange: NSRange(location: 8, length: 0))
        XCTAssertEqual(edit?.text, "**bold******")
        XCTAssertEqual(edit?.selectedRange, NSRange(location: 10, length: 0))
    }
}
