import Foundation

enum HTMLBuilder {
    static func rendererURL() -> URL? {
        Bundle.main.url(forResource: "renderer", withExtension: "html", subdirectory: "Web")
    }

    static func webResourcesDirectory() -> URL? {
        Bundle.main.resourceURL.map { $0.appendingPathComponent("Web") }
    }
}
