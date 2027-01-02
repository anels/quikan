import AppKit

/// Range-in, range-out so the formatting logic is unit-testable without a
/// text view.
enum MarkdownFormat {
    struct Edit {
        let text: String
        /// The span of the ORIGINAL text that was replaced.
        let replacedRange: NSRange
        /// What now sits at replacedRange (a slice of `text`).
        let replacement: String
        /// Selection in the NEW text.
        let selectedRange: NSRange
    }

    /// The heading level of a source line (1-6), or nil. A run of #'s opens a
    /// heading only when whitespace or the end of line follows, so "#tag" is
    /// not a heading.
    static func headingLevel(ofLine line: String) -> Int? {
        var count = 0
        // Scalars, not Characters: a combining mark after "# " would merge with the space.
        for ch in line.unicodeScalars {
            if ch == "#" {
                count += 1
                if count > 6 { return nil }
            } else {
                return (count > 0 && (ch == " " || ch == "\t")) ? count : nil
            }
        }
        return count > 0 ? count : nil
    }

    /// Toggles heading `level` across the lines the selection touches. Lines
    /// already at that level drop their marker; others are retargeted.
    static func toggleHeading(text: String, selectedRange: NSRange, level: Int) -> Edit? {
        let ns = text as NSString
        let ranges = lineRanges(in: ns)
        let location = min(max(0, selectedRange.location), ns.length)
        let selectionLength = min(max(0, selectedRange.length), ns.length - location)
        let startLine = lineIndex(at: location, in: ranges)
        // A selection that ends at the beginning of another line does not touch it.
        let endLine = lineIndex(at: location + max(0, selectionLength - 1), in: ranges)

        let affectedStart = ranges[startLine].location
        let affectedEnd = NSMaxRange(ranges[endLine])
        var joined = ""
        for i in startLine...endLine {
            let content = ns.substring(with: ranges[i])
            let existing = headingLevel(ofLine: content)
            var body = content
            // Only the one blank that adding a marker inserts: the others are the line's indentation.
            if let existing { body = String(content.unicodeScalars.dropFirst(existing + 1)) }
            if existing != level { joined += String(repeating: "#", count: level) + " " }
            joined += body
            if i < endLine {
                let separator = NSMaxRange(ranges[i])
                joined += ns.substring(with: NSRange(location: separator, length: ranges[i + 1].location - separator))
            }
        }

        let replacedRange = NSRange(location: affectedStart, length: affectedEnd - affectedStart)
        return Edit(
            text: ns.substring(to: affectedStart) + joined + ns.substring(from: affectedEnd),
            replacedRange: replacedRange,
            replacement: joined,
            // A selection stays selected; a bare caret stays put, or typing would replace the line.
            selectedRange: selectedRange.length > 0
                ? NSRange(location: affectedStart, length: (joined as NSString).length)
                : NSRange(location: max(affectedStart, location + (joined as NSString).length - replacedRange.length), length: 0)
        )
    }

