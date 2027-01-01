import XCTest
@testable import Quikan

final class CrashLoopGuardTests: XCTestCase {
    private let start = ContinuousClock.now

    private func fail(_ guardState: inout CrashLoopGuard, at seconds: TimeInterval) -> CrashLoopGuard.Verdict {
        guardState.recordFailure(now: start + .seconds(seconds))
    }

    func test_firstThreeFailures_recover() {
        var g = CrashLoopGuard()
        XCTAssertEqual([1.0, 2, 3].map { fail(&g, at: $0) }, [.recover, .recover, .recover])
        XCTAssertFalse(g.isHalted)
    }

    func test_fourthFailure_resetsAndReloads_fifthHalts() {
        var g = CrashLoopGuard()
        for t in [1.0, 2, 3] { _ = fail(&g, at: t) }

        XCTAssertEqual(fail(&g, at: 4), .resetAndReload)
        XCTAssertFalse(g.isHalted)
        XCTAssertEqual(fail(&g, at: 5), .halt)
        XCTAssertTrue(g.isHalted)
    }

    func test_failuresOutsideTheWindow_startANewCount() {
        var g = CrashLoopGuard()
        for t in [1.0, 2, 3] { _ = fail(&g, at: t) }

        XCTAssertEqual(fail(&g, at: 30), .recover)
        XCTAssertEqual(g.consecutiveFailures, 1)
    }

    func testClockResetAndExactWindowBoundaryStartFresh() {
        for time in [0.0, 13.0] {
            var g = CrashLoopGuard()
            for t in [1.0, 2, 3] { _ = fail(&g, at: t) }
            XCTAssertEqual(fail(&g, at: time), .recover)
            XCTAssertEqual(g.consecutiveFailures, 1)
        }
    }

    func test_recordSuccess_clearsCountersButNotTheHalt() {
        var g = CrashLoopGuard()
        for t in [1.0, 2, 3, 4, 5] { _ = fail(&g, at: t) }

        g.recordSuccess()

        XCTAssertFalse(g.hasFailures)
        XCTAssertTrue(g.isHalted)
    }

    func test_resume_clearsTheHaltWithAFreshBudget() {
        var g = CrashLoopGuard()
        for t in [1.0, 2, 3, 4, 5] { _ = fail(&g, at: t) }

        g.resume()

        XCTAssertFalse(g.isHalted)
        XCTAssertFalse(g.hasFailures)
        XCTAssertEqual(fail(&g, at: 6), .recover)
    }
}
