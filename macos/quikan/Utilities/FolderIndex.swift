import Foundation

/// The Markdown files of one folder: a level of the tree, the whole list, that
/// list ranked for a query, and a search through the text. It reads the disk on every call and keeps
/// nothing, so it can run on any thread.
///
/// The two apps list the same files in the same order: the rules are those of
/// windows/src-tauri/src/workspace.rs, and `ranked` is `filterFiles` in
/// windows/src/workspace.ts.
struct FolderIndex: Equatable, Sendable {
    struct Entry: Hashable, Identifiable, Sendable {
        /// Below the root, with "/" between the parts.
        let path: String
        var isFolder = false

        var id: String { path }
        var name: String { path.split(separator: "/").last.map(String.init) ?? path }
        /// The folder the entry is in, "" for the root.
        var folder: String { path.contains("/") ? String(path.dropLast(name.count + 1)) : "" }
    }

    static let extensions: Set<String> = ["md", "markdown", "txt"]

    let root: URL

    /// One level of the tree. `folder` is a path below the root, "" for the root
    /// itself. The entries are named below `folder` even where a link leads
    /// elsewhere, so each row of the tree has a path of its own.
    func children(of folder: String) throws -> [Entry] {
        let directory = root.appendingPathComponent(folder, isDirectory: true)
        guard LocalFileContainment.contains(directory, in: root) else { throw CocoaError(.fileReadNoPermission) }
        guard (try directory.resolvingSymlinksInPath().resourceValues(forKeys: [.isDirectoryKey])).isDirectory == true
        else { throw CocoaError(.fileReadUnknown) }
        return try entries(in: directory, named: folder).map(\.entry).sorted {
            if $0.isFolder != $1.isFolder { return $0.isFolder }
            return $0.name.lowercased() < $1.name.lowercased()
        }
    }

    /// Every file below the root, by path. Real folders are read before linked
    /// ones, so a folder reached both ways is listed under its own name.
    func files(isCancelled: () -> Bool = { false }) -> [Entry] {
        var found: [(key: String, entry: Entry)] = []
        var seen: Set<FileID> = []
        var links = [(url: root, path: "")]

        func walk(_ directory: URL, _ path: String) {
            guard !isCancelled(), let id = FileID(of: directory), seen.insert(id).inserted,
                  let entries = try? entries(in: directory, named: path) else { return }
            for (entry, url, isLink) in entries {
                if !entry.isFolder {
                    found.append((entry.path.lowercased(), entry))
                } else if isLink {
                    links.append((url, entry.path))
                } else {
                    walk(url, entry.path)
                }
            }
        }
        var next = 0
        while next < links.count {
            walk(links[next].url, links[next].path)
            next += 1
        }
        return found.sorted { $0.key < $1.key }.map(\.entry)
    }

    /// The file of an entry, or nil when it is gone, is not a file the app
    /// shows, or leads out of the folder by now.
    func url(for path: String) -> URL? {
        let url = root.appendingPathComponent(path)
        let target = url.standardized.resolvingSymlinksInPath()
        guard Self.isReadable(url), Self.isReadable(target), LocalFileContainment.contains(url, in: root),
              (try? target.resourceValues(forKeys: [.isRegularFileKey]))?.isRegularFile == true
        else { return nil }
        return url
    }

    /// Where a file is below the root, nil for one outside it. A file opened
    /// through a linked folder is there, not where the link leads.
    func path(of file: URL) -> String? {
        func path(_ file: URL, below root: URL) -> String? {
            let (parts, above) = (file.pathComponents, root.pathComponents)
            guard parts.count > above.count, parts.starts(with: above) else { return nil }
            return parts.dropFirst(above.count).joined(separator: "/")
        }
        let (file, root) = (file.standardized, root.standardized)
        return path(file, below: root)
            ?? path(file.resolvingSymlinksInPath(), below: root.resolvingSymlinksInPath())
    }

    // MARK: - Reading a folder

    private static let keys: Set<URLResourceKey> = [
        .isDirectoryKey, .isRegularFileKey, .isSymbolicLinkKey, .isHiddenKey,
    ]

    private static func isReadable(_ url: URL) -> Bool {
        extensions.contains(url.pathExtension.lowercased())
    }

