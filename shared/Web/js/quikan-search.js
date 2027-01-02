(function () {
    'use strict';

    const P = window.QuikanParts;
    const S = P.state;
    const { OFF_CENTER, closedDetailsAround, escapeRegExp, muteScrollSync, postToHost, retargetReadingPosition, reveal, settle, shownFrontMatter, shownInPlaceOf } = P;

    // WKWebView's find only reports whether something matched, not how many.
    // All searching happens here so the count, the current index and the
    // highlight stay in step. Matches are wrapped in <mark> (the CSS Custom
    // Highlight API needs Safari 17.2, which macOS 14.0 WebKit lacks).
    const SEARCH_HIT_CLASS = 'quikan-search-hit';
    const SEARCH_CURRENT_CLASS = 'quikan-search-current';
    // Text that is not visible on screen (KaTeX's MathML for speech, the
    // headings used for footnote speech) and places that cannot hold <mark>
    // (SVG <text>, the Mermaid source before it becomes a diagram) are not
    // counted. Nor is what a closed <details> hides, to which Chromium gives
    // boxes; opening it counts again. A folded section is counted: it has
    // boxes during the walk, and going to a match opens it.
    const SEARCH_SKIP_SELECTOR = '.katex-mathml, .sr-only, script, style, noscript, template';
    const SEARCH_BLOCK_SELECTOR = 'p, li, h1, h2, h3, h4, h5, h6, td, th, pre, blockquote, div, section, dt, dd, figcaption, caption, summary, details, #content';
    const SVG_NS = 'http://www.w3.org/2000/svg';

    let searchQuery = '';
    let searchHits = [];    // per match, its <mark>s: a match may span several elements
    let searchIndex = -1;
    // Source and rendered matches can differ. Only the active pane owns a selection.
    let highlightCurrent = true;
    // The hit the reader chose. A recount while diagrams are still undrawn has fewer hits and
    // shows another; the one after they are drawn comes back to this.
    let searchWanted = -1;

    function searchStatus() {
        return { current: searchIndex + 1, total: searchHits.length };
    }

    function notifySearchStatus() {
        const status = searchStatus();
        const mark = searchHits[searchIndex]?.[0];
        const heading = mark && P.sectionOf(mark);
        postToHost('searchResultsChanged', heading ? { ...status, heading } : status);
        return status;
    }

    // The front matter on show stands before #content.
    function searchRoots() {
        return [shownFrontMatter(), document.getElementById('content')].filter(Boolean);
    }

    function removeSearchMarks() {
        const parents = new Set();
        searchRoots().forEach(function (root) {
            root.querySelectorAll('mark.' + SEARCH_HIT_CLASS).forEach(function (mark) {
                parents.add(mark.parentNode);
                mark.replaceWith(...mark.childNodes);
            });
        });
        // Rejoin split text nodes so the next search cannot cut a word in half
        parents.forEach(function (parent) { parent.normalize(); });
        searchHits = [];
        searchIndex = -1;
    }

    function collectVisibleText() {
        const roots = searchRoots();
        // content-visibility: auto leaves skipped blocks without boxes, so
        // their text is invisible to the walk below. Render everything for
        // the duration of the walk; the walk forces layout either way.
        roots.forEach(function (root) { root.classList.add('quikan-force-render'); });
        try {
        const visibility = new Map();
        const isVisible = function (el) {
            if (!visibility.has(el)) {
                visibility.set(el, el.getClientRects().length > 0 && closedDetailsAround(el).length === 0 &&
                    window.getComputedStyle(el).visibility === 'visible');
            }
            return visibility.get(el);
        };
        const filter = {
            acceptNode: function (node) {
                if (node.nodeType === 1) {
                    return node.tagName === 'BR' ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
                }
                const parent = node.parentElement;
                if (!parent || parent.namespaceURI === SVG_NS || parent.closest(SEARCH_SKIP_SELECTOR)) {
                    return NodeFilter.FILTER_REJECT;
                }
                // A diagram that failed keeps its source until it is drawn, but
                // the error block is final text and stays searchable.
                if (parent.closest('.mermaid') && !parent.closest('svg') && !parent.closest('.mermaid-error')) {
                    return NodeFilter.FILTER_REJECT;
                }
                return isVisible(parent) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
            }
        };

        // Put a character that is neither whitespace nor a word at block boundaries so a match cannot span paragraphs
        let text = '';
        const segments = [];
        let previousBlock = null;
        for (const root of roots) {
            const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, filter);
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                // A space, as the source may have its own line end after the tag.
                if (node.nodeType === 1) { text += ' '; continue; }
                const block = node.parentElement.closest(SEARCH_BLOCK_SELECTOR);
                if (previousBlock !== null && block !== previousBlock) { text += '\u0000'; }
                previousBlock = block;
                segments.push({ node: node, start: text.length, end: text.length + node.data.length });
                text += node.data;
            }
        }
        return { text: text, segments: segments };
        } finally {
            roots.forEach(function (root) { root.classList.remove('quikan-force-render'); });
        }
    }

    // Wrap matched ranges in <mark>. Text nodes get split, so work from the
    // last match backwards to keep earlier positions from shifting.
    function markMatches(segments, matches) {
        const hits = [];
        let segIndex = segments.length - 1;
        for (let i = matches.length - 1; i >= 0; i--) {
            const match = matches[i];
            const marks = [];
            while (segIndex >= 0 && segments[segIndex].start >= match.end) { segIndex--; }
            for (let s = segIndex; s >= 0 && segments[s].end > match.start; s--) {
                const seg = segments[s];
                const from = Math.max(match.start, seg.start) - seg.start;
                const to = Math.min(match.end, seg.end) - seg.start;
                if (from >= to) { continue; }
                seg.node.splitText(to);
                // The page's own node is never left empty: removeSearchMarks would drop it for
                // the split-off copy, which the block cache does not know.
                const piece = from > 0 ? seg.node.splitText(from) : seg.node;
                const mark = document.createElement('mark');
                mark.className = SEARCH_HIT_CLASS;
                piece.parentNode.replaceChild(mark, piece);
                mark.appendChild(piece);
                marks.unshift(mark);
            }
            hits.unshift(marks);
        }
        return hits;
    }

    function findMatches(text, query) {
        // A blank query would be an empty pattern that matches forever at index 0
        if (!query.trim()) { return []; }
        // Match runs of whitespace against the query's spaces so words wrapped across lines are found too
        const words = query.trim().split(/\s+/).map(escapeRegExp);
        // Same whitespace rules as the editor side (EditorSearchController): a
        // run of whitespace may cross one newline but not a blank line, and
        // not the \u0000 that marks a block boundary.
        // The lookbehind always holds. Without one, WebKit on macOS 15 misses the match after an emoji
        // and a space.
        const pattern = new RegExp('(?<![^\\s\\S])' + words.join('(?:[^\\S\\u0000\\r\\n]*(?:\\r\\n|\\r|\\n)[^\\S\\u0000\\r\\n]*|[^\\S\\u0000\\r\\n]+)'), 'giu');
        const matches = [];
        let m;
        while ((m = pattern.exec(text)) !== null) {
            matches.push({ start: m.index, end: m.index + m[0].length });
        }
        return matches;
    }

    // The element holding the index-th match of query, without marking anything.
    function elementOfMatch(query, index) {
        const collected = collectVisibleText();
        const match = findMatches(collected.text, query)[index];
        if (!match) { return null; }
        const segment = collected.segments.find(function (seg) {
            return seg.start <= match.start && match.start < seg.end;
        });
        return segment ? segment.node.parentElement : null;
    }

    // Re-count matches for the query and highlight them. index selects the
    // match (clamped when out of range); null selects the first match below
    // the top of the viewport.
    function runSearch(index, scroll) {
        removeSearchMarks();
        if (!searchQuery.trim()) { return; }
        const collected = collectVisibleText();
        searchHits = markMatches(collected.segments, findMatches(collected.text, searchQuery));
        if (searchHits.length === 0) { return; }

        if (index === null) {
            const below = searchHits.findIndex(function (marks) {
                return shownInPlaceOf(marks[0]).getBoundingClientRect().bottom > 0;
            });
            index = below === -1 ? 0 : below;
            searchWanted = index;
        }
        selectSearchHit(Math.min(index, searchHits.length - 1), scroll);
    }

    function selectSearchHit(index, scroll) {
        if (searchIndex >= 0 && searchHits[searchIndex]) {
            searchHits[searchIndex].forEach(function (mark) { mark.classList.remove(SEARCH_CURRENT_CLASS); });
        }
        searchIndex = index;
        const marks = searchHits[index];
        if (highlightCurrent) {
            marks.forEach(function (mark) { mark.classList.add(SEARCH_CURRENT_CLASS); });
        }
        if (scroll) {
            reveal(marks[0]);
            // Register the hit before scrolling so the hold can distinguish this from reader input.
            retargetReadingPosition(function () {
                // The hold can end before the delayed recount replaces detached marks.
                if (refreshSearchTimer !== null) { refreshSearchNow(); }
                return searchHits[searchIndex] ? searchHits[searchIndex][0] : null;
            }, 'center', 'search');
            muteScrollSync();
            marks[0].scrollIntoView({ block: 'center' });
            settle(marks[0], OFF_CENTER);
        }
    }

    function moveSearch(step) {
        if (refreshSearchTimer !== null) { refreshSearchNow(); }
        if (searchHits.length === 0) { return notifySearchStatus(); }
        const count = searchHits.length;
        searchWanted = ((searchIndex + step) % count + count) % count;
        highlightCurrent = true;
        selectSearchHit(searchWanted, true);
        return notifySearchStatus();
    }

    // After a re-render, re-count the same query and index without moving the reading position.
    // Coalesced: a burst of re-renders (typing in a long document with an active
    // search) collects the text and forces layout once, not once per render.
    let refreshSearchTimer = null;
    // The re-count is only for a <details> opened or closed: the nodes are the same, so the
    // current hit is known by its place, whatever number it has now.
    let sameNodes = false;
    function refreshSearch(onlyToggled = false) {
        if (!searchQuery.trim()) { return; }
        sameNodes = onlyToggled && (refreshSearchTimer === null || sameNodes);
        if (refreshSearchTimer !== null) { clearTimeout(refreshSearchTimer); }
        refreshSearchTimer = setTimeout(refreshSearchNow, 50);
    }

    function refreshSearchNow() {
        clearTimeout(refreshSearchTimer);
        refreshSearchTimer = null;
        const place = sameNodes && searchHits[searchIndex] ? document.createRange() : null;
        if (place !== null) { place.setStartBefore(searchHits[searchIndex][0]); }
        runSearch(Math.max(searchWanted, 0), false);
        if (place !== null && searchHits.length > 0) {
            const at = searchHits.findIndex(function (marks) { return place.comparePoint(marks[0], 0) >= 0; });
            searchWanted = at === -1 ? searchHits.length - 1 : at;
            selectSearchHit(searchWanted, false);
        }
        notifySearchStatus();
    }

    document.addEventListener('toggle', function (event) {
        if (event.target instanceof HTMLDetailsElement) { refreshSearch(true); }
    }, true);

    function search(query, scroll, options) {
        highlightCurrent = options?.highlightCurrent !== false;
        // During a redraw the reader may be on a hit of the previous search. A search that
        // does not scroll must not take them to its own hit when the redraw ends, so the
        // target stays on that hit: the same match of the previous query, found again
        // once the diagrams are drawn (the redraw may replace the nodes in between).
        if (scroll === false && S.heldPosition !== null && S.heldPosition.target
                && S.heldPosition.target.kind === 'search' && searchIndex >= 0) {
            const previousQuery = searchQuery;
            const previousIndex = searchIndex;
            retargetReadingPosition(function () {
                return elementOfMatch(previousQuery, previousIndex);
            }, 'center');
        }
        searchQuery = query;
        searchWanted = -1;
        runSearch(null, scroll !== false);
        return notifySearchStatus();
    }

    function searchNext() { return moveSearch(1); }

    function searchPrevious() { return moveSearch(-1); }

    // The next document starts at its first match.
    function forgetMatch() { searchWanted = -1; }

    function clearSearch() {
        searchQuery = '';
        removeSearchMarks();
        return searchStatus();
    }

    Object.assign(P, {
        SEARCH_HIT_CLASS,
        clearSearch,
        findMatches,
        forgetMatch,
        refreshSearch,
        search,
        searchNext,
        searchPrevious
    });

})();
