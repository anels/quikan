import WebKit

final class LocalSchemeHandler: NSObject, WKURLSchemeHandler {
    /// Switching documents clears the cache: entries are keyed by path, whose
    /// meaning changes with the base.
    var baseDirectory: URL? {
        didSet {
            guard oldValue != baseDirectory else { return }
            cacheLock.lock()
            cache.removeAll()
            cacheOrder.removeAll()
            cacheBytes = 0
            cacheLock.unlock()
        }
    }

    /// Every re-render re-requests all images and a custom scheme gets no HTTP
    /// caching, so entries are cached by path and revalidated by modification
    /// date, which picks up a replaced image.
    private final class CachedResource {
        let data: Data
        let modified: Date?

        init(data: Data, modified: Date?) {
            self.data = data
            self.modified = modified
        }
    }

    /// A single image larger than this is served without caching: caching it
    /// would evict the rest of the document's images for one entry.
    static let maxCachedFileSize = 16_000_000
    /// Larger files are refused before reading: Data(contentsOf:) has no upper
    /// bound, so one multi-GB file would be read whole into memory.
    static let maxServedFileSize = 256_000_000

    private enum SchemeError: Error {
        case fileTooLarge
    }
    /// Total bytes the cache may hold; least recently used entries go first.
    static let maxCacheBytes = 256_000_000

    /// Removes one entry's bytes and its LRU-order position; the caller holds
    /// cacheLock.
    private func removeFromCache(key: String) {
        if let removed = cache.removeValue(forKey: key) {
            cacheBytes -= removed.data.count
        }
        if let index = cacheOrder.firstIndex(of: key) {
            cacheOrder.remove(at: index)
        }
    }

    /// Replaced by tests to change a file in the middle of a read.
    var readData: (URL) throws -> Data = { try Data(contentsOf: $0) }

    private let cacheLock = NSLock()
    private var cache: [String: CachedResource] = [:]
    /// Insertion-and-access order, oldest first: the LRU eviction list.
    private var cacheOrder: [String] = []
    private var cacheBytes = 0

    /// Tasks started and not yet answered or stopped. Main thread only, as are
    /// all calls on a task: a call after `stop` raises an exception.
    private var pending: [ObjectIdentifier: DispatchWorkItem] = [:]
    /// One file at a time, so parts of a large video do not pile up in memory.
    private let readQueue = DispatchQueue(label: "quikan.local-scheme", qos: .userInitiated)

    /// A file, or the part of it that a `Range` header asked for.
    private struct Payload {
        let data: Data
        /// The size of the whole file.
        let total: Int
        /// nil for the whole file; empty when none of the asked bytes exist.
        let part: Range<Int>?
    }

    func webView(_: WKWebView, start urlSchemeTask: any WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url else {
            urlSchemeTask.didFailWithError(URLError(.badURL))
            return
        }

        guard let base = baseDirectory else {
            urlSchemeTask.didFailWithError(URLError(.fileDoesNotExist))
            return
        }

        // URL form: quikan-local://<folder token>/<relative-path>
        // The relative path lives in url.path, which Foundation has already
        // percent-decoded once. Decoding again would turn a file literally
        // named "a%20b.png" into "a b.png", so only fall back to a second
        // decode when the once-decoded path matches no file (some WebKit
        // builds deliver custom-scheme paths undecoded).
        let rawPath = url.path.hasPrefix("/") ? String(url.path.dropFirst()) : url.path
        guard !rawPath.isEmpty else {
            urlSchemeTask.didFailWithError(URLError(.badURL))
            return
        }

        // Security: only images and media inside the base are served, so a page
        // cannot read notes, keys or code. Both checks follow symlinks: a link named
        // shot.png must not serve notes.md, nor a file from outside the base.
        guard let fileURL = Self.containedFileURL(rawPath, relativeTo: base),
              let mimeType = Self.mimeType(for: fileURL.resolvingSymlinksInPath().pathExtension)
        else {
            urlSchemeTask.didFailWithError(URLError(.noPermissionsToReadFile))
            return
        }

        // The file is read off the main thread, so a large one does not stall
        // the app, and delivered back on it unless WebKit stopped the task.
        let range = urlSchemeTask.request.value(forHTTPHeaderField: "Range")
        let id = ObjectIdentifier(urlSchemeTask)
        let read = DispatchWorkItem {
            let result = Result { try self.load(fileURL: fileURL, base: base, range: range) }
            DispatchQueue.main.async {
                guard self.pending.removeValue(forKey: id) != nil else { return }
                switch result {
                case let .success(payload):
                    urlSchemeTask.didReceive(Self.response(for: payload, url: url, mimeType: mimeType))
                    urlSchemeTask.didReceive(payload.data)
                    urlSchemeTask.didFinish()
                case let .failure(error):
                    urlSchemeTask.didFailWithError(error)
                }
            }
        }
        pending[id] = read
        readQueue.async(execute: read)
    }