    private func entries(in directory: URL, named folder: String) throws -> [(entry: Entry, url: URL, isLink: Bool)] {
        // The listing does not follow a link itself.
        let directory = directory.standardized.resolvingSymlinksInPath()
        let items = try FileManager.default.contentsOfDirectory(
            at: directory, includingPropertiesForKeys: Array(Self.keys)
        )
        return items.compactMap { item in
            let name = item.lastPathComponent
            guard !name.hasPrefix("."), var values = try? item.resourceValues(forKeys: Self.keys),
                  values.isHidden != true else { return nil }
            let isLink = values.isSymbolicLink == true
            var isReadable = Self.isReadable(item)
            if isLink {
                let target = item.resolvingSymlinksInPath()
                guard LocalFileContainment.contains(target, in: root),
                      let found = try? target.resourceValues(forKeys: Self.keys) else { return nil }
                values = found
                isReadable = isReadable && Self.isReadable(target)
            }
            let isFolder = values.isDirectory == true
            guard isFolder || (isReadable && values.isRegularFile == true) else { return nil }
            return (Entry(path: folder.isEmpty ? name : "\(folder)/\(name)", isFolder: isFolder), item, isLink)
        }
    }

    /// What tells two folders apart whatever they are called: a link can write a
    /// name in another case than the folder it leads to.
    private struct FileID: Hashable {
        let volume: Int
        let file: Int

        init?(of url: URL) {
            let path = url.standardized.resolvingSymlinksInPath().path
            guard let found = try? FileManager.default.attributesOfItem(atPath: path),
                  let volume = found[.systemNumber] as? Int,
                  let file = found[.systemFileNumber] as? Int else { return nil }
            self.volume = volume
            self.file = file
        }
    }
}

/// The files of a folder, ready to be ranked. In a large folder folding and
/// sorting the names takes too long to do again for each key typed, so it is
/// done once, when the list is made.
struct FileList: Equatable, Sendable {
    let files: [FolderIndex.Entry]
    /// By path, the order of files that rank the same.
    private let candidates: [Candidate]

    private struct Candidate: Sendable {
        let entry: FolderIndex.Entry
        let path: String
        let name: String
    }

    init(_ files: [FolderIndex.Entry]) {
        self.files = files
        candidates = files
            .sorted { $0.path.localizedCompare($1.path) == .orderedAscending }
            .map { Candidate(entry: $0, path: Self.folded($0.path), name: Self.folded($0.name)) }
    }

    static func == (one: FileList, other: FileList) -> Bool { one.files == other.files }

    /// The files whose path holds the letters of the query in order: names that
    /// start with it first, then names that contain it, then the rest. No query
    /// keeps the order of the list.
    func ranked(for query: String) -> [FolderIndex.Entry] {
        let query = Self.folded(query.trimmingCharacters(in: .whitespacesAndNewlines))
        guard !query.isEmpty else { return files }
        var (starting, containing, rest): ([FolderIndex.Entry], [FolderIndex.Entry], [FolderIndex.Entry]) = ([], [], [])
        for file in candidates where Self.holds(file.path, lettersOf: query) {
            if file.name.utf8.starts(with: query.utf8) {
                starting.append(file.entry)
            } else if file.name.range(of: query, options: .literal) != nil {
                containing.append(file.entry)
            } else {
                rest.append(file.entry)
            }
        }
        return starting + containing + rest
    }

    /// Finder can store an accent apart from its letter, and the small sigma at
    /// the end of a word has a form of its own.
    private static func folded(_ text: String) -> String {
        var folded = text.precomposedStringWithCanonicalMapping.lowercased().replacingOccurrences(of: "ς", with: "σ")
        folded.makeContiguousUTF8()
        return folded
    }

    private static func holds(_ text: String, lettersOf query: String) -> Bool {
        var rest = text.unicodeScalars[...]
        for letter in query.unicodeScalars {
            guard let found = rest.firstIndex(of: letter) else { return false }
            rest = rest[rest.index(after: found)...]
        }
        return true
    }
}

// MARK: - Find in Folder

extension FolderIndex {
    /// A line that holds a match, cut to the part around the first one.
    struct Hit: Identifiable, Equatable, Sendable {
        /// From 1.
        let line: Int
        let before: String
        let match: String
        let after: String
        var matchCount = 1
        /// UTF-16 ranges within the visible tail, not the whole (possibly huge) line.
        var additionalMatches: [NSRange] = []

        var id: Int { line }
    }

    struct FileHits: Identifiable, Equatable, Sendable {
        let path: String
        let hits: [Hit]

        var id: String { path }
        var name: String { Entry(path: path).name }
    }

