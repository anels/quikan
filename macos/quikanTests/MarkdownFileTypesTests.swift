import UniformTypeIdentifiers
import XCTest
@testable import Quikan

final class MarkdownFileTypesTests: XCTestCase {

    func testMarkdownFileTypesIncludesMarkdownType() {
        XCTAssertTrue(UTType.markdownFileTypes.contains(.markdown))
    }

    /// The Open dialog accepts .md / .markdown however the runtime resolves their types
    func testMarkdownExtensionsConformToAcceptedTypes() throws {
        for ext in ["md", "markdown"] {
            let type = try XCTUnwrap(UTType(filenameExtension: ext))
            XCTAssertTrue(
                UTType.markdownFileTypes.contains { type.conforms(to: $0) },
                "\(ext) is not among the accepted types: \(type.identifier)"
            )
        }
    }

    func testMarkdownFileTypesHasNoDuplicates() {
        let types = UTType.markdownFileTypes
        XCTAssertEqual(types.count, Set(types).count)
    }


    /// The app declares its own types so .md counts as Markdown even through macOS 26
    func testInfoPlistImportsMarkdownType() throws {
        let declarations = try XCTUnwrap(
            Bundle.main.object(forInfoDictionaryKey: "UTImportedTypeDeclarations") as? [[String: Any]]
        )
        let markdown = try XCTUnwrap(
            declarations.first { $0["UTTypeIdentifier"] as? String == "net.daringfireball.markdown" }
        )
        let conformsTo = try XCTUnwrap(markdown["UTTypeConformsTo"] as? [String])
        XCTAssertTrue(conformsTo.contains("public.plain-text"))

        let tags = try XCTUnwrap(markdown["UTTypeTagSpecification"] as? [String: Any])
        let extensions = try XCTUnwrap(tags["public.filename-extension"] as? [String])
        XCTAssertEqual(Set(extensions), ["md", "markdown"])
    }
}
