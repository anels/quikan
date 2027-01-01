import XCTest
@testable import Quikan

final class HTMLBuilderTests: XCTestCase {
    func test_rendererURL_isTheBundledPage() throws {
        let url = try XCTUnwrap(HTMLBuilder.rendererURL())

        XCTAssertEqual(url.lastPathComponent, "renderer.html")
    }

    func test_webResourcesDirectory_holdsTheRendererPage() throws {
        let directory = try XCTUnwrap(HTMLBuilder.webResourcesDirectory())

        XCTAssertEqual(directory.lastPathComponent, "Web")
        XCTAssertTrue(FileManager.default.fileExists(atPath: directory.appendingPathComponent("renderer.html").path))
    }
}
