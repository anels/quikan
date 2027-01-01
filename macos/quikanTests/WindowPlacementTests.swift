import AppKit
import XCTest
@testable import Quikan

final class WindowPlacementTests: XCTestCase {
    private let visibleFrame = NSRect(x: 0, y: 0, width: 1920, height: 1170)
    private let size = NSSize(width: 960, height: 732)

    func test_cascadesOneStepDownRightFromReference() {
        let reference = NSRect(x: 480, y: 328, width: 960, height: 732)
        let point = WindowPlacement.cascadedTopLeft(from: reference, windowSize: size, visibleFrame: visibleFrame)
        XCTAssertEqual(point, NSPoint(x: 480 + WindowPlacement.cascadeOffset, y: 1060 - WindowPlacement.cascadeOffset))
    }

    func test_overflowBottomWrapsToScreenTopLeft() {
        let reference = NSRect(x: 480, y: 10, width: 960, height: 732)
        let point = WindowPlacement.cascadedTopLeft(from: reference, windowSize: size, visibleFrame: visibleFrame)
        XCTAssertEqual(point, NSPoint(x: 0, y: 1170))
    }

    func test_overflowRightWrapsToScreenTopLeft() {
        let reference = NSRect(x: 950, y: 328, width: 960, height: 732)
        let point = WindowPlacement.cascadedTopLeft(from: reference, windowSize: size, visibleFrame: visibleFrame)
        XCTAssertEqual(point, NSPoint(x: 0, y: 1170))
    }

    func test_staysOnScreenNoMatterHowManyLayers() {
        var frame = NSRect(x: 480, y: 328, width: size.width, height: size.height)
        for _ in 0 ..< 100 {
            let point = WindowPlacement.cascadedTopLeft(from: frame, windowSize: size, visibleFrame: visibleFrame)
            frame = NSRect(x: point.x, y: point.y - size.height, width: size.width, height: size.height)
            XCTAssertTrue(visibleFrame.contains(frame), "\(frame)")
        }
    }

    func test_clampsToScreenTopWhenReferenceIsAboveIt() {
        let reference = NSRect(x: 100, y: 500, width: 960, height: 732)
        let point = WindowPlacement.cascadedTopLeft(from: reference, windowSize: size, visibleFrame: visibleFrame)
        XCTAssertEqual(point.y, 1170)
    }
}
