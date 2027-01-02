import AppKit

enum SearchTarget {
    case editor
    case preview
}

/// Match rules mirror the preview's search (findMatches in quikan-search.js).
@MainActor
final class EditorSearchController: ObservableObject {
    /// The passive pane reports its total without moving the selection.
    @Published private(set) var status: SearchStatus?

    weak var textView: NSTextView? {
        didSet {
            guard textView !== oldValue else { return }
            refresh()
        }
    }

    private var query = ""
    private var selects = false
    private(set) var matches: [NSRange] = []
    private var currentIndex = -1

    /// The same color as the preview's highlight (mark.quikan-search-hit in quikan-base.css)
    private static let hitColor = NSColor(srgbRed: 1, green: 213 / 255, blue: 0, alpha: 0.45)
    private static let currentColor = NSColor(srgbRed: 1, green: 150 / 255, blue: 50 / 255, alpha: 1)

    var isTextViewFirstResponder: Bool {
        guard let textView, let window = textView.window else { return false }
        return window.firstResponder === textView
    }


    /// Case-insensitive. Runs of whitespace in the query match runs of
    /// whitespace in the text, but not a blank line (matching the preview,
    /// which never spans paragraphs).
    nonisolated static func ranges(of query: String, in text: String) -> [NSRange] {
        guard let regex = expression(for: query) else { return [] }
        let whole = NSRange(text.startIndex..., in: text)
        return regex.matches(in: text, range: whole).map(\.range).filter { $0.length > 0 }
    }

