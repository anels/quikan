import AVFoundation
import Foundation

/// Every file read goes through `LocalFileContainment`. Whatever cannot be
/// inlined stays untouched and is listed in `missing` (path plus reason), so
/// the caller can report it instead of the export silently losing it.
enum HTMLInliner {
    typealias Result = (html: String, missing: [String])

    private static let localPrefix = "quikan-local://"

    /// The path of a `quikan-local://<folder token>/<path>` URL.
    private static func localPath(_ url: String) -> String? {
        guard url.hasPrefix(localPrefix) else { return nil }
        let rest = url.dropFirst(localPrefix.count)
        guard let slash = rest.firstIndex(of: "/") else { return nil }
        return String(rest[rest.index(after: slash)...])
    }

    /// Stylesheets first, then local media. KaTeX fonts (relative URLs inside
    /// the CSS) cannot be resolved and fall back to system fonts.
    static func selfContainedHTML(from html: String, baseURL: URL?, bundleResourceURL: URL?) async throws -> Result {
        let styles = inlineStylesheets(in: html, bundleResourceURL: bundleResourceURL)
        let media = try await inlineLocalMedia(in: styles.html, baseURL: baseURL)
        return (media.html, styles.missing + media.missing)
    }

    // MARK: - Stylesheets

    /// Replaces `<link rel="stylesheet">` tags that point into the bundle's
    /// `Web/` folder with inline `<style>` blocks. Remote stylesheets stay.
    static func inlineStylesheets(in html: String, bundleResourceURL: URL?) -> Result {
        guard let regex = try? NSRegularExpression(pattern: "<link\\b[^>]*>", options: [.caseInsensitive]) else {
            return (html, [])
        }
        var missing: [String] = []
        let output = replaceMatches(of: regex, in: html) { tag in
            guard let href = stylesheetHREF(in: tag), !isRemote(href) else { return tag }
            guard let bundleResourceURL else {
                missing.append("Web/\(href): bundle resources unavailable")
                return tag
            }
            let webDirectory = bundleResourceURL.appendingPathComponent("Web", isDirectory: true)
            // A "../" in the href must not climb out of the bundle's Web folder.
            guard let fileURL = LocalFileContainment.containedFileURL(href, relativeTo: webDirectory) else {
                missing.append("Web/\(href): outside the bundle resources")
                return tag
            }
            do {
                let css = try String(contentsOf: fileURL, encoding: .utf8)
                return "<style>\(css)</style>"
            } catch {
                missing.append("Web/\(href): \(error.localizedDescription)")
                return tag
            }
        }
        return (output, missing)
    }

    /// The href of a `<link>` tag that loads a stylesheet, whatever order its
    /// attributes appear in.
    static func stylesheetHREF(in tag: String) -> String? {
        guard let rel = attributeValue("rel", in: tag),
              rel.range(of: "stylesheet", options: .caseInsensitive) != nil,
              let href = attributeValue("href", in: tag)
        else { return nil }
        return href
    }

