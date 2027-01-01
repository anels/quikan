import XCTest
@testable import Quikan

final class RendererMessageDecodingTests: XCTestCase {
    // MARK: headings

    func testHeadingsValid() {
        let body: [[String: Any]] = [
            ["level": 1, "title": "A", "anchor": "a"],
            ["level": 2, "title": "B", "anchor": "b"],
        ]
        let items = RendererPayload.decodeHeadings(body)
        XCTAssertEqual(items?.map(\.title), ["A", "B"])
        XCTAssertEqual(items?.map(\.level), [1, 2])
        XCTAssertEqual(items?.map(\.anchor), ["a", "b"])
    }

    func testCurrentHeadingMatchesExactDOMIdentifier() throws {
        let anchors = ["café", "cafe\u{301}"]
        let headings = anchors.map { ["level": 1, "title": "Café", "anchor": $0] as [String: Any] }
        let items = try XCTUnwrap(RendererPayload.decodeHeadings(headings))
        for (index, anchor) in anchors.enumerated() {
            XCTAssertEqual(items.indices.filter { items[$0].matchesAnchor(anchor) }, [index])
        }
    }

    func testHeadingsEmptyArrayIsValid() {
        XCTAssertEqual(RendererPayload.decodeHeadings([[String: Any]]())?.count, 0)
    }

    func testHeadingsWrongTopLevelType() {
        XCTAssertNil(RendererPayload.decodeHeadings("nope"))
        XCTAssertNil(RendererPayload.decodeHeadings(["level": 1]))
        XCTAssertNil(RendererPayload.decodeHeadings([1, 2]))
    }

    func testHeadingsSkipsBadEntriesKeepsGoodOnes() {
        let body: [[String: Any]] = [
            ["level": 1, "title": "Good", "anchor": "good"],
            ["level": "2", "title": "Wrong level type", "anchor": "x"],
            ["level": 2, "title": "No anchor"],
            ["level": 3, "title": 5, "anchor": "y"],
            ["level": 2, "title": "Also good", "anchor": "also-good"],
        ]
        XCTAssertEqual(RendererPayload.decodeHeadings(body)?.map(\.title), ["Good", "Also good"])
    }

    // MARK: search status

    func testSearchStatusValid() {
        XCTAssertEqual(
            RendererPayload.decodeSearchStatus(["current": 2, "total": 5]),
            SearchStatus(current: 2, total: 5)
        )
    }

    func testSearchStatusWrongTopLevelType() {
        XCTAssertNil(RendererPayload.decodeSearchStatus("2/5"))
        XCTAssertNil(RendererPayload.decodeSearchStatus([2, 5]))
    }

    func testSearchStatusMissingKeys() {
        XCTAssertNil(RendererPayload.decodeSearchStatus(["current": 2]))
        XCTAssertNil(RendererPayload.decodeSearchStatus(["total": 5]))
        XCTAssertNil(RendererPayload.decodeSearchStatus([String: Any]()))
    }

    func testSearchStatusWrongValueTypes() {
        XCTAssertNil(RendererPayload.decodeSearchStatus(["current": "2", "total": 5]))
        XCTAssertNil(RendererPayload.decodeSearchStatus(["current": 2, "total": "5"]))
    }

    func testSearchStatusNonIntegerNumbers() {
        XCTAssertNil(RendererPayload.decodeSearchStatus(["current": 1.5, "total": 5]))
        XCTAssertNil(RendererPayload.decodeSearchStatus(["current": 1, "total": 5.5]))
    }

    // MARK: scroll

    func testScrollValid() {
        XCTAssertEqual(RendererPayload.decodeScroll(["line": 12.5]), 12.5)
    }

    func testScrollMalformed() {
        XCTAssertNil(RendererPayload.decodeScroll(12.5))
        XCTAssertNil(RendererPayload.decodeScroll([String: Any]()))
        XCTAssertNil(RendererPayload.decodeScroll(["line": "12"]))
    }

    // MARK: tasks

    func testTaskToggle() {
        XCTAssertEqual(
            RendererPayload.decodeTaskToggle(["line": 2, "text": "- [ ] one", "checked": true]),
            TaskToggle(line: 2, text: "- [ ] one", checked: true)
        )
        XCTAssertNil(RendererPayload.decodeTaskToggle(["line": -1, "text": "- [ ] one", "checked": true]))
        XCTAssertNil(RendererPayload.decodeTaskToggle(["line": 2, "checked": true]))
        XCTAssertNil(RendererPayload.decodeTaskToggle("- [ ] one"))
    }

    // MARK: render outcome

    func testRenderCompleteFlag() {
        XCTAssertTrue(RendererPayload.decodeRenderComplete(["hasDiagrams": true]))
        XCTAssertFalse(RendererPayload.decodeRenderComplete(["hasDiagrams": false]))
        XCTAssertFalse(RendererPayload.decodeRenderComplete([String: Any]()))
        XCTAssertFalse(RendererPayload.decodeRenderComplete("true"))
    }

    func testRenderFailureReason() {
        XCTAssertEqual(RendererPayload.decodeRenderFailure("boom"), "boom")
        XCTAssertEqual(RendererPayload.decodeRenderFailure(42), "unknown")
    }
}