    func webView(_: WKWebView, stop urlSchemeTask: any WKURLSchemeTask) {
        pending.removeValue(forKey: ObjectIdentifier(urlSchemeTask))?.cancel()
    }

    private static func response(for payload: Payload, url: URL, mimeType: String) -> URLResponse {
        guard let part = payload.part else {
            return URLResponse(url: url, mimeType: mimeType,
                               expectedContentLength: payload.data.count, textEncodingName: nil)
        }
        let bytes = part.isEmpty ? "*" : "\(part.lowerBound)-\(part.upperBound - 1)"
        let headers = [
            "Content-Type": mimeType,
            "Content-Length": String(payload.data.count),
            "Content-Range": "bytes \(bytes)/\(payload.total)",
            "Accept-Ranges": "bytes",
        ]
        // Only an invalid HTTP version makes this nil.
        return HTTPURLResponse(url: url, statusCode: part.isEmpty ? 416 : 206,
                               httpVersion: "HTTP/1.1", headerFields: headers)!
    }

    /// The bytes a `Range` header asks for in a file of `length`, empty when
    /// none of them exist. nil when it is not one range in bytes and is to be
    /// ignored. The same as `byte_range` in the Windows host's protocol.rs.
    private static func byteRange(_ header: String, length: Int) -> Range<Int>? {
        guard header.hasPrefix("bytes=") else { return nil }
        let ends = header.dropFirst("bytes=".count).split(separator: "-", maxSplits: 1, omittingEmptySubsequences: false)
        guard ends.count == 2 else { return nil }
        if ends[0].isEmpty {
            guard let count = Int(ends[1]), count >= 0 else { return nil }
            return max(0, length - count) ..< length
        }
        guard let start = Int(ends[0]), start >= 0 else { return nil }
        var end = length
        if !ends[1].isEmpty {
            guard let last = Int(ends[1]), last >= start else { return nil }
            end = last < length ? last + 1 : length
        }
        return min(start, end) ..< end
    }

    static func containedFileURL(_ rawPath: String, relativeTo base: URL) -> URL? {
        LocalFileContainment.containedFileURL(rawPath, relativeTo: base)
    }

