import AppKit
import SwiftUI

/// NSTextView instead of TextEditor, so search can select, scroll, highlight
/// and replace. Input settings match TextEditor's.
struct MarkdownEditorView: NSViewRepresentable {
    @ObservedObject var documentVM: DocumentViewModel
    @AppStorage("editorFont") private var family = ""
    @AppStorage("editorFontSize") private var size = 0
    @AppStorage("editorWordWrap") private var wordWrap = true
    let previewFontSize: Double
    let editorSearch: EditorSearchController
    /// Wires up the editor/preview scroll sync.
    var renderVM: RenderViewModel? = nil

    func makeCoordinator() -> Coordinator {
        Coordinator(documentVM: documentVM, editorSearch: editorSearch)
    }

    func makeNSView(context: Context) -> NSScrollView {
        let (scrollView, textView) = Self.makeTextView()
        textView.delegate = context.coordinator
        Self.setWordWrap(wordWrap, in: scrollView)
        context.coordinator.appliedFont = editorFont
        textView.font = context.coordinator.appliedFont
        textView.string = documentVM.text
        // Setting the text leaves the caret at its end.
        textView.setSelectedRange(NSRange(location: 0, length: 0))
        // Read-only files allow viewing, selection and copying only (replacement stops at shouldChangeText too)
        textView.isEditable = !documentVM.isReadOnly
        context.coordinator.observe(scrollView: scrollView, textView: textView)
        if let renderVM {
            context.coordinator.activate(renderVM: renderVM)
        }
        editorSearch.textView = textView
        // HSplitView starts at the minimum. Set its divider once after layout,
        // leaving subsequent drags to AppKit. Never resize the outer sidebar.
        DispatchQueue.main.async { [weak scrollView] in
            var parent = scrollView?.superview
            while let view = parent, !(view is NSSplitView) { parent = view.superview }
            guard let split = parent as? NSSplitView, split.arrangedSubviews.count == 2,
                  let scrollView, scrollView.isDescendant(of: split.arrangedSubviews[0]) else { return }
            split.setPosition(Self.initialDivider(in: split.bounds.width), ofDividerAt: 0)
        }
        return scrollView
    }

    static func initialDivider(in width: CGFloat) -> CGFloat {
        max(250, (width * 0.45).rounded())
    }

    /// The editor's NSTextView. Built with TextKit 1, because search
    /// highlighting uses NSLayoutManager temporary attributes (TextKit 2
    /// display attributes leave lines that are never redrawn).
    static func makeTextView() -> (NSScrollView, NSTextView) {
        let textView = MarkdownTextView(usingTextLayoutManager: false)
        textView.minSize = .zero
        textView.maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude)
        textView.isVerticallyResizable = true
        textView.isHorizontallyResizable = false
        textView.autoresizingMask = [.width]
        textView.textContainer?.widthTracksTextView = true
        textView.textContainer?.containerSize = NSSize(width: 0, height: CGFloat.greatestFiniteMagnitude)

        let scrollView = NSScrollView()
        scrollView.hasVerticalScroller = true
        scrollView.drawsBackground = false
        scrollView.documentView = textView

