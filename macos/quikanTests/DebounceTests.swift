import XCTest
@testable import Quikan

@MainActor
final class DebounceTests: XCTestCase {
    private let sut = Debounce()
    private var ran: [String] = []

    func test_schedule_runsOnlyTheLastActionOfABurst() async throws {
        sut.schedule(after: .milliseconds(20)) { self.ran.append("first") }
        sut.schedule(after: .milliseconds(20)) { self.ran.append("last") }
        XCTAssertEqual(ran, [])

        try await Task.sleep(for: .milliseconds(200))

        XCTAssertEqual(ran, ["last"])
    }

    func test_flush_runsAWaitingActionOnce() async throws {
        sut.schedule(after: .milliseconds(20)) { self.ran.append("typed") }

        XCTAssertTrue(sut.flush())
        XCTAssertFalse(sut.flush())
        try await Task.sleep(for: .milliseconds(200))

        XCTAssertEqual(ran, ["typed"])
    }

    func test_cancel_dropsAWaitingAction() async throws {
        sut.schedule(after: .milliseconds(20)) { self.ran.append("typed") }

        sut.cancel()
        try await Task.sleep(for: .milliseconds(200))

        XCTAssertEqual(ran, [])
        XCTAssertFalse(sut.flush())
    }
}
