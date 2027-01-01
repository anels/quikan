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
    /// Returns the first candidate that is contained, in standardized but
    /// unresolved form, or nil when none is.
    static func containedFileURL(_ rawPath: String, relativeTo base: URL) -> URL? {
        var candidates = [base.appendingPathComponent(rawPath).standardized]
        if let decoded = rawPath.removingPercentEncoding, decoded != rawPath {
            candidates.append(base.appendingPathComponent(decoded).standardized)
        }
        let basePath = resolvedPath(of: base)
        return candidates.first { isInside($0.resolvingSymlinksInPath().path, basePath: basePath) }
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
