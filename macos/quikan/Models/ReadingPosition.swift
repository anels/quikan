import CryptoKit
import Foundation

/// Only store coordinates. Renderer cache keys can contain entire paragraphs.
struct ReadingPosition: Equatable {
    struct Anchor: Equatable {
        let at: Int
        let nth: Int
        let ratio: Double
        /// The page's digest of the block, which finds it again after the text changed.
        let signature: String?

        var payload: [String: Any] {
            var fields: [String: Any] = ["at": at, "nth": nth, "ratio": ratio]
            fields["signature"] = signature
            return fields
        }
    }

    /// The form of `digest` in quikan-text.js. Anything else could be the block's text.
    private static func signature(_ value: Any?) -> String? {
        guard let value = value as? String,
              value.range(of: #"\A[0-9a-z]{1,7}\.[0-9a-z]{1,7}\.[0-9]{1,10}\z"#, options: .regularExpression) != nil
        else { return nil }
        return value
    }

    static func revision(of text: String, bracketDelimiters: Bool = false) -> Data {
        // Bracket math can collapse several Markdown blocks into one.
        var input = Data(text.utf8)
        input.append(bracketDelimiters ? 1 : 0)
        return Data(SHA256.hash(data: input))
    }

    let anchors: [Anchor]
    let ratio: Double

    init?(_ body: Any) {
        guard let fields = body as? [String: Any],
              let ratio = fields["ratio"] as? Double, ratio.isFinite,
              let anchors = fields["anchors"] as? [Any], anchors.count <= 3 else { return nil }
        self.ratio = min(1, max(0, ratio))
        self.anchors = anchors.compactMap { value in
            guard let anchor = value as? [String: Any],
                  let at = anchor["at"] as? Int, at >= 0,
                  let nth = anchor["nth"] as? Int, nth >= 0,
                  let offset = anchor["ratio"] as? Double, (0...1).contains(offset) else { return nil }
            return Anchor(at: at, nth: nth, ratio: offset, signature: Self.signature(anchor["signature"]))
        }
    }

    var payload: [String: Any] { ["anchors": anchors.map(\.payload), "ratio": ratio] }
}

/// Read the shared history at each update so other windows' saves survive.
/// Capped like the Windows reader.
@MainActor
final class ReadingHistory {
    private static let key = "readingPositions"
    static let rememberKey = "rememberReadingPosition"

    private static func enabled(in settings: UserDefaults) -> Bool {
        settings.object(forKey: rememberKey) == nil || settings.bool(forKey: rememberKey)
    }

    static func clear(in settings: UserDefaults) {
        settings.removeObject(forKey: key)
        cancelPendingSaves(in: settings)
    }

    static func cancelPendingSaves(in settings: UserDefaults) {
        NotificationCenter.default.post(name: .readingSavesCancelled, object: settings)
    }

    private let settings: UserDefaults
    private(set) var documentURL: URL?
    private var path: String? { documentURL?.standardizedFileURL.path }
    private var pendingOpen = true
    private var fragmentRevision: Data?
    /// The heading a link led to is for the opening, not for a page loaded again.
    private var isReload = false
    /// After Save As the place saved for the path was in the file this one replaced.
    private var isPlaceOfReplacedFile = false

    init(settings: UserDefaults) {
        self.settings = settings
    }

    static func moveSavedPosition(from source: URL, to destination: URL, settings: UserDefaults) {
        let old = source.standardizedFileURL.path
        let new = destination.standardizedFileURL.path
        guard enabled(in: settings), old != new, var entries = settings.array(forKey: key) as? [[String: Any]],
              let position = entries.first(where: { $0["path"] as? String == old }) else { return }
        entries.removeAll { $0["path"] as? String == old || $0["path"] as? String == new }
        var moved = position
        moved["path"] = new
        entries.insert(moved, at: 0)
        settings.set(entries, forKey: key)
    }

    func setDocument(_ url: URL?) {
        // A history is for one document: another one in the window gets its own
        // (RenderViewModel.startDocument). Starting untitled or changing
        // its path (Save As, Move, Rename) must never restore the destination.
        if url == nil || (documentURL != nil && documentURL != url) {
            pendingOpen = false
        }
        let previous = path
        documentURL = url
        if let previous, previous != path { isPlaceOfReplacedFile = true }
    }

    /// A page loaded again starts at its top, which must not replace the saved place.
    func pageReloaded() {
        guard !pendingOpen, documentURL != nil, !isPlaceOfReplacedFile else { return }
        pendingOpen = true
        isReload = true
        fragmentRevision = nil
    }

    func cancelPendingRestore() {
        pendingOpen = false
    }

    func cancelSavedRestore() {
        if let documentURL, isReload || (documentURL.fragment ?? "").isEmpty {
            cancelPendingRestore()
        }
    }

    func parserChanged(text: String, bracketDelimiters: Bool) {
        guard pendingOpen else { return }
        // Discard old coordinates, but honor a link once the new layout is ready.
        guard !isReload, let fragment = documentURL?.fragment, !fragment.isEmpty else {
            cancelPendingRestore()
            return
        }
        fragmentRevision = ReadingPosition.revision(of: text, bracketDelimiters: bracketDelimiters)
    }

    func textChanged(_ text: String, replacing previous: String?) {
        // An edit can replace the opening revision before WebKit finishes loading.
        if pendingOpen, let previous, previous != text { pendingOpen = false }
    }

    private var entries: [[String: Any]] {
        settings.array(forKey: Self.key) as? [[String: Any]] ?? []
    }

    func save(_ position: ReadingPosition, revision: Data) {
        guard Self.enabled(in: settings), !pendingOpen, let path else { return }
        isPlaceOfReplacedFile = false
        var recent = entries.filter { $0["path"] as? String != path }
        // The top is the default: nothing to remember, and an older place goes.
        if !position.anchors.isEmpty || position.ratio > 0 {
            recent.insert(["path": path, "digest": revision, "position": position.payload], at: 0)
        } else if recent.count == entries.count {
            return
        }
        settings.set(Array(recent.prefix(200)), forKey: Self.key)
    }

    func didRender(revision: Data) -> RendererCommand? {
        guard pendingOpen, fragmentRevision == nil || fragmentRevision == revision else { return nil }
        pendingOpen = false
        if !isReload, let fragment = documentURL?.fragment(percentEncoded: false), !fragment.isEmpty {
            return .scrollToAnchor(fragment)
        }
        guard Self.enabled(in: settings), let path, let saved = entries.first(where: { $0["path"] as? String == path }),
              let payload = saved["position"], let position = ReadingPosition(payload) else { return nil }
        return .restoreReadingPosition(position, trusted: saved["digest"] as? Data == revision)
    }
}