    /// Wraps or unwraps `marker` around the selection. An empty selection
    /// removes the pair surrounding the caret (so pressing the shortcut twice
    /// undoes it); else it inserts a pair.
    static func toggleWrapper(_ marker: String, text: String, selectedRange: NSRange) -> Edit? {
        let ns = text as NSString
        let length = ns.length
        let loc = min(max(selectedRange.location, 0), length)
        let selLen = min(max(selectedRange.length, 0), length - loc)
        let m = (marker as NSString).length
        // Code units, not Characters: a marker followed by a combining mark is still a marker.
        let unit = (marker as NSString).character(at: 0)
        /// How many marker characters stand in a row from `index`, forwards or backwards.
        func run(_ index: Int, _ step: Int) -> Int {
            var count = 0
            var at = step > 0 ? index : index - 1
            while at >= 0, at < length, ns.character(at: at) == unit { count += 1; at += step }
            return count
        }
        /// A run of three is bold and italic; "**" is only bold, so it holds no "*".
        func holds(_ run: Int) -> Bool { run == m || run == 3 }
        func markerRuns(in range: NSRange) -> [Int] {
            ns.substring(with: range).utf16.split { $0 != unit }.map(\.count)
        }

        if selLen > 0 {
            let selected = NSRange(location: loc, length: selLen)
            let sel = ns.substring(with: selected)
            let inside = selLen >= 2 * m && holds(min(run(loc, 1), run(loc + selLen, -1)))
            let outside = holds(min(run(loc, -1), run(loc + selLen, 1)))
            let alternate = String(repeating: "_", count: m)
            let content = inside ? NSRange(location: loc + m, length: selLen - 2 * m) : selected
            // "**" at one end with another "**" inside is a bold span: no "*" of it is an outer one.
            let endsInBold = marker == "*" && inside && markerRuns(in: content).contains(2)
                && (run(loc, 1) == 2 || run(loc + selLen, -1) == 2)
            if endsInBold || markerRuns(in: selected).filter(holds).count >= 4, loc >= m, loc + selLen + m <= length,
               ns.substring(with: NSRange(location: loc - m, length: m)) == alternate,
               ns.substring(with: NSRange(location: loc + selLen, length: m)) == alternate {
                let outer = NSRange(location: loc - m, length: selLen + 2 * m)
                return Edit(text: ns.replacingCharacters(in: outer, with: sel), replacedRange: outer,
                            replacement: sel, selectedRange: NSRange(location: outer.location, length: selLen))
            }
            // Alternate delimiters preserve two existing spans instead of joining their markers.
            if marker == "*" || marker == "**",
               inside || outside,
               endsInBold
                || joinsTwoSpans(ns.substring(with: content), marker.unicodeScalars.first!, holds, markersAreSelected: inside) {
                let span = inside ? selected : NSRange(location: loc - m, length: selLen + 2 * m)
                let replacement = alternate + ns.substring(with: span) + alternate
                return Edit(text: ns.replacingCharacters(in: span, with: replacement), replacedRange: span,
                            replacement: replacement,
                            selectedRange: NSRange(location: span.location + m, length: span.length))
            }
            if inside {
                let inner = (sel as NSString).substring(with: NSRange(location: m, length: selLen - 2 * m))
                return Edit(
                    text: ns.replacingCharacters(in: selectedRange, with: inner),
                    replacedRange: selectedRange,
                    replacement: inner,
                    selectedRange: NSRange(location: loc, length: selLen - 2 * m)
                )
            }
            // The first press leaves the markers just outside the selection.
            if outside {
                let outer = NSRange(location: loc - m, length: selLen + 2 * m)
                return Edit(
                    text: ns.replacingCharacters(in: outer, with: sel),
                    replacedRange: outer,
                    replacement: sel,
                    selectedRange: NSRange(location: loc - m, length: selLen)
                )
            }
            let replacement = marker + sel + marker
            return Edit(
                text: ns.replacingCharacters(in: selectedRange, with: replacement),
                replacedRange: selectedRange,
                replacement: replacement,
                selectedRange: NSRange(location: loc + m, length: selLen)
            )
        }

        if holds(min(run(loc, -1), run(loc, 1))) {
            let pair = NSRange(location: loc - m, length: 2 * m)
            return Edit(
                text: ns.replacingCharacters(in: pair, with: ""),
                replacedRange: pair,
                replacement: "",
                selectedRange: NSRange(location: loc - m, length: 0)
            )
        }

        return Edit(
            text: ns.replacingCharacters(in: NSRange(location: loc, length: 0), with: marker + marker),
            replacedRange: NSRange(location: loc, length: 0),
            replacement: marker + marker,
            selectedRange: NSRange(location: loc + m, length: 0)
        )
    }

    /// Whether the markers at both ends of `content` belong to two spans, one
    /// that ends in it and one that begins in it.
    private static func joinsTwoSpans(
        _ content: String, _ mark: Unicode.Scalar, _ holds: (Int) -> Bool, markersAreSelected: Bool
    ) -> Bool {
        let scalars = Array(content.unicodeScalars)
        func isSpace(_ scalar: Unicode.Scalar?) -> Bool { scalar?.properties.isWhitespace ?? true }
        func isMark(_ scalar: Unicode.Scalar?) -> Bool {
            scalar.map { CharacterSet.punctuationCharacters.contains($0) || CharacterSet.symbols.contains($0) } ?? false
        }
        // CommonMark's flanking rule: which side of a run its text is on.
        func faces(_ near: Unicode.Scalar?, _ far: Unicode.Scalar?) -> Bool {
            !isSpace(near) && (!isMark(near) || isSpace(far) || isMark(far))
        }
        var runs: [(opens: Bool, closes: Bool)] = []
        var at = 0
        while let start = scalars[at...].firstIndex(of: mark) {
            at = scalars[start...].firstIndex { $0 != mark } ?? scalars.count
            guard holds(at - start) else { continue }
            let before = start > 0 ? scalars[start - 1] : nil
            let after = at < scalars.count ? scalars[at] : nil
            runs.append((faces(after, before), faces(before, after)))
        }
        guard runs.count >= 2, let first = runs.first, let last = runs.last, first.closes, last.opens else { return false }
        // Runs between letters can be either, so these two can be one span. Around a
        // selection the markers are then more likely those of the last press.
        return markersAreSelected || !first.opens || !last.closes
    }