        textView.isRichText = false
        textView.importsGraphics = false
        textView.allowsUndo = true
        textView.usesFontPanel = false
        textView.usesRuler = false
        // Source text stays as typed. These follow the system settings, which
        // are on by default, and curly quotes break HTML, front matter and code.
        textView.isAutomaticQuoteSubstitutionEnabled = false
        textView.isAutomaticDashSubstitutionEnabled = false
        textView.isAutomaticTextReplacementEnabled = false
        textView.isAutomaticSpellingCorrectionEnabled = false
        textView.smartInsertDeleteEnabled = false
        textView.drawsBackground = true
        textView.backgroundColor = .textBackgroundColor
        textView.textColor = .textColor
        return (scrollView, textView)
    }

    func updateNSView(_ scrollView: NSScrollView, context: Context) {
        guard let textView = scrollView.documentView as? NSTextView else { return }
        context.coordinator.documentVM = documentVM

        // Rebuilding loses the cursor, undo history and scroll positions.
        Self.setWordWrap(wordWrap, in: scrollView)
        // The view's own font is that of the first character, which can be a
        // substitute (Chinese, emoji), so compare with what was set last.
        let font = editorFont
        if context.coordinator.appliedFont != font {
            context.coordinator.appliedFont = font
            textView.font = font
        }

        textView.isEditable = !documentVM.isReadOnly

        // Swap the text only when it changed outside the editor (a reload and
        // the like).
        let isOtherDocument = context.coordinator.syncedDocument != documentVM.documentNumber
        if context.coordinator.hasExternalChange || isOtherDocument {
            // The composition belongs to the replaced text.
            if textView.hasMarkedText() {
                textView.inputContext?.discardMarkedText()
                textView.unmarkText()
            }
            context.coordinator.syncedText = documentVM.text
            let selection = isOtherDocument ? NSRange(location: 0, length: 0)
                : Self.selection(textView.selectedRange(), movedFrom: textView.string, to: documentVM.text)
            textView.string = documentVM.text
            // It took on the font of the old text's first character.
            textView.font = font
            // The recorded ranges belong to the replaced text.
            textView.breakUndoCoalescing()
            textView.undoManager?.removeAllActions()
            textView.setSelectedRange(selection)
            editorSearch.refresh()
            context.coordinator.refreshLineStarts(textView.string)
            if isOtherDocument {
                context.coordinator.startDocument(documentVM.documentNumber, in: textView)
            }
        }
    }

    /// Where the selected text of `old` is in `new`.
    /// shortcut: everything between the first and the last difference counts as
    /// one change, as on Windows; compare by lines when changes around the caret matter.
    private static func selection(_ selection: NSRange, movedFrom old: String, to new: String) -> NSRange {
        let (old, new, text) = (Array(old.utf16), Array(new.utf16), new as NSString)
        let isLineEnd = { (unit: UInt16) in unit == 0x0A || unit == 0x0D }
        let common = zip(old, new).prefix { $0 == $1 }.count
        func moved(_ offset: Int, withTextAfter: Bool) -> Int {
            var start = common
            // A line added above a similar one begins like it; the added text starts with the line.
            if withTextAfter { while start > 0, !isLineEnd(old[start - 1]) { start -= 1 } }
            let tail = zip(old[start...].reversed(), new[start...].reversed()).prefix { $0 == $1 }.count
            let (oldEnd, newEnd) = (old.count - tail, new.count - tail)
            var offset = offset
            if offset >= oldEnd, offset > start || withTextAfter {
                offset += newEnd - oldEnd
            } else if offset > start {
                offset = min(offset, newEnd)
            }
            return offset < new.count ? text.rangeOfComposedCharacterSequence(at: offset).location : new.count
        }
        let (from, to) = (selection.location, NSMaxRange(selection))
        // At the start of a line the caret goes with the line, but it stays at the top of the document.
        let isAtLine = from > 0 && from < old.count && isLineEnd(old[from - 1])
        let first = moved(from, withTextAfter: selection.length > 0 || isAtLine)
        return NSRange(location: first, length: selection.length > 0 ? max(0, moved(to, withTextAfter: false) - first) : 0)
    }

    static func dismantleNSView(_ scrollView: NSScrollView, coordinator: Coordinator) {
        if coordinator.editorSearch.textView === scrollView.documentView {
            coordinator.editorSearch.textView = nil
        }
        coordinator.teardown()
    }

    private var editorFont: NSFont {
        let points = size == 0 ? Self.editorFontSize(forPreviewFontSize: previewFontSize) : CGFloat(min(32, max(10, size)))
        if !family.isEmpty, let font = NSFontManager.shared.font(withFamily: family, traits: [], weight: 5, size: points) {
            return font
        }
        return .monospacedSystemFont(ofSize: points, weight: .regular)
    }

    private static func setWordWrap(_ wrap: Bool, in scrollView: NSScrollView) {
        guard let view = scrollView.documentView as? NSTextView, let container = view.textContainer,
              container.widthTracksTextView != wrap else { return }
        scrollView.hasHorizontalScroller = !wrap
        view.isHorizontallyResizable = !wrap
        view.autoresizingMask = wrap ? [.width] : []
        container.widthTracksTextView = wrap
        let width = scrollView.contentSize.width
        container.containerSize = NSSize(width: wrap ? width : .greatestFiniteMagnitude, height: .greatestFiniteMagnitude)
        if wrap {
            view.setFrameSize(NSSize(width: width, height: view.frame.height))
        } else {
            view.sizeToFit()
        }
    }

    /// The editor's font size, matching the preview body's point size. The
    /// preview receives the value truncated to an integer (Quikan.setFontSize),
    /// so follow that.
    static func editorFontSize(forPreviewFontSize size: Double) -> CGFloat {
        CGFloat(Int(size))
    }

    final class Coordinator: NSObject, NSTextViewDelegate {
        var documentVM: DocumentViewModel
        /// The text the editor and the view model last agreed on.
        var syncedText: String
        /// The document that text belongs to.
        private(set) var syncedDocument: Int
        @MainActor var hasExternalChange: Bool { !(documentVM.text as NSString).isEqual(to: syncedText) }
        let editorSearch: EditorSearchController
        weak var renderVM: RenderViewModel?
        var appliedFont: NSFont?
        /// This editor's own: the window's would keep the edits of one that is
        /// closed, and undo them where nobody sees it.
        private let undoManager = UndoManager()
        /// Until the preview has said where it is, the caret is nobody's choice.
        private var isCaretUnplaced = true
        private var observer: NSObjectProtocol?
        private var scrollObserver: NSObjectProtocol?

        // Editor → preview: UTF-16 offsets where each source line starts, and
        // a throttle so a fast scroll does not flood the renderer with calls.
        private var lineStarts: [Int] = []
        /// Where the preview or a new document put the editor, until the writer scrolls away.
        private var followedPosition: CGFloat?
        private var lastEditorSyncAt: TimeInterval = 0
        private var trailingSyncScheduled = false
        private var pendingEditorSync: (line: Int, fraction: Double, navigation: Int)?

        @MainActor
        init(documentVM: DocumentViewModel, editorSearch: EditorSearchController) {
            self.documentVM = documentVM
            self.syncedText = documentVM.text
            self.syncedDocument = documentVM.documentNumber
            self.editorSearch = editorSearch
        }

        deinit {
            if let observer { NotificationCenter.default.removeObserver(observer) }
            if let scrollObserver { NotificationCenter.default.removeObserver(scrollObserver) }
        }

        /// Text changes arrive through the text storage's edits. The delegate's
        /// textDidChange is not called when a search replacement is undone, so
        /// on that alone the preview and the saved contents would stay stale.
        /// The text is handed over at once: a save, a close or a reload can come
        /// before the main queue runs. Re-applying the highlight is deferred to
        /// the end of the edit.
        func observe(scrollView: NSScrollView, textView: NSTextView) {
            observer = NotificationCenter.default.addObserver(
                forName: NSTextStorage.didProcessEditingNotification,
                object: textView.textStorage,
                queue: nil
            ) { [weak self, weak textView] notification in
                guard let storage = notification.object as? NSTextStorage,
                      storage.editedMask.contains(.editedCharacters)
                else { return }
                guard let self, let textView else { return }
                // textChanged uses the edited offset to update the line-start
                // table incrementally instead of rebuilding it.
                let editStart = storage.editedRange.location
                MainActor.assumeIsolated { self.textChanged(in: textView, editStart: editStart) }
            }
            // The scroll view's clip view changes bounds while scrolling.
            scrollObserver = NotificationCenter.default.addObserver(
                forName: NSView.boundsDidChangeNotification,
                object: scrollView.contentView,
                queue: .main
            ) { [weak self, weak scrollView] _ in
                DispatchQueue.main.async {
                    guard let self, let scrollView else { return }
                    MainActor.assumeIsolated {
                        // In a later pass AppKit can round the position to whole pixels, or move
                        // one past the end back, so the place tells an own scroll, not the time.
                        let clip = scrollView.contentView
                        if let followed = self.followedPosition {
                            if abs(clip.bounds.minY - followed) < 1 { return }
                            let wanted = NSRect(origin: NSPoint(x: 0, y: followed), size: clip.bounds.size)
                            if abs(clip.bounds.minY - clip.constrainBoundsRect(wanted).minY) < 1 {
                                self.followedPosition = clip.bounds.minY
                                return
                            }
                        }
                        self.followedPosition = nil
                        self.editorDidScroll()
                    }
                }
            }
        }

        /// Another document took the window: the caret at its top is nobody's
        /// choice, and the preview decides where to start.
        func startDocument(_ number: Int, in textView: NSTextView) {
            syncedDocument = number
            isCaretUnplaced = true
            pendingEditorSync = nil
            textView.scroll(.zero)
            followedPosition = textView.enclosingScrollView?.contentView.bounds.origin.y
        }

        func undoManager(for _: NSTextView) -> UndoManager? { undoManager }

        @MainActor
        func activate(renderVM: RenderViewModel) {
            self.renderVM = renderVM
            lineStarts = Self.lineStarts(of: documentVM.text)
            renderVM.onPreviewScroll = { [weak self] line in
                MainActor.assumeIsolated { self?.scrollToLine(line) }
            }
            renderVM.onTaskToggled = { [weak self] toggle in
                MainActor.assumeIsolated { self?.setTask(toggle) }
            }
            renderVM.onPreviewReloaded = { [weak self] in
                MainActor.assumeIsolated { self?.editorDidScroll() }
            }
        }

        @MainActor
        func teardown() {
            renderVM?.onPreviewScroll = nil
            renderVM?.onTaskToggled = nil
            renderVM?.onPreviewReloaded = nil
            renderVM = nil
            if let observer {
                NotificationCenter.default.removeObserver(observer)
                self.observer = nil
            }
            if let observer = scrollObserver {
                NotificationCenter.default.removeObserver(observer)
                scrollObserver = nil
            }
        }

        @MainActor
        func textChanged(in textView: NSTextView, editStart: Int = NSNotFound) {
            // An outside change that updateNSView has not applied yet wins.
            guard !hasExternalChange else { return }
            // Text that updateNSView put in arrives here too, and places no caret.
            if !(textView.string as NSString).isEqual(to: syncedText) { isCaretUnplaced = false }
            syncedText = textView.string
            documentVM.updateText(syncedText)
            editorSearch.refreshSoon()
            if renderVM != nil {
                lineStarts = Self.updatedLineStarts(previous: lineStarts, editStart: editStart, text: textView.string)
                    ?? Self.lineStarts(of: textView.string)
            }
        }

        @MainActor
        func refreshLineStarts(_ text: String) {
            guard renderVM != nil else { return }
            lineStarts = Self.lineStarts(of: text)
        }

        @MainActor
        private func editorDidScroll() {
            guard let textView = editorSearch.textView, let renderVM else { return }
            guard let layoutManager = textView.layoutManager,
                  layoutManager.numberOfGlyphs > 0
            else { return }
            let visibleOrigin = textView.visibleRect.origin
            // Both points live in the text container's coordinates.
            let containerOrigin = textView.textContainerOrigin
            let point = NSPoint(
                x: visibleOrigin.x - containerOrigin.x,
                y: visibleOrigin.y - containerOrigin.y
            )
            guard let textContainer = textView.textContainer else { return }
            var glyph = layoutManager.glyphIndex(for: point, in: textContainer)
            if glyph == NSNotFound || glyph >= layoutManager.numberOfGlyphs {
                glyph = layoutManager.numberOfGlyphs - 1
            }
            let characterIndex = layoutManager.characterIndexForGlyph(at: glyph)
            guard let line = Self.lineIndex(of: characterIndex, in: lineStarts) else { return }
            guard let rect = lineRect(line, in: layoutManager) else { return }
            let fraction = min(1, max(0, (point.y - rect.minY) / max(1, rect.height)))

            pendingEditorSync = (line, Double(fraction), renderVM.navigationRevision)
            let now = CACurrentMediaTime()
            if now - lastEditorSyncAt >= 0.03 {
                flushEditorSync()
            } else if !trailingSyncScheduled {
                trailingSyncScheduled = true
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.03) { [weak self] in
                    MainActor.assumeIsolated {
                        self?.trailingSyncScheduled = false
                        self?.flushEditorSync()
                    }
                }
            }
        }

        /// All the rows a source line wraps over, in the text container's coordinates.
        private func lineRect(_ line: Int, in layoutManager: NSLayoutManager) -> NSRect? {
            guard lineStarts.indices.contains(line), layoutManager.numberOfGlyphs > 0,
                  let length = layoutManager.textStorage?.length, length > 0 else { return nil }
            let next = lineStarts.indices.contains(line + 1) ? lineStarts[line + 1] : length
            let first = min(lineStarts[line], length - 1)
            let last = max(first, min(next, length) - 1)
            func row(_ character: Int) -> NSRect {
                let glyph = min(layoutManager.glyphIndexForCharacter(at: character), layoutManager.numberOfGlyphs - 1)
                return layoutManager.lineFragmentRect(forGlyphAt: glyph, effectiveRange: nil)
            }
            return row(first).union(row(last))
        }

        @MainActor
        private func flushEditorSync() {
            guard let pending = pendingEditorSync, let renderVM else { return }
            pendingEditorSync = nil
            guard pending.navigation == renderVM.navigationRevision else { return }
            lastEditorSyncAt = CACurrentMediaTime()
            renderVM.syncPreview(toEditorLine: pending.line, fraction: pending.fraction)
        }

        /// The preview scrolled: bring the line it reports to the top of the
        /// editor. Its place is kept so the echo through the clip view does not
        /// bounce straight back into the preview.
        @MainActor
        func scrollToLine(_ line: Double) {
            guard let textView = editorSearch.textView,
                  let scrollView = textView.enclosingScrollView,
                  let layoutManager = textView.layoutManager,
                  !lineStarts.isEmpty
            else { return }
            let target = Int(line.rounded(.down))
            let fraction = min(1, max(0, line - Double(target)))
            guard let rect = lineRect(target, in: layoutManager) else { return }
            let y = rect.minY + fraction * rect.height + textView.textContainerOrigin.y

            if isCaretUnplaced, textView.selectedRange() == NSRange(location: 0, length: 0) {
                textView.setSelectedRange(NSRange(location: min(lineStarts[target], (textView.string as NSString).length), length: 0))
            }
            isCaretUnplaced = false

            scrollView.contentView.scroll(to: NSPoint(x: scrollView.contentView.bounds.origin.x, y: max(0, y)))
            scrollView.reflectScrolledClipView(scrollView.contentView)
            followedPosition = scrollView.contentView.bounds.origin.y
        }

        /// Ticks or clears a task clicked in the preview, if its line still reads as it was drawn.
        @MainActor
        func setTask(_ toggle: TaskToggle) {
            guard let textView = editorSearch.textView, textView.isEditable, !textView.hasMarkedText(), !hasExternalChange
            else { return }
            let text = textView.string as NSString
            let starts = Self.lineStarts(of: textView.string)
            guard starts.indices.contains(toggle.line) else { return }
            let start = starts[toggle.line]
            let end = starts.indices.contains(toggle.line + 1) ? starts[toggle.line + 1] : text.length
            let line = text.substring(with: NSRange(location: start, length: end - start))
                .trimmingCharacters(in: CharacterSet(charactersIn: "\r\n")) as NSString
            let box = line.range(of: #"\[[ xX]\]"#, options: .regularExpression)
            guard line.isEqual(to: toggle.text), box.location != NSNotFound,
                  (line.character(at: box.location + 1) != 0x20) != toggle.checked
            else { return }
            let mark = NSRange(location: start + box.location + 1, length: 1)
            let replacement = toggle.checked ? "x" : " "
            textView.breakUndoCoalescing()
            EditorFormatting.apply(textView, MarkdownFormat.Edit(
                text: text.replacingCharacters(in: mark, with: replacement),
                replacedRange: mark,
                replacement: replacement,
                selectedRange: textView.selectedRange()
            ))
        }

        /// UTF-16 offsets where each source line starts; line 0 starts at 0.
        static func lineStarts(of text: String) -> [Int] {
            var starts = [0]
            appendLineStarts(of: text as NSString, from: 0, to: &starts)
            return starts
        }

        /// LF, CRLF and a lone CR each end a line, as in the renderer.
        private static func appendLineStarts(of text: NSString, from start: Int, to starts: inout [Int]) {
            for index in start..<text.length {
                let unit = text.character(at: index)
                if unit == 0x0A || (unit == 0x0D && (index + 1 == text.length || text.character(at: index + 1) != 0x0A)) {
                    starts.append(index + 1)
                }
            }
        }

        /// Line starts after an edit at `editStart` (a post-edit UTF-16
        /// offset). Lines up to the edited one cannot move, so only the tail
        /// is re-scanned. Returns nil when `previous` or `editStart` is
        /// unusable, and the caller then rebuilds in full.
        static func updatedLineStarts(previous: [Int], editStart: Int, text: String) -> [Int]? {
            // One unit back: an edit can join or split a CRLF pair that ends before it.
            guard !previous.isEmpty, editStart != NSNotFound, editStart >= 0,
                  let affectedLine = lineIndex(of: max(editStart - 1, 0), in: previous)
            else { return nil }
            var result = Array(previous[0...affectedLine])
            let ns = text as NSString
            guard previous[affectedLine] <= ns.length else { return nil }
            appendLineStarts(of: ns, from: previous[affectedLine], to: &result)
            return result
        }

        /// The line a character offset falls on (binary search over the starts).
        static func lineIndex(of characterIndex: Int, in lineStarts: [Int]) -> Int? {
            guard !lineStarts.isEmpty, characterIndex >= 0 else { return nil }
            var lo = 0
            var hi = lineStarts.count
            while lo < hi {
                let mid = (lo + hi) / 2
                if lineStarts[mid] <= characterIndex { lo = mid + 1 } else { hi = mid }
            }
            return lo - 1 >= 0 ? lo - 1 : nil
        }
    }
}
