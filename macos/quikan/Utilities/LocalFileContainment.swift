import Foundation

/// The one rule for "may this local path be reached from the open document":
/// the symlink-resolved target must be the base directory itself or sit below
/// it. Symlinks are resolved on both sides and the boundary carries a trailing
/// slash, so neither a link pointing outside nor a sibling that shares a name
/// prefix ("/docs" vs "/docs-evil") passes. Used by the `quikan-local://` scheme
/// handler, HTML export and the preview's link-click handler.
enum LocalFileContainment {
    /// True when `url` resolves to `base` or something inside it. A `base`
    /// without a trailing slash is treated as a directory.
    static func contains(_ url: URL, in base: URL) -> Bool {
        let basePath = resolvedPath(of: base)
        return isInside(url.standardized.resolvingSymlinksInPath().path, basePath: basePath)
    }

    /// Resolves `rawPath` against `base`, trying it as given and then once
    /// percent-decoded (so a literal "%20" in a file name keeps working).
    /// Returns the first contained candidate that exists, else the first
    /// contained one, in standardized but unresolved form, or nil when none is.
    static func containedFileURL(_ rawPath: String, relativeTo base: URL) -> URL? {
        let basePath = resolvedPath(of: base)
        let contained = [rawPath, percentDecoded(rawPath)]
            .map { base.appendingPathComponent($0).standardized }
            .filter { isInside($0.resolvingSymlinksInPath().path, basePath: basePath) }
        return contained.first { FileManager.default.fileExists(atPath: $0.path) } ?? contained.first
    }

    /// Decodes what is an escape and keeps any other "%", as the Windows host does:
    /// the page sends "50% off" as "50%%20off". "%00" stays, because a path ends at a NUL.
    static func percentDecoded(_ text: String) -> String {
        var decoded: [UInt8] = []
        var rest = Array(text.utf8)[...]
        while let byte = rest.popFirst() {
            let digits = String(decoding: rest.prefix(2), as: UTF8.self)
            if byte == UInt8(ascii: "%"), digits.count == 2, digits.allSatisfy(\.isHexDigit),
               let value = UInt8(digits, radix: 16), value != 0 {
                decoded.append(value)
                rest.removeFirst(2)
            } else {
                decoded.append(byte)
            }
        }
        return String(decoding: decoded, as: UTF8.self)
    }

    private static func resolvedPath(of base: URL) -> String {
        let dir = base.hasDirectoryPath ? base : URL(fileURLWithPath: base.path, isDirectory: true)
        return dir.standardized.resolvingSymlinksInPath().path
    }

    private static func isInside(_ resolved: String, basePath: String) -> Bool {
        let boundary = basePath.hasSuffix("/") ? basePath : basePath + "/"
        return resolved == basePath || resolved.hasPrefix(boundary)
    }
}