    /// The entity-decoded value of one attribute in a tag, in double or
    /// single quotes. The name must start after whitespace, so `data-src`
    /// does not answer to `src`.
    static func attributeValue(_ name: String, in tag: String) -> String? {
        let pattern = "(?<=\\s)" + NSRegularExpression.escapedPattern(for: name) + "\(attributeTail)"
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]),
              let match = regex.firstMatch(in: tag, range: NSRange(tag.startIndex..., in: tag))
        else { return nil }
        return quotedValue(of: match, in: tag).map(decodeEntities)
    }

    // MARK: - Local media

    /// Replaces `quikan-local://` URLs in the `src`, `srcset` and `poster`
    /// attributes of every tag with `data:` URLs.
    static func inlineLocalMedia(in html: String, baseURL: URL?) async throws -> Result {
        guard let baseURL else { return (html, []) }
        let tagPattern = #"<[A-Za-z][A-Za-z0-9-]*(?:"[^"]*"|'[^']*'|[^>"'])*>"#
        let attributePattern = "(?<=\\s)(src|srcset|poster|type)\(attributeTail)"
        guard let tagRegex = try? NSRegularExpression(pattern: tagPattern),
              let attributeRegex = try? NSRegularExpression(pattern: attributePattern, options: [.caseInsensitive])
        else { return (html, []) }

        let resolver = Resolver(baseURL: baseURL, snapshotMedia: html.contains("#t=") || html.contains("&amp;t="))
        var output = ""
        var cursor = html.startIndex
        for match in tagRegex.matches(in: html, range: NSRange(html.startIndex..., in: html)) {
            guard let range = Range(match.range, in: html) else { continue }
            let tag = String(html[range])
            guard tag.contains(localPrefix) else { continue }
            output += html[cursor..<range.lowerBound]
            let tagName = tag.dropFirst().prefix { !$0.isWhitespace && $0 != ">" && $0 != "/" }.lowercased()
            let sourceMIME: String?
            if tagName == "source", let src = attributeValue("src", in: tag), let path = localPath(src) {
                sourceMIME = try await resolver.embed(path, allowClip: true)?.clippedMIME
            } else {
                sourceMIME = nil
            }
            output += try await replaceAttributes(of: attributeRegex, in: tag) { name, quote, value in
                let decoded = decodeEntities(value)
                let rewritten: String
                switch name.lowercased() {
                case "type":
                    // A source's declared type must match the output container.
                    guard let sourceMIME else { return nil }
                    rewritten = sourceMIME
                case "srcset":
                    rewritten = try await rewriteSrcset(decoded, resolver: resolver)
                default:
                    guard let path = localPath(decoded) else { return nil }
                    let allowClip = name.lowercased() == "src" && ["video", "audio", "source"].contains(tagName)
                    rewritten = try await resolver.embed(path, allowClip: allowClip)?.url ?? decoded
                }
                guard rewritten != decoded else { return nil }
                return "\(name)=\(quote)\(escape(rewritten, quote: quote))\(quote)"
            }
            cursor = range.upperBound
        }
        output += html[cursor...]
        try resolver.checkSnapshots()
        return (output, resolver.missing)
    }

    /// Rewrites each candidate URL of a srcset and keeps descriptors such as
    /// `2x` or `480w`. Everything between URLs is copied as is.
    private static func rewriteSrcset(_ srcset: String, resolver: Resolver) async throws -> String {
        var output = ""
        var index = srcset.startIndex
        let end = srcset.endIndex
        while index < end {
            while index < end, srcset[index].isWhitespace || srcset[index] == "," {
                output.append(srcset[index])
                index = srcset.index(after: index)
            }
            guard index < end else { break }
            let urlStart = index
            while index < end, !srcset[index].isWhitespace { index = srcset.index(after: index) }
            var url = String(srcset[urlStart..<index])
            // Commas right after the URL end the candidate (no descriptor).
            var trailing = ""
            while url.hasSuffix(",") {
                trailing.append(",")
                url.removeLast()
            }
            if let path = localPath(url), let embedded = try await resolver.embed(path, allowClip: false) {
                output += embedded.url
            } else {
                output += url
            }
            output += trailing
            if trailing.isEmpty {
                let descriptorStart = index
                while index < end, srcset[index] != "," { index = srcset.index(after: index) }
                output += srcset[descriptorStart..<index]
            }
        }
        return output
    }

    enum MediaChanged: LocalizedError {
        case duringExport

        var errorDescription: String? {
            NSLocalizedString("export_media_changed", comment: "")
        }
    }

    private struct EmbeddedMedia {
        let url: String
        let clippedMIME: String?
    }

    /// A file contributes the same source bytes to full-length and clipped references.
    private final class Resolver {
        let baseURL: URL
        let snapshotMedia: Bool
        private(set) var missing: [String] = []
        private var cache: [URL: [String: EmbeddedMedia]] = [:]
        private var failedReferences: Set<String> = []
        private var snapshots: [URL: (file: URL, version: FileVersion)] = [:]
        private var resolvedPaths: [String: URL?] = [:]
        private var folder: URL?

        init(baseURL: URL, snapshotMedia: Bool) {
            self.baseURL = baseURL
            self.snapshotMedia = snapshotMedia
        }

        deinit {
            if let folder { try? FileManager.default.removeItem(at: folder) }
        }

        private struct FileVersion: Equatable {
            let size: UInt64?
            let modified: Date?
            let inode: UInt64?
            let volume: UInt64?

            init(_ url: URL) throws {
                let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
                size = (attributes[.size] as? NSNumber)?.uint64Value
                modified = attributes[.modificationDate] as? Date
                inode = (attributes[.systemFileNumber] as? NSNumber)?.uint64Value
                volume = (attributes[.systemNumber] as? NSNumber)?.uint64Value
            }
        }

        func checkSnapshots() throws {
            for (url, snapshot) in snapshots where (try? FileVersion(url)) != snapshot.version {
                throw MediaChanged.duringExport
            }
            for (path, url) in resolvedPaths {
                guard let url, snapshots[url] != nil else { continue }
                if LocalFileContainment.containedFileURL(path, relativeTo: baseURL)?.resolvingSymlinksInPath() != url {
                    throw MediaChanged.duringExport
                }
            }
        }

        func embed(_ rawPath: String, allowClip: Bool) async throws -> EmbeddedMedia? {
            try Task.checkCancellation()
            // Cut before decoding, so an encoded # stays in the file name.
            let filePath = String(rawPath.prefix { $0 != "?" && $0 != "#" })
            let path = filePath.removingPercentEncoding ?? filePath
            let url: URL?
            if let cached = resolvedPaths[path] {
                url = cached
            } else {
                let target = LocalFileContainment.containedFileURL(path, relativeTo: baseURL)?.resolvingSymlinksInPath()
                url = target.flatMap { LocalFileContainment.contains($0, in: baseURL) ? $0 : nil }
                resolvedPaths[path] = .some(url)
                if url == nil { missing.append("\(path): outside the document folder") }
            }
            guard let url else { return nil }
            let mime = LocalSchemeHandler.mimeType(for: url.pathExtension)
            let isPlayable = mime?.hasPrefix("video/") == true || mime?.hasPrefix("audio/") == true
            let fragment = allowClip && isPlayable ? MediaRange.temporalValue(in: rawPath) : nil
            let key = fragment.map { "t=" + $0 } ?? ""
            if let cached = cache[url]?[key] { return cached }
            let reference = fragment.map { path + "#t=" + $0 } ?? path
            guard !failedReferences.contains(reference) else { return nil }
            do {
                guard let mime else { throw MediaFailure.unsupported }
                let data: Data
                let clippedMIME: String?
                if isPlayable && (snapshotMedia || fragment != nil) {
                    let source = try snapshot(url)
                    if let fragment {
                        let range = try MediaRange(fragment)
                        let result = try await clip(source: source, mime: mime, range: range)
                        data = result.data
                        clippedMIME = result.mime
                    } else {
                        data = try read(source)
                        clippedMIME = nil
                    }
                } else {
                    data = try read(url)
                    clippedMIME = nil
                }
                let embedded = EmbeddedMedia(url: "data:\(clippedMIME ?? mime);base64,\(data.base64EncodedString())",
                                             clippedMIME: clippedMIME)
                cache[url, default: [:]][key] = embedded
                return embedded
            } catch let error as MediaChanged {
                throw error
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                failedReferences.insert(reference)
                missing.append("\(reference): \(error.localizedDescription)")
                return nil
            }
        }

        private func read(_ url: URL) throws -> Data {
            let limit = LocalSchemeHandler.maxServedFileSize
            let size = try url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
            guard size.isRegularFile == true else { throw MediaFailure.unsupported }
            if let bytes = size.fileSize, bytes > limit { throw MediaFailure.tooLarge }
            let handle = try FileHandle(forReadingFrom: url)
            defer { try? handle.close() }
            let data = try handle.read(upToCount: limit + 1) ?? Data()
            if data.count > limit { throw MediaFailure.tooLarge }
            if data.isEmpty { throw MediaFailure.empty }
            return data
        }

        private func snapshot(_ url: URL) throws -> URL {
            if let saved = snapshots[url] { return saved.file }
            let version = try FileVersion(url)
            let data = try read(url)
            guard (try? FileVersion(url)) == version else { throw MediaChanged.duringExport }
            let folder: URL
            if let existing = self.folder {
                folder = existing
            } else {
                folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false,
                                                        attributes: [.posixPermissions: 0o700])
                self.folder = folder
            }
            let file = folder.appendingPathComponent(UUID().uuidString).appendingPathExtension(url.pathExtension)
            try data.write(to: file)
            snapshots[url] = (file, version)
            return file
        }

        private func clip(source: URL, mime: String, range: MediaRange) async throws -> (data: Data, mime: String) {
            let asset = AVURLAsset(url: source, options: [
                AVURLAssetOverrideMIMETypeKey: mime,
                AVURLAssetReferenceRestrictionsKey: NSNumber(value: AVAssetReferenceRestrictions.forbidAll.rawValue),
                AVURLAssetPreferPreciseDurationAndTimingKey: true
            ])
            let duration = try await asset.load(.duration)
            let timeRange = try range.inAsset(duration)
            let audio = mime.hasPrefix("audio/")
            let type: AVFileType = audio ? .m4a : .mp4
            let preset = audio ? AVAssetExportPresetAppleM4A : AVAssetExportPresetHighestQuality
            let passthrough = AVAssetExportSession(asset: asset, presetName: AVAssetExportPresetPassthrough)
            let session = passthrough?.supportedFileTypes.contains(type) == true
                ? passthrough : AVAssetExportSession(asset: asset, presetName: preset)
            guard let session, session.supportedFileTypes.contains(type) else { throw MediaFailure.cannotClip }
            session.timeRange = timeRange
            session.shouldOptimizeForNetworkUse = true
            let output = source.deletingLastPathComponent().appendingPathComponent(UUID().uuidString)
                .appendingPathExtension(audio ? "m4a" : "mp4")
            defer { try? FileManager.default.removeItem(at: output) }
            if #available(macOS 15, *) {
                try await session.export(to: output, as: type)
            } else {
                session.outputURL = output
                session.outputFileType = type
                try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                    session.exportAsynchronously {
                        if session.status == .completed {
                            continuation.resume()
                        } else {
                            continuation.resume(throwing: session.error ?? MediaFailure.cannotClip)
                        }
                    }
                }
            }
            try Task.checkCancellation()
            return (try read(output), audio ? "audio/mp4" : "video/mp4")
        }
    }

    private enum MediaFailure: LocalizedError {
        case unsupported, tooLarge, empty, invalidRange, cannotClip

        var errorDescription: String? {
            switch self {
            case .unsupported: "not an image or media file"
            case .tooLarge: "too large"
            case .empty: "empty file"
            case .invalidRange: NSLocalizedString("export_media_invalid_range", comment: "")
            case .cannotClip: NSLocalizedString("export_media_clip_failed", comment: "")
            }
        }
    }

    private struct MediaRange {
        let start: Double
        let end: Double?

        static func temporalValue(in url: String) -> String? {
            guard let hash = url.firstIndex(of: "#") else { return nil }
            return url[url.index(after: hash)...].split(separator: "&")
                .first { $0.hasPrefix("t=") }.map { String($0.dropFirst(2)) }
        }

        init(_ value: String) throws {
            let decoded = value.removingPercentEncoding ?? value
            let npt = decoded.hasPrefix("npt:") ? String(decoded.dropFirst(4)) : decoded
            let parts = npt.split(separator: ",", omittingEmptySubsequences: false)
            guard let first = parts.first, parts.count <= 2, parts.contains(where: { !$0.isEmpty }) else {
                throw MediaFailure.invalidRange
            }
            start = first.isEmpty ? 0 : try Self.seconds(first)
            end = parts.count == 2 && !parts[1].isEmpty ? try Self.seconds(parts[1]) : nil
            if let end, end <= start { throw MediaFailure.invalidRange }
        }

        private static func seconds(_ value: Substring) throws -> Double {
            let fields = value.split(separator: ":", omittingEmptySubsequences: false)
            let secondPattern = #"^[0-9]+(?:\.[0-9]*)?$"#
            guard let tail = fields.last, tail.range(of: secondPattern, options: .regularExpression) != nil,
                  let seconds = Double(tail), seconds.isFinite else { throw MediaFailure.invalidRange }
            if fields.count == 1 { return seconds }
            guard fields.count == 3, fields[0].range(of: #"^[0-9]+$"#, options: .regularExpression) != nil,
                  fields[1].range(of: #"^[0-9]{2}$"#, options: .regularExpression) != nil,
                  let hours = Double(fields[0]), hours.isFinite,
                  let minutes = Double(fields[1]), minutes < 60, seconds < 60 else { throw MediaFailure.invalidRange }
            return hours * 3600 + minutes * 60 + seconds
        }

        func inAsset(_ duration: CMTime) throws -> CMTimeRange {
            guard duration.isNumeric else { throw MediaFailure.invalidRange }
            let finish = min(end ?? duration.seconds, duration.seconds)
            guard finish.isFinite, start < finish else { throw MediaFailure.invalidRange }
            let range = CMTimeRange(start: CMTime(seconds: start, preferredTimescale: 600_000),
                                    end: CMTime(seconds: finish, preferredTimescale: 600_000))
            guard range.isValid, !range.isEmpty else { throw MediaFailure.invalidRange }
            return range
        }
    }

    // MARK: - Entities

    /// Decodes the entities `outerHTML` can emit in an attribute value, plus
    /// numeric references. Unknown entities are left as written.
    static func decodeEntities(_ text: String) -> String {
        guard text.contains("&"),
              let regex = try? NSRegularExpression(pattern: "&(#[xX][0-9A-Fa-f]+|#[0-9]+|amp|lt|gt|quot|apos|nbsp);")
        else { return text }
        return replaceMatches(of: regex, in: text) { entity in
            let body = entity.dropFirst().dropLast()
            switch body {
            case "amp": return "&"
            case "lt": return "<"
            case "gt": return ">"
            case "quot": return "\""
            case "apos": return "'"
            case "nbsp": return "\u{00A0}"
            default:
                let isHex = body.hasPrefix("#x") || body.hasPrefix("#X")
                let digits = body.dropFirst(isHex ? 2 : 1)
                guard let code = UInt32(digits, radix: isHex ? 16 : 10),
                      let scalar = Unicode.Scalar(code)
                else { return entity }
                return String(Character(scalar))
            }
        }
    }

    private static func escape(_ value: String, quote: Character) -> String {
        let amp = value.replacingOccurrences(of: "&", with: "&amp;")
        return amp.replacingOccurrences(of: String(quote), with: quote == "\"" ? "&quot;" : "&#39;")
    }

    // MARK: - Helpers

    /// `=` with optional whitespace around it, then a double or single quoted
    /// value (groups 2 and 3 after a one-group name prefix, 1 and 2 without).
    private static let attributeTail = "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)')"

    private static func isRemote(_ href: String) -> Bool {
        href.hasPrefix("//") || href.range(of: "^[A-Za-z][A-Za-z0-9+.-]*:", options: .regularExpression) != nil
    }

    /// The raw text of whichever quoted-value group matched, the last two
    /// capture groups of the pattern.
    private static func quotedValue(of match: NSTextCheckingResult, in text: String) -> String? {
        let last = match.numberOfRanges - 1
        for index in [last - 1, last] where match.range(at: index).location != NSNotFound {
            if let range = Range(match.range(at: index), in: text) { return String(text[range]) }
        }
        return nil
    }

    private static func replaceMatches(
        of regex: NSRegularExpression, in text: String, _ transform: (String) -> String
    ) -> String {
        var output = ""
        var cursor = text.startIndex
        regex.enumerateMatches(in: text, range: NSRange(text.startIndex..., in: text)) { match, _, _ in
            guard let match, let range = Range(match.range, in: text) else { return }
            output += text[cursor..<range.lowerBound]
            output += transform(String(text[range]))
            cursor = range.upperBound
        }
        output += text[cursor...]
        return output
    }

    /// Like `replaceMatches` for the `name = "value"` attributes of one tag.
    /// `transform` gets the attribute name, the quote character and the raw
    /// value, and returns the replacement text or nil to keep the attribute.
    private static func replaceAttributes(
        of regex: NSRegularExpression, in tag: String,
        _ transform: (_ name: String, _ quote: Character, _ value: String) async throws -> String?
    ) async throws -> String {
        var output = ""
        var cursor = tag.startIndex
        for match in regex.matches(in: tag, range: NSRange(tag.startIndex..., in: tag)) {
            guard let range = Range(match.range, in: tag),
                  let nameRange = Range(match.range(at: 1), in: tag),
                  let value = quotedValue(of: match, in: tag)
            else { continue }
            let quote: Character = match.range(at: 2).location != NSNotFound ? "\"" : "'"
            guard let replacement = try await transform(String(tag[nameRange]), quote, value) else { continue }
            output += tag[cursor..<range.lowerBound]
            output += replacement
            cursor = range.upperBound
        }
        output += tag[cursor...]
        return output
    }
}