    /// What `ranges` looks for, nil for an empty query. Find in Folder uses it
    /// too, so that it finds what the search in the document finds.
    nonisolated static func expression(for query: String) -> NSRegularExpression? {
        // Each letter is a set, because outside a set "ss" also matches ß and "fi" its
        // ligature, which the preview does not. A set of one letter loses that again, so
        // a lone surrogate, which no text has, makes it two.
        let words = query.unicodeScalars.split { $0.properties.isWhitespace }
            .map { $0.map { "[\\x{\(String($0.value, radix: 16))}\\x{d800}]" }.joined() }
        guard !words.isEmpty else { return nil }
        // Whitespace containing exactly one newline, or a run of whitespace with none
        let space = #"(?:[^\S\r\n]*(?:\r\n|\r|\n)[^\S\r\n]*|[^\S\r\n]+)"#
        let pattern = words.joined(separator: space)
        return try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive])
    }

    /// The first match at or after location; wraps to the top when none follows.
    nonisolated static func index(atOrAfter location: Int, in matches: [NSRange]) -> Int {
        matches.firstIndex { $0.location >= location } ?? 0
    }


    /// - Parameter selecting: true when this side owns the count and navigation. Selects the match after the cursor and scrolls it into view.
    func search(_ query: String, selecting: Bool) {
        typing.cancel()
        self.query = query
        selects = selecting
        let location = textView?.selectedRange().location ?? 0
        update(selectingFrom: selecting ? location : nil)
    }

    private let typing = Debounce()

    /// `search` once typing pauses.
    func searchAsTyped(_ query: String, selecting: Bool) {
        guard !query.isEmpty else { return search(query, selecting: selecting) }
        typing.schedule { [weak self] in self?.search(query, selecting: selecting) }
    }

    func findNext() {
        move(by: 1)
    }

    func findPrevious() {
        move(by: -1)
    }

    func clear() {
        typing.cancel()
        query = ""
        selects = false
        edits.cancel()
        lastRecountQuery = nil
        lastRecountText = nil
        matches = []
        currentIndex = -1
        status = nil
        removeHighlights()
    }

    /// Re-counts when the editor's text changes, keeping the selected match number and without scrolling.
    func refresh() { refresh(ifChanged: false) }

    private func refresh(ifChanged: Bool) {
        guard !query.isEmpty else { return }
        let keep = currentIndex
        let changed = recount()
        if ifChanged && !changed { return }
        if selects, !matches.isEmpty {
            currentIndex = min(max(keep, 0), matches.count - 1)
        } else {
            currentIndex = -1
        }
        applyHighlights()
        publishStatus()
    }

    private let edits = Debounce()

    /// `refresh()` once the edits pause. Every keystroke changes the text, and a
    /// full recount plus one highlight call per match on each of them is
    /// seconds of work on a long document with many matches; a burst of typing
    /// needs one pass, on the final text.
    func refreshSoon() {
        guard !query.isEmpty else { return }
        edits.schedule { [weak self] in self?.refresh() }
    }

    /// Runs whatever still waits for a pause, so Return and Replace act on what
    /// the field shows. Anything that acts on `matches` must call this first:
    /// after an edit they are ranges from the text before it, so a selection
    /// would land on the wrong match and a replace could write at an offset
    /// that no longer exists.
    /// - Returns: Whether a search ran
    @discardableResult
    private func flush() -> Bool {
        let searched = typing.flush()
        let refreshed = edits.flush()
        // NSTextStorage may have changed before the editor delivers its notification.
        if !searched && !refreshed { refresh(ifChanged: true) }
        return searched
    }

    /// Replaces the selected match and selects the next one.
    func replaceCurrent(with replacement: String) {
        flush()
        guard let textView, matches.indices.contains(currentIndex) else { return }
        let range = matches[currentIndex]
        guard textView.shouldChangeText(in: range, replacementString: replacement) else { return }
        textView.textStorage?.replaceCharacters(in: range, with: textView.inEditorFont(replacement))
        textView.didChangeText()
        update(selectingFrom: range.location + (replacement as NSString).length)
    }

    /// One undo step restores the original text.
    @discardableResult
    func replaceAll(with replacement: String) -> Int {
        flush()
        guard selects, let textView, let storage = textView.textStorage, !matches.isEmpty else { return 0 }
        let ranges = matches
        let replacements = Array(repeating: replacement, count: ranges.count)
        guard textView.shouldChangeText(inRanges: ranges.map { NSValue(range: $0) }, replacementStrings: replacements)
        else { return 0 }
        let text = textView.inEditorFont(replacement)
        storage.beginEditing()
        for range in ranges.reversed() {
            storage.replaceCharacters(in: range, with: text)
        }
        storage.endEditing()
        textView.didChangeText()
        update(selectingFrom: nil)
        return ranges.count
    }


    private func move(by step: Int) {
        // A search that only now runs has already selected its first match.
        if flush() { return }
        guard selects, !matches.isEmpty else { return }
        let count = matches.count
        currentIndex = currentIndex < 0 ? 0 : ((currentIndex + step) % count + count) % count
        applyHighlights()
        reveal()
        publishStatus()
    }

    private func update(selectingFrom location: Int?) {
        recount()
        if selects, let location, !matches.isEmpty {
            currentIndex = Self.index(atOrAfter: location, in: matches)
        } else {
            currentIndex = selects && !matches.isEmpty ? 0 : -1
        }
        applyHighlights()
        if location != nil { reveal() }
        publishStatus()
    }

    // Search ranges belong to exact UTF-16 code units. Swift String equality
    // considers composed and decomposed text equal even when the ranges move.
    private var lastRecountQuery: String?
    private var lastRecountText: String?

    @discardableResult
    private func recount() -> Bool {
        guard let textView, !query.isEmpty else {
            matches = []
            lastRecountQuery = nil
            lastRecountText = nil
            return true
        }
        let text = textView.string
        if let lastRecountQuery, let lastRecountText,
           query.utf16.elementsEqual(lastRecountQuery.utf16),
           text.utf16.elementsEqual(lastRecountText.utf16) { return false }
        lastRecountQuery = query
        lastRecountText = text
        matches = Self.ranges(of: query, in: text)
        return true
    }

    private func publishStatus() {
        let newStatus = !query.isEmpty
            ? SearchStatus(current: currentIndex + 1, total: matches.count)
            : nil
        if status != newStatus { status = newStatus }
    }

    private func reveal() {
        guard let textView, matches.indices.contains(currentIndex) else { return }
        let range = matches[currentIndex]
        textView.setSelectedRange(range)
        textView.scrollRangeToVisible(range)
        if textView.window != nil {
            textView.showFindIndicator(for: range)
        }
    }

    private func applyHighlights() {
        removeHighlights()
        guard let layoutManager = textView?.layoutManager else { return }
        for (i, range) in matches.enumerated() {
            let color = i == currentIndex ? Self.currentColor : Self.hitColor
            layoutManager.addTemporaryAttribute(.backgroundColor, value: color, forCharacterRange: range)
        }
    }

    private func removeHighlights() {
        guard let textView, let layoutManager = textView.layoutManager else { return }
        let whole = NSRange(location: 0, length: (textView.string as NSString).length)
        layoutManager.removeTemporaryAttribute(.backgroundColor, forCharacterRange: whole)
    }
}
