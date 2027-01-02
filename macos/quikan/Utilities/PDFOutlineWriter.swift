import PDFKit

/// Gives an exported PDF its outline (the sidebar Preview, Acrobat and Skim
/// show). The print operation writes only pages, so each heading is looked up
/// in their text.
enum PDFOutlineWriter {
    /// Returns false when the outline could not be written (the PDF cannot be
    /// read back or replaced, or no heading was found on any page); true when
    /// there was nothing to do or the outline landed. Callers surface a failure.
    static func write(_ headings: [TOCItem], contentsAfter: [Int] = [], to url: URL) -> Bool {
        // No headings means nothing to do, not a failure.
        guard !headings.isEmpty else { return true }
        guard let document = PDFDocument(url: url), document.pageCount > 0 else { return false }
        // A page without text still counts, or every later heading would land a page early.
        let pageTexts = (0..<document.pageCount).map { document.page(at: $0)?.string ?? "" }
        let pages = pageIndexes(for: headings, pageTexts: pageTexts, contentsAfter: contentsAfter)
        guard let root = outlineRoot(for: headings, pages: pages, document: document) else { return false }
        document.outlineRoot = root
        // PDFKit writes a file it only read back as it was, without the outline
        // and without an error (macOS 27.3). A page added and removed makes it
        // write anew. Not one of the document's own: links to it would break.
        document.insert(PDFPage(), at: document.pageCount)
        document.removePage(at: document.pageCount - 1)
        return replace(url, with: document)
    }

    /// Goes through a copy, because PDFKit deletes the file when it cannot
    /// finish writing it.
    private static func replace(_ url: URL, with document: PDFDocument) -> Bool {
        let files = FileManager.default
        guard let folder = try? files.url(
            for: .itemReplacementDirectory, in: .userDomainMask, appropriateFor: url, create: true
        ) else { return false }
        defer { try? files.removeItem(at: folder) }
        let copy = folder.appendingPathComponent(url.lastPathComponent)
        guard document.write(to: copy), PDFDocument(url: copy)?.outlineRoot != nil else { return false }
        return (try? files.replaceItemAt(url, withItemAt: copy)) != nil
    }

    /// PDF text extraction can break a heading across lines or reshape its
    /// spacing, and in Chinese or Japanese a line breaks where there is no space,
    /// so matching compares lowercased text without any whitespace.
    private static func normalized(_ text: String) -> String {
        text.lowercased().filter { character in
            // The text of a PDF has no emoji.
            !character.isWhitespace && !character.unicodeScalars.contains { $0.properties.isEmojiPresentation || $0.value == 0xFE0F }
        }
    }

    /// The page each heading starts on. Search order follows the headings so
    /// duplicate titles land in document order: the first candidate is the
    /// previous heading's page at a later offset (two headings can share a
    /// page), then later pages. Titles that appear in body text earlier on a
    /// page can steal the match, but page granularity keeps the harm to one
    /// bookmark landing one page early. nil for titles found nowhere at or
    /// after the previous heading.
    ///
    /// `contentsAfter` has an entry for each [TOC] list, in document order: how
    /// many headings stand before it. Its text is no place of a heading.
    static func pageIndexes(for headings: [TOCItem], pageTexts: [String], contentsAfter: [Int] = []) -> [Int?] {
        // Normalize each page once, not once per heading.
        let pages = pageTexts.map { normalized($0) as NSString }
        let titles = headings.map { normalized($0.title) }
        var cursor = (page: 0, offset: 0)
        return titles.enumerated().map { number, title in
            for before in contentsAfter where before == number {
                cursor = endOfContents(listing: titles, in: pages, after: cursor) ?? cursor
            }
            guard !title.isEmpty else { return nil }
            for index in cursor.page..<pages.count {
                let page = pages[index]
                // A match can report an end past the page: a NUL in the title
                // matches nothing but counts.
                let start = index == cursor.page ? min(cursor.offset, page.length) : 0
                let rest = NSRange(location: start, length: page.length - start)
                let hit = page.range(of: title, options: .caseInsensitive, range: rest)
                if hit.location != NSNotFound {
                    cursor = (index, NSMaxRange(hit))
                    return index
                }
                // NSString misses a title of decomposed letters right after
                // the same base letter. On a fresh page any match will do.
                if index > cursor.page, (page as String).contains(title) {
                    cursor = (index, 0)
                    return index
                }
            }
            return nil
        }
    }

    /// The place after the next list of all titles with only its numbers in between,
    /// so a sentence that names the sections is not taken for it. Searched in
    /// one text, because the list can run over pages.
    private static func endOfContents(
        listing titles: [String], in pages: [NSString], after cursor: (page: Int, offset: Int)
    ) -> (page: Int, offset: Int)? {
        let titles = titles.filter { !$0.isEmpty }
        guard let first = titles.first, !pages.isEmpty else { return nil }
        let text = pages.map { $0 as String }.joined() as NSString
        let starts = pages.reduce(into: [0]) { $0.append($0.last! + $1.length) }
        func find(_ title: String, from start: Int, within length: Int) -> NSRange? {
            let start = min(start, text.length)
            let hit = text.range(of: title, options: .caseInsensitive,
                                 range: NSRange(location: start, length: min(length, text.length - start)))
            return hit.location == NSNotFound ? nil : hit
        }
        var start = starts[cursor.page] + cursor.offset
        while let hit = find(first, from: start, within: text.length) {
            var end = NSMaxRange(hit)
            let isList = titles.dropFirst().allSatisfy { title in
                // The page can have a title in decomposed letters, which are longer.
                guard let next = find(title, from: end, within: 3 * title.utf16.count + 16) else { return false }
                let number = text.substring(with: NSRange(location: end, length: next.location - end))
                end = NSMaxRange(next)
                return number.allSatisfy { $0 == "." || $0.isNumber }
            }
            if isList {
                end = min(end, text.length)
                let page = starts.dropLast().lastIndex { $0 <= end } ?? 0
                return (page, end - starts[page])
            }
            start = hit.location + 1
        }
        return nil
    }

    /// Builds the outline tree, nesting by heading level (a level never has
    /// to descend one step at a time). Headings outside the document's page
    /// range are skipped; nil when nothing survived.
    static func outlineRoot(for headings: [TOCItem], pages: [Int?], document: PDFDocument) -> PDFOutline? {
        let root = PDFOutline()
        var stack: [(level: Int, node: PDFOutline)] = []
        for (heading, page) in zip(headings, pages) {
            while let last = stack.last, last.level >= heading.level {
                stack.removeLast()
            }
            guard let page, page >= 0, page < document.pageCount, let pdfPage = document.page(at: page) else { continue }
            let node = PDFOutline()
            node.label = heading.title
            node.destination = PDFDestination(page: pdfPage, at: CGPoint(x: 0, y: pdfPage.bounds(for: .mediaBox).height))
            let parent = stack.last?.node ?? root
            parent.insertChild(node, at: parent.numberOfChildren)
            stack.append((heading.level, node))
        }
        return root.numberOfChildren > 0 ? root : nil
    }
}
