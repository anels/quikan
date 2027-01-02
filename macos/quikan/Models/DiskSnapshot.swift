import Darwin
import Foundation

/// The open document's file as it was last read or written. A save compares it
/// with the disk, so an external change is never overwritten unasked. With
/// auto-reload off it stays old even when the file changed elsewhere.
struct DiskSnapshot {
    /// The only file a save may write to: the one that was read. If the link
    /// the user opened points elsewhere by then, the save is refused. nil for
    /// a document without a file.
    var target: URL?
    /// The bytes a save expects on disk. nil when it expects no file: a new
    /// document, or a deletion the user chose to keep their edits over.
    var data: Data?
    /// What the editor's text does not carry.
    var format = DiskFormat()

    /// The cap of MAX_DOCUMENT_BYTES in the Windows host's document.rs.
    static let maxBytes = 64_000_000

    static func resolvedTarget(for url: URL) -> URL {
        let parent = url.deletingLastPathComponent().resolvingSymlinksInPath()
        return parent.appendingPathComponent(url.lastPathComponent).resolvingSymlinksInPath()
    }

    /// An absent destination is different from one whose current bytes cannot be read.
    static func comparisonBytes(_ target: URL) throws -> Data? {
        let file: FileHandle
        do {
            file = try FileHandle(forReadingFrom: target)
        } catch let error as NSError where error.domain == NSCocoaErrorDomain
            && [CocoaError.fileNoSuchFile.rawValue, CocoaError.fileReadNoSuchFile.rawValue].contains(error.code) {
            // Refuse a dangling link rather than treating it as a new filename.
            if (try? FileManager.default.destinationOfSymbolicLink(atPath: target.path)) != nil { throw error }
            return nil
        }
        defer { try? file.close() }
        return try readBytes(file, cap: 128_000_000)
    }

    static func readBytes(_ file: FileHandle, cap: Int) throws -> Data {
        var info = stat()
        if fstat(file.fileDescriptor, &info) == 0, info.st_size > cap {
            throw DocumentTooLargeError()
        }
        var bytes = Data()
        while let chunk = try file.read(upToCount: min(1_048_576, cap + 1 - bytes.count)), !chunk.isEmpty {
            bytes.append(chunk)
            guard bytes.count <= cap else { throw DocumentTooLargeError() }
        }
        return bytes
    }

    /// Coordinate access to the name that survives an atomic replacement.
    static func coordinateReplacement(_ target: URL, write: (URL) throws -> Void) throws {
        let keys: Set<URLResourceKey> = [.volumeIsLocalKey, .linkCountKey]
        let info = try target.resourceValues(forKeys: keys)
        guard info.volumeIsLocal == true, info.linkCount == 1 else { throw SaveCoordinationError() }
        let coordinator = NSFileCoordinator()
        var failure: NSError?
        var result: Result<Void, Error>?
        coordinator.coordinate(writingItemAt: target, options: .forReplacing, error: &failure) { url in
            result = Result { try write(url) }
        }
        if let failure { throw failure }
        guard let result else { throw SaveCoordinationError() }
        try result.get()
    }

    /// Prepare the content first and claim the new name without replacing a file.
    static func writeNew(_ data: Data, to target: URL) throws {
        let staging = target.deletingLastPathComponent().appendingPathComponent(".quikan-" + UUID().uuidString)
        // First, because a write that fails on a full volume leaves a part.
        defer { try? FileManager.default.removeItem(at: staging) }
        try data.write(to: staging, options: .withoutOverwriting)
        guard renamex_np(staging.path, target.path, UInt32(RENAME_EXCL)) != 0 else { return }
        guard errno == ENOTSUP else { throw newNameError() }
        // A full volume may not have room for both.
        try? FileManager.default.removeItem(at: staging)
        try createNew(data, at: target)
    }

    /// For volumes without an exclusive rename, such as ExFAT and FAT.
    private static func createNew(_ data: Data, at target: URL) throws {
        let descriptor = open(target.path, O_WRONLY | O_CREAT | O_EXCL, 0o666)
        guard descriptor >= 0 else { throw newNameError() }
        let file = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
        do {
            try file.write(contentsOf: data)
        } catch {
            // Only the partial file made here: another program may have put its own in place.
            var (made, present) = (stat(), stat())
            if fstat(descriptor, &made) == 0, lstat(target.path, &present) == 0,
               made.st_dev == present.st_dev, made.st_ino == present.st_ino {
                unlink(target.path)
            }
            throw error
        }
        try file.close()
    }

    private static func newNameError() -> Error {
        errno == EEXIST ? SaveVersionChanged() : POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
    }

    /// Reads a file and its text, without the byte order mark.
    static func read(_ target: URL) throws -> (DiskSnapshot, String) {
        let file = try FileHandle(forReadingFrom: target)
        defer { try? file.close() }
        let data = try readBytes(file, cap: maxBytes)
        guard let contents = editableText(from: data) else {
            throw CocoaError(.fileReadInapplicableStringEncoding, userInfo: [NSFilePathErrorKey: target.path])
        }
        return (DiskSnapshot(target: target, data: data, format: DiskFormat(data: data, contents: contents)), contents)
    }

    static func editableText(from data: Data) -> String? {
        let body = data.starts(with: DiskFormat.bom) ? data.dropFirst(DiskFormat.bom.count) : data
        let contents = String(decoding: body, as: UTF8.self)
        // Keep a leading U+FEFF after the file's BOM and reject invalid bytes.
        return body.elementsEqual(contents.utf8) ? contents : nil
    }
}

struct SaveVersionChanged: Error {}

struct SaveCoordinationError: LocalizedError {
    var errorDescription: String? { NSLocalizedString("cannot_coordinate", comment: "") }
}

struct DocumentTooLargeError: LocalizedError {
    var errorDescription: String? { NSLocalizedString("error_file_too_large", comment: "") }
}

/// The byte order mark and the line endings a file arrived with. Both survive a save.
struct DiskFormat {
    private var hasBOM = false
    private var isCRLF = false

    init() {}

    fileprivate static let bom = Data([0xEF, 0xBB, 0xBF])

    init(data: Data, contents: String) {
        hasBOM = data.starts(with: Self.bom)
        // Only a purely CRLF file: a mixed one keeps every ending as it stands.
        var previous: Unicode.Scalar = " "
        var found = false
        for scalar in contents.unicodeScalars {
            if previous == "\r" && scalar != "\n" { return }
            if scalar == "\n" {
                guard previous == "\r" else { return }
                found = true
            }
            previous = scalar
        }
        isCRLF = found && previous != "\r"
    }

    /// The editor's text as it is written to the file.
    func apply(to text: String) -> String {
        var result = text
        if isCRLF {
            result = result
                .replacingOccurrences(of: "\r\n", with: "\n", options: .literal)
                .replacingOccurrences(of: "\n", with: "\r\n", options: .literal)
        }
        return hasBOM ? "\u{FEFF}" + result : result
    }
}