    /// Wraps the selection in a link, or inserts an empty one. The caret (or
    /// URL slot) ends between the parentheses, ready for the URL.
    static func insertLink(text: String, selectedRange: NSRange) -> Edit? {
        let ns = text as NSString
        let length = ns.length
        let loc = min(max(selectedRange.location, 0), length)
        let selLen = min(max(selectedRange.length, 0), length - loc)

        if selLen > 0 {
            let sel = ns.substring(with: NSRange(location: loc, length: selLen))
            let replacement = "[" + sel + "]()"
            return Edit(
                text: ns.replacingCharacters(in: selectedRange, with: replacement),
                replacedRange: selectedRange,
                replacement: replacement,
                selectedRange: NSRange(location: loc + selLen + 3, length: 0)
            )
        }
        return Edit(
            text: ns.replacingCharacters(in: NSRange(location: loc, length: 0), with: "[]()"),
            replacedRange: NSRange(location: loc, length: 0),
            replacement: "[]()",
            selectedRange: NSRange(location: loc + 1, length: 0)
        )
    }

    /// Markdown line endings are CR, LF or CRLF. Count them in the same
    /// UTF-16 coordinates that NSTextView uses, including a trailing empty line.
    static func lineRanges(in text: NSString) -> [NSRange] {
        let separators = CharacterSet(charactersIn: "\r\n")
        var ranges: [NSRange] = []
        var start = 0
        while start < text.length {
            let search = NSRange(location: start, length: text.length - start)
            let end = text.rangeOfCharacter(from: separators, options: .literal, range: search).location
            guard end != NSNotFound else { break }
            ranges.append(NSRange(location: start, length: end - start))
            start = end + 1
            if text.character(at: end) == 13, start < text.length, text.character(at: start) == 10 { start += 1 }
        }
        ranges.append(NSRange(location: start, length: text.length - start))
        return ranges
    }

    static func lines(of text: String) -> [String] {
        let source = text as NSString
        return lineRanges(in: source).map { source.substring(with: $0) }
    }

    static func lineIndex(at location: Int, in text: NSString) -> Int {
        lineIndex(at: location, in: lineRanges(in: text))
    }

    static func lineIndex(at location: Int, in ranges: [NSRange]) -> Int {
        ranges.lastIndex { $0.location <= location } ?? 0
    }

}

enum EditorHeadingNavigation {
    static func targetLineIndex(in lines: [String], selectedLine: Int, direction: Int) -> Int? {
        guard direction != 0 else { return nil }
        let headings = headingLines(in: lines)
        return direction > 0
            ? headings.first { $0 > selectedLine }
            : headings.last { $0 < selectedLine }
    }