    private static let maxFileSize = 2 * 1024 * 1024
    private static let maxHitsPerFile = 100
    private static let maxHits = 1000
    private static let maxExcerpt = 240
    private static let maxBefore = 20

    /// Calls `onHits` for each file with a match, in the order of the list.
    /// - Returns: whether there are more matches than were reported.
    func search(
        for expression: NSRegularExpression, isCancelled: () -> Bool = { false }, onHits: (FileHits) -> Void
    ) -> Bool {
        var room = Self.maxHits
        var isCut = false
        for file in files(isCancelled: isCancelled) {
            if isCancelled() { break }
            // One more than there is room for: only then is something left out.
            let found = autoreleasepool {
                url(for: file.path).flatMap(Self.searchableText).map {
                    Self.hits(of: expression, in: $0, limit: min(Self.maxHitsPerFile, room) + 1)
                }
            } ?? []
            let shown = found.prefix(min(Self.maxHitsPerFile, room))
            if shown.count < found.count { isCut = true }
            if !shown.isEmpty { onHits(FileHits(path: file.path, hits: Array(shown))) }
            room -= shown.count
            if room == 0, isCut { break }
        }
        return isCut
    }

    /// nil for a file that is too large or cannot be opened as text.
    private static func searchableText(of url: URL) -> String? {
        guard let file = try? FileHandle(forReadingFrom: url) else { return nil }
        defer { try? file.close() }
        guard let data = try? file.read(upToCount: maxFileSize + 1), data.count <= maxFileSize,
              !data.prefix(8192).contains(0) else { return nil }
        return DiskSnapshot.editableText(from: data)
    }

    /// One hit for each line a match starts on. LF, CRLF and a lone CR each end
    /// a line, as in the editor and the preview.
    private static func hits(of expression: NSRegularExpression, in text: String, limit: Int) -> [Hit] {
        var hits: [Hit] = []
        // Filled at the first match: most files have none.
        var units: [UInt16] = []
        var tailStart = 0
        var tailEnd = 0
        var (line, lineStart, next) = (1, 0, 0)
        func endsLine(_ index: Int) -> Bool {
            units[index] == 0x0A || (units[index] == 0x0D && !(index + 1 < units.count && units[index + 1] == 0x0A))
        }
        expression.enumerateMatches(in: text, range: NSRange(text.startIndex..., in: text)) { match, _, stop in
            guard let range = match?.range, range.length > 0 else { return }
            if units.isEmpty { units = Array(text.utf16) }
            while next < range.location {
                if endsLine(next) { (line, lineStart) = (line + 1, next + 1) }
                next += 1
            }
            if line == hits.last?.line {
                let index = hits.count - 1
                hits[index].matchCount += 1
                if range.location < tailEnd {
                    hits[index].additionalMatches.append(NSRange(
                        location: range.location - tailStart,
                        length: min(range.length, tailEnd - range.location)
                    ))
                }
                return
            }
            let lineEnd = units[next...].firstIndex { $0 == 0x0A || $0 == 0x0D } ?? units.count
            let matchEnd = min(range.location + range.length, lineEnd)
            let (hit, visibleTail) = excerpt(
                line: line,
                before: String(decoding: units[lineStart..<next], as: UTF16.self),
                match: String(decoding: units[next..<matchEnd], as: UTF16.self),
                after: String(decoding: units[matchEnd..<lineEnd], as: UTF16.self)
            )
            tailStart = matchEnd
            tailEnd = matchEnd + visibleTail
            hits.append(hit)
            if hits.count == limit { stop.pointee = true }
        }
        return hits
    }

    private static func excerpt(line: Int, before: String, match: String, after: String) -> (Hit, Int) {
        var before = String(before.drop(while: \.isWhitespace))
        var after = after
        while after.last?.isWhitespace == true { after.removeLast() }
        guard before.count + match.count + after.count > maxExcerpt else {
            return (Hit(line: line, before: before, match: match, after: after), after.utf16.count)
        }
        if before.count > maxBefore { before = "…" + before.suffix(maxBefore) }
        func cut(_ text: String, to room: Int) -> String {
            text.count <= room ? text : text.prefix(max(0, room - 1)) + "…"
        }
        let match = cut(match, to: maxExcerpt - before.count)
        let tail = cut(after, to: maxExcerpt - before.count - match.count)
        let visibleLength = tail.utf16.count - (tail == after ? 0 : 1)
        return (Hit(line: line, before: before, match: match, after: tail), visibleLength)
    }
}