    /// Serves the file's data, reusing the cache while the modification date
    /// matches. The cache is bounded by total bytes with LRU eviction.
    private func load(fileURL: URL, base: URL, range: String?) throws -> Payload {
        // Size and date of a symlink are its own, not the target's. A new URL each
        // time, because a URL keeps the resource values it has read.
        let target = URL(fileURLWithPath: fileURL.resolvingSymlinksInPath().path)
        let key = target.path
        let modified = try? target.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate
        // The containment check ran on the unresolved path, so re-validate the
        // symlink-resolved path right before the cache or the file is read: a
        // link swapped in meanwhile must not serve a file from outside the base.
        let resolved = fileURL.resolvingSymlinksInPath()
        guard LocalFileContainment.contains(resolved, in: base),
              Self.mimeType(for: resolved.pathExtension) != nil
        else {
            throw URLError(.noPermissionsToReadFile)
        }

        func slice(_ data: Data) -> Payload {
            guard let range, let part = Self.byteRange(range, length: data.count) else {
                return Payload(data: data, total: data.count, part: nil)
            }
            return Payload(data: data.subdata(in: part), total: data.count, part: part)
        }

        cacheLock.lock()
        if let entry = cache[key], entry.modified == modified {
            if let index = cacheOrder.firstIndex(of: key) {
                cacheOrder.remove(at: index)
                cacheOrder.append(key)
            }
            let data = entry.data
            cacheLock.unlock()
            return slice(data)
        }
        cacheLock.unlock()

        let attrs = try? FileManager.default.attributesOfItem(atPath: target.path)
        let size = attrs?[.size] as? Int
        if let size, size > Self.maxServedFileSize {
            throw SchemeError.fileTooLarge
        }
        let file = URL(fileURLWithPath: resolved.path)
        // A file too large to cache would be read whole again for every part.
        if let range, let size, size > Self.maxCachedFileSize,
           let part = Self.byteRange(range, length: size) {
            let handle = try FileHandle(forReadingFrom: file)
            defer { try? handle.close() }
            try handle.seek(toOffset: UInt64(part.lowerBound))
            let data = try part.isEmpty ? Data() : handle.read(upToCount: part.count) ?? Data()
            // Shorter if the file shrank meanwhile.
            return Payload(data: data, total: size, part: part.lowerBound ..< part.lowerBound + data.count)
        }
        return slice(store(data: try readData(file), key: key, modified: modified))
    }

    /// Inserts a freshly read payload into the cache under the mtime sampled
    /// before the read: a change made while reading then mismatches and is read
    /// again, where a later sample would pin the stale bytes.
    private func store(data: Data, key: String, modified: Date?) -> Data {
        cacheLock.lock()
        defer { cacheLock.unlock() }
        guard data.count <= Self.maxCachedFileSize else { return data }
        // Replace an existing entry first, or its bytes are counted twice and
        // its LRU position is lost.
        removeFromCache(key: key)
        while cacheBytes + data.count > Self.maxCacheBytes, !cacheOrder.isEmpty {
            removeFromCache(key: cacheOrder.removeFirst())
        }
        cache[key] = CachedResource(data: data, modified: modified)
        cacheOrder.append(key)
        cacheBytes += data.count
        return data
    }

    /// The images and media a document may embed; nil for any other file,
    /// which is never served. The list of `media_mime` in the Windows host
    /// (windows/src-tauri/src/protocol.rs), plus the formats WebKit and
    /// AVFoundation on macOS show and WebView2 does not.
    static func mimeType(for ext: String) -> String? {
        switch ext.lowercased() {
        case "heic": "image/heic"
        case "heif": "image/heif"
        case "tif", "tiff": "image/tiff"
        case "jxl": "image/jxl"
        // A figure exported from LaTeX or matplotlib, drawn by an <img>
        case "pdf": "application/pdf"
        case "aif", "aiff": "audio/aiff"
        case "caf": "audio/x-caf"
        case "3gp": "video/3gpp"
        case "png": "image/png"
        case "apng": "image/apng"
        // Edge and Chrome on Windows often save a JPEG as .jfif.
        case "jpg", "jpeg", "jfif", "pjpeg", "pjp": "image/jpeg"
        case "gif": "image/gif"
        case "svg": "image/svg+xml"
        case "webp": "image/webp"
        case "avif": "image/avif"
        case "bmp": "image/bmp"
        case "ico": "image/x-icon"
        case "mp4", "m4v": "video/mp4"
        case "webm": "video/webm"
        case "mov": "video/quicktime"
        case "mkv": "video/x-matroska"
        case "ogv": "video/ogg"
        case "mp3": "audio/mpeg"
        case "m4a", "m4b": "audio/mp4"
        case "ogg", "oga", "opus": "audio/ogg"
        case "wav": "audio/wav"
        case "flac": "audio/flac"
        case "aac": "audio/aac"
        case "mka": "audio/x-matroska"
        default: nil
        }
    }
}