    /// The first line of each heading. "#" in a code fence or in the front
    /// matter is none; a paragraph underlined with "=" or "-" is one.
    private static func headingLines(in lines: [String]) -> [Int] {
        var found: [Int] = []
        var fence: (mark: Character, length: Int)?
        var paragraphStart: Int?
        // A line right under a list item, a quote and the like continues it.
        var isInBlock = false
        for index in frontMatterEnd(of: lines)..<lines.count {
            let line = lines[index]
            let text = line.trimmingCharacters(in: .whitespaces)
            // A fence can open on a list item's own line.
            let opening = text.replacingOccurrences(of: #"^(([-*+]|\d{1,9}[.)])\s+)+(?=```|~~~)"#, with: "", options: .regularExpression)
            let mark = opening.first
            let run = opening.prefix { $0 == mark }.count
            if let open = fence {
                if mark == open.mark, run >= open.length, run == text.count { fence = nil }
                continue
            }
            let indentation = line.prefix { $0 == " " || $0 == "\t" }
            if !text.isEmpty, indentation.count > 3 || indentation.contains("\t") {
                paragraphStart = nil
                isInBlock = true
                continue
            }
            if run >= 3, mark == "~" || (mark == "`" && !opening.dropFirst(run).contains("`")) {
                fence = (mark!, run)
                paragraphStart = nil
                isInBlock = false
            } else if MarkdownFormat.headingLevel(ofLine: String(line.dropFirst(indentation.count))) != nil {
                found.append(index)
                paragraphStart = nil
                isInBlock = false
            } else if let start = paragraphStart, mark == "=" || mark == "-", run == text.count {
                found.append(start)
                paragraphStart = nil
            } else if text.isEmpty || isBreak(text) {
                paragraphStart = nil
                isInBlock = false
            } else if startsAnotherBlock(text) {
                paragraphStart = nil
                isInBlock = true
            } else if paragraphStart == nil, !isInBlock {
                paragraphStart = index
            }
        }
        return found
    }

    /// A quote, a table row, HTML or a list item.
    private static func startsAnotherBlock(_ text: String) -> Bool {
        ">|<".contains(text.first!)
            || text.range(of: #"^([-*+]|\d{1,9}[.)])(\s|$)"#, options: .regularExpression) != nil
    }

    private static func isBreak(_ text: String) -> Bool {
        text.range(of: #"^([-*_])([ \t]*\1){2,}$"#, options: .regularExpression) != nil
    }

    /// The line after a closed "---" block at the very top that holds a "key:", or 0.
    /// As in the preview, a blank first line makes it a break instead.
    private static func frontMatterEnd(of lines: [String]) -> Int {
        let isRule = { (line: String) in line.trimmingCharacters(in: .whitespacesAndNewlines) == "---" && line.hasPrefix("---") }
        guard let first = lines.first, isRule(first), let end = lines.dropFirst().firstIndex(where: isRule),
              !lines[1].allSatisfy(\.isWhitespace),
              lines[1..<end].contains(where: { $0.range(of: #"^[^\s#-][^\n]*?:(\s|$)"#, options: .regularExpression) != nil })
        else { return 0 }
        return end + 1
    }

    @MainActor
    static func move(_ textView: NSTextView, direction: Int) {
        let ns = textView.string as NSString
        let ranges = MarkdownFormat.lineRanges(in: ns)
        let lines = ranges.map { ns.substring(with: $0) }
        let selected = MarkdownFormat.lineIndex(at: textView.selectedRange().location, in: ranges)
        guard let target = targetLineIndex(in: lines, selectedLine: selected, direction: direction) else { return }
        let offset = ranges[target].location
        let caret = NSRange(location: min(offset, ns.length), length: 0)
        textView.setSelectedRange(caret)
        textView.scrollRangeToVisible(caret)
    }
}

extension NSTextView {
    /// A plain string put into the storage takes on the font of the character it
    /// replaces, which can be a substitute (Chinese, emoji).
    func inEditorFont(_ text: String) -> NSAttributedString {
        NSAttributedString(string: text, attributes: typingAttributes)
    }
}

/// Goes through shouldChangeText/didChangeText so the edit is undoable.
@MainActor
enum EditorFormatting {
    static func apply(_ textView: NSTextView, _ edit: MarkdownFormat.Edit?) {
        guard let result = edit,
              textView.shouldChangeText(in: result.replacedRange, replacementString: result.replacement)
        else { return }
        textView.textStorage?.replaceCharacters(in: result.replacedRange, with: textView.inEditorFont(result.replacement))
        textView.didChangeText()
        textView.setSelectedRange(result.selectedRange)
    }
}

/// ⌘K is not handled here: the menu bar wins key equivalents, so it always
/// opens the command palette, where Insert Link lives.
final class MarkdownTextView: NSTextView {
    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        // A window offers the event to every view, also while another has the focus.
        guard window?.firstResponder === self, isEditable, !hasMarkedText(),
              event.modifierFlags.contains(.command),
              !event.modifierFlags.contains(.control),
              !event.modifierFlags.contains(.option),
              let key = Self.key(of: event), !key.isEmpty
        else { return super.performKeyEquivalent(with: event) }

        let hasShift = event.modifierFlags.contains(.shift)
        if !hasShift, let level = Int(key), (1...6).contains(level) {
            return apply { MarkdownFormat.toggleHeading(text: $0.string, selectedRange: $0.selectedRange(), level: level) }
        }
        switch (key, hasShift) {
        case ("b", false):
            return apply { MarkdownFormat.toggleWrapper("**", text: $0.string, selectedRange: $0.selectedRange()) }
        case ("i", false):
            return apply { MarkdownFormat.toggleWrapper("*", text: $0.string, selectedRange: $0.selectedRange()) }
        default:
            return super.performKeyEquivalent(with: event)
        }
    }

    /// The character a shortcut is matched with. Another layout's own letter
    /// becomes the Latin one that Command types there, as in the menus.
    private static func key(of event: NSEvent) -> String? {
        let typed = event.characters?.lowercased() ?? ""
        let key = !typed.isEmpty && typed.allSatisfy(\.isASCII) ? typed : event.charactersIgnoringModifiers?.lowercased()
        // A French layout types "&" with the key of 1, and "-", which is Decrease Font Size, can be on that of 6.
        guard let digit = [18: "1", 19: "2", 20: "3", 21: "4", 23: "5", 22: "6"][event.keyCode], let key,
              !key.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber) }),
              !AppCommands.all.contains(where: { $0.shortcut.map { $0.modifiers == .command && String($0.key.character) == key } ?? false })
        else { return key }
        return digit
    }

    private func apply(_ edit: (NSTextView) -> MarkdownFormat.Edit?) -> Bool {
        guard let result = edit(self) else { return false }
        EditorFormatting.apply(self, result)
        return true
    }
}
