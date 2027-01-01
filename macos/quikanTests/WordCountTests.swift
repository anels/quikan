import XCTest
@testable import Quikan

final class WordCountTests: XCTestCase {
    func testEmptyTextCountsNothing() {
        let counts = WordCount.counts(of: "")
        XCTAssertEqual(counts.words, 0)
        XCTAssertEqual(counts.readingMinutes, 0)
    }

    func testLatinWords() {
        let counts = WordCount.counts(of: "Hello, world! Two words here.")
        XCTAssertEqual(counts.words, 5)
        XCTAssertEqual(counts.readingMinutes, 1) // 5 words: under a minute, still shown as 1
    }

    func testPunctuationOnlyRunIsNotAWord() {
        // A run of punctuation between words must not count as a word itself
        XCTAssertEqual(WordCount.counts(of: "one --- two -- three").words, 3)
        XCTAssertEqual(WordCount.counts(of: "... !!! ?").words, 0)
    }

    func testCJKCountsEachCharacter() {
        let counts = WordCount.counts(of: "你好世界")
        XCTAssertEqual(counts.words, 4)
        // 4 CJK characters at 300 cpm round up to 1 minute
        XCTAssertEqual(counts.readingMinutes, 1)
    }

    func testCJKIgnoresPunctuationAndSticksTogether() {
        // CJK text has no spaces: a naive whitespace split would count the
        // whole paragraph as one word.
        XCTAssertEqual(WordCount.counts(of: "你好，世界！欢迎回来。").words, 8)
    }

    func testMixedTextSplitsByScript() {
        // "Hello 世界 world" = 2 Latin words + 2 CJK characters
        XCTAssertEqual(WordCount.counts(of: "Hello 世界 world").words, 4)
    }

    func testKanaAndHangulCount() {
        XCTAssertEqual(WordCount.counts(of: "こんにちは").words, 5)
        XCTAssertEqual(WordCount.counts(of: "안녕하세요").words, 5)
        XCTAssertEqual(WordCount.counts(of: "ﾊﾛｰ").words, 3) // halfwidth katakana
    }

    func testReadingTimeRoundsUp() {
        // 300 CJK characters: exactly 1 minute at 300 cpm
        let exact = WordCount.counts(of: String(repeating: "字", count: 300))
        XCTAssertEqual(exact.readingMinutes, 1)
        // 301 characters spill into a second minute
        let over = WordCount.counts(of: String(repeating: "字", count: 301))
        XCTAssertEqual(over.readingMinutes, 2)
        // 440 Latin words: exactly 2 minutes at 220 wpm
        let latin = WordCount.counts(of: String(repeating: "word ", count: 440))
        XCTAssertEqual(latin.words, 440)
        XCTAssertEqual(latin.readingMinutes, 2)
    }

    func testMixedReadingTimeCombinesBothRates() {
        // 220 Latin words (1 min) + 300 CJK characters (1 min) = 2 minutes
        let text = String(repeating: "word ", count: 220) + String(repeating: "字", count: 300)
        let counts = WordCount.counts(of: text)
        XCTAssertEqual(counts.words, 520)
        XCTAssertEqual(counts.readingMinutes, 2)
    }

    func testNumbersCountAsWords() {
        XCTAssertEqual(WordCount.counts(of: "version 2 released 2026").words, 4)
    }

    /// windows/src/text.test.ts runs the same file. Read from the source tree:
    /// a file under macos/quikanTests/ would change the generated project.
    func testAgreesWithTheSharedCases() throws {
        struct Case: Decodable {
            let name, text: String
            let `repeat`, words, minutes: Int
        }
        let url = repoFile("shared/fixtures/word-count.json")
        let cases = try JSONDecoder().decode([Case].self, from: Data(contentsOf: url))
        XCTAssertFalse(cases.isEmpty)
        for vector in cases {
            let counts = WordCount.counts(of: String(repeating: vector.text, count: vector.repeat))
            XCTAssertEqual(counts.words, vector.words, vector.name)
            XCTAssertEqual(counts.readingMinutes, vector.minutes, vector.name)
        }
    }

    func testStatusBarStringsAreFormatted() {
        // The plural rules come from the stringsdict files; the format call
        // must not crash and must embed the count.
        XCTAssertTrue(StatusBarView.wordCountText(1).contains("1"))
        XCTAssertTrue(StatusBarView.readingTimeText(3).contains("3"))
        let summary = FolderSearchView.summary(hits: 12, lines: 7, files: 3)
        XCTAssertTrue(summary.contains("12") && summary.contains("7") && summary.contains("3") && !summary.contains("@"), summary)
    }
}
