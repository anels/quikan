(function () {
    'use strict';

    const P = window.QuikanParts;
    const S = P.state;
    const { countLeading, dropNavigation, hasPlace, muteScrollSync, navigateTo, postToHost, scrollSyncMuted, settle, unfoldAround } = P;

    // The renderer preprocesses Markdown (math, escapes and code are lifted
    // out and put back), so tokens live in the processed string while the
    // editor shows the original. OffsetMap records every replacement's
    // position and length change so offsets translate both ways.
    function OffsetMap() {
        this.sites = []; // {pos, delta, removed}, sorted by pos: pos is the replacement's start in
                         // the final string, delta = newLength - oldLength; removed
                         // when nothing took the text's place
        this._shifts = []; // per site, the deltas up to and with it
        this._earlier = []; // during a pass, the sites of the passes before it
        this._next = 0; // the first of those not yet in sites again
        this._passShift = 0;
    }

    // Call around every string-mutating pass. Within a pass, match offsets
    // arrive in pre-pass coordinates, in ascending order, and shift by the
    // replacements before them.
    OffsetMap.prototype.beginPass = function () {
        this._earlier = this.sites;
        this._next = 0;
        this.sites = [];
        this._passShift = 0;
    };
    OffsetMap.prototype.endPass = function () {
        this._keepUpTo(Infinity);
        let shift = 0;
        this._shifts = this.sites.map(function (site) { return shift += site.delta; });
    };

    OffsetMap.prototype._keepUpTo = function (offset) {
        for (; this._next < this._earlier.length && this._earlier[this._next].pos <= offset; this._next++) {
            const site = this._earlier[this._next];
            site.pos += this._passShift;
            this.sites.push(site);
        }
    };

    OffsetMap.prototype.record = function (offset, oldLength, newLength) {
        this._keepUpTo(offset);
        // A replacement absorbs any earlier site that began inside it (an
        // escape placeholder swallowed by a math match); cancel pairs (a
        // stash and its later restore) share a start and both stay. What the
        // absorbed site added or removed still separates the text after it.
        let absorbed = 0;
        for (; this._next < this._earlier.length && this._earlier[this._next].pos < offset + oldLength; this._next++) {
            absorbed += this._earlier[this._next].delta;
        }
        const delta = newLength - oldLength;
        this.sites.push({ pos: offset + this._passShift, delta: delta + absorbed, removed: newLength === 0 });
        this._passShift += delta;
    };

    OffsetMap.prototype.toOriginal = function (pos) {
        // At the start of a replacement is its start in the original, but
        // what follows removed text starts after it.
        const sites = this.sites;
        const before = countLeading(sites.length, function (i) {
            return sites[i].pos < pos || (sites[i].pos === pos && sites[i].removed);
        });
        return pos - (before > 0 ? this._shifts[before - 1] : 0);
    };

    // Maps each rendered top-level element to the range of source lines it was
    // rendered from. groups are the page's blocks: the tokens [from, to) and the
    // nodes they drew (several tokens when HTML wraps them). Block token raws
    // concatenate back to the processed string; the offset map translates the
    // boundaries to source lines.
    function buildBlockLineMap(tokens, offsetMap, sourceMarkdown, groups) {
        const lineStarts = [0];
        for (let i = 0; i < sourceMarkdown.length; i++) {
            if (sourceMarkdown.charCodeAt(i) === 10) { lineStarts.push(i + 1); }
        }
        const lineOfOffset = function (offset) {
            return countLeading(lineStarts.length, function (i) { return lineStarts[i] <= offset; }) - 1;
        };
        const offsets = [0];
        for (const token of tokens) { offsets.push(offsets[offsets.length - 1] + token.raw.length); }
        // Blank lines and definitions draw nothing; the list of footnotes has no source.
        const sourceless = ['space', 'def', 'footnoteDefinition', 'abbreviationDefinition', 'footnotes'];

        const map = [];
        for (const group of groups) {
            const elements = group.nodes.filter(function (node) { return node.nodeType === 1; });
            if (elements.length === 0) { continue; }
            let first = -1;
            let last = -1;
            for (let i = group.from; i < group.to; i++) {
                if (sourceless.indexOf(tokens[i].type) !== -1) { continue; }
                if (first === -1) { first = i; }
                last = i;
            }
            if (first === -1) { continue; }
            const from = offsets[first];
            const to = offsets[last] + tokens[last].raw.trimEnd().length;
            const start = lineOfOffset(offsetMap.toOriginal(from));
            const end = lineOfOffset(offsetMap.toOriginal(Math.max(from, to - 1)));
            for (const el of elements) { map.push({ el: el, block: elements, start: start, end: end, tasks: group.tasks }); }
        }
        return map;
    }

    // The last line-map entry with a place on the page in the leading run that passes the
    // test, else the first one with a place, or null. The map is in page order. Only the end of
    // the run is asked for its place, because this runs on every frame of a scroll.
    function lastEntryWhere(passes) {
        const map = S.blockLineMap;
        let end = 0;
        while (end < map.length && passes(map[end])) { end += 1; }
        for (let i = end - 1; i >= 0; i--) {
            if (hasPlace(map[i].el)) { return map[i]; }
        }
        return firstEntry();
    }

    function firstEntry() {
        return S.blockLineMap.find(function (entry) { return hasPlace(entry.el); }) || null;
    }

    // Where an element stands on the page. An <svg> or <math> has no offsetTop or offsetHeight.
    function topOf(el) { return el.offsetTop ?? el.getBoundingClientRect().top + window.scrollY; }
    function heightOf(el) { return el.offsetHeight ?? el.getBoundingClientRect().height; }

    // The displayed elements of an entry's block and the box around them. Which lines each
    // element of an HTML block has is not known, so the block counts as one box. The space
    // above the first block belongs to it: the top of the page is the top of the source.
    function blockBox(entry) {
        const shown = entry.block.filter(hasPlace);
        const top = firstEntry().block === entry.block ? 0 : topOf(shown[0]);
        const bottom = Math.max(...shown.map(function (el) { return topOf(el) + heightOf(el); }));
        return { shown: shown, top: top, height: bottom - top };
    }

    // How far into the entry's lines a line (0-based, with a fraction) is, from 0 to 1.
    function shareOfLines(entry, line) {
        return Math.min(1, Math.max(0, (line - entry.start) / (entry.end - entry.start + 1)));
    }

    let scrollSyncEnabled = false;
    // The place reported last, or the one the page itself put the view at since. A scroll that
    // ends there is not reported.
    let knownScrollY = null;
    let scrollRafPending = false;

    window.addEventListener('scroll', function () {
        if (!scrollSyncEnabled || S.blockLineMap.length === 0) { return; }
        const y = window.scrollY;
        if (scrollSyncMuted() || endedByShorterPage(y)) { knownScrollY = y; return; }
        if (knownScrollY !== null && Math.abs(y - knownScrollY) < 1) { return; }
        knownScrollY = y;
        if (scrollRafPending) { return; }
        scrollRafPending = true;
        window.requestAnimationFrame(function () {
            scrollRafPending = false;
            reportTopLine();
            followReader();
        });
    });

    // A layout can move the view: the browser keeps the text in view in its place, or the page
    // now ends above it. Observers run right after the layout of a frame, and the reader's own
    // scrolls have had their event by then, so what is new in scrollY is the layout's doing.
    new ResizeObserver(function () {
        // The blocks the reader has just scrolled to got their real heights: the line was a guess.
        if (isReaderAhead) { reportTopLine(); followReader(); }
        knownScrollY = window.scrollY;
    }).observe(document.documentElement);

    let isReaderAhead = false;
    let readerFrame = 0;
    function followReader() {
        isReaderAhead = true;
        window.cancelAnimationFrame(readerFrame);
        readerFrame = window.requestAnimationFrame(function () { isReaderAhead = false; });
    }

    // A script can ask for a layout between two frames. The event then comes before the observer.
    function endedByShorterPage(y) {
        const end = document.documentElement.scrollHeight - window.innerHeight;
        return knownScrollY !== null && knownScrollY - end >= 1 && Math.abs(y - end) < 1;
    }

    function reportTopLine() {
        if (!scrollSyncEnabled || S.blockLineMap.length === 0) { return; }
        const top = window.scrollY;
        const entry = lastEntryWhere(function (candidate) { return topOf(candidate.el) <= top; });
        if (entry === null) { return; }
        const box = blockBox(entry);
        const within = box.height > 0 ? Math.min(1, Math.max(0, (top - box.top) / box.height)) : 0;
        postToHost('scrollSync', { line: entry.start + within * (entry.end - entry.start + 1) });
    }

    // A jump in the page mutes the report of its scroll, so the editor is told where it goes.
    function reportLineOf(el) {
        if (!scrollSyncEnabled) { return; }
        const entry = S.blockLineMap.find(function (candidate) { return candidate.el.contains(el); });
        if (entry) { postToHost('scrollSync', { line: entry.start }); }
    }

    const flashTimers = new WeakMap();

    // Jumps to the block rendered from `line` (1-based), for a search result.
    // jump: the reader asked for it on a page already open, so Back returns from it.
    function scrollToLine(line, jump) {
        const number = Number(line);
        if (!Number.isFinite(number) || S.blockLineMap.length === 0) { return; }
        const target = Math.max(0, number - 1);
        const holder = S.blockLineMap.findLast(function (candidate) { return candidate.start <= target; });
        const left = jump === true ? P.leavingPlace() : null;
        if (holder) { holder.block.forEach(unfoldAround); }
        const entry = lastEntryWhere(function (candidate) { return candidate.start <= target; });
        if (entry === null) { return; }
        // The element is a guess, as if each had as many lines: only the block is known.
        const shown = blockBox(entry).shown;
        const el = shown[Math.min(shown.length - 1, Math.floor(shareOfLines(entry, target) * shown.length))];
        // Blocks enter the layout as they near the viewport, so the smooth
        // scroll's destination is only right once it settles.
        if (jump === true) { P.reportJump(el, P.OFF_CENTER, left); }
        navigateTo(el, 'center', function () { return el; });
        // A line that drew nothing (a footnote definition, front matter) maps
        // to the block before it: scroll there, but do not claim it is the hit.
        if (target < entry.start || target > entry.end) { return; }
        shown.forEach(flash);
    }

    function flash(el) {
        // Restart the fade when the same element is the target again.
        clearTimeout(flashTimers.get(el));
        el.classList.remove('quikan-flash');
        void el.offsetWidth;
        el.classList.add('quikan-flash');
        flashTimers.set(el, setTimeout(function () { el.classList.remove('quikan-flash'); }, 2000));
    }

    // editorLeads: the editor was open before and sends its own place next.
    function setScrollSyncEnabled(enabled, editorLeads, tasksEditable = enabled) {
        const wasEnabled = scrollSyncEnabled;
        scrollSyncEnabled = !!enabled;
        P.setTasksEditable(!!tasksEditable);
        if (!scrollSyncEnabled) { knownScrollY = null; }
        // The editor has just opened, at its top: bring it to the place being read.
        else if (!wasEnabled && !editorLeads && window.scrollY > 0) { reportTopLine(); }
    }

    function syncFromEditor(line, fraction) {
        if (!scrollSyncEnabled || S.blockLineMap.length === 0) { return; }
        const position = (Number(line) || 0) + (Number(fraction) || 0);
        const entry = lastEntryWhere(function (candidate) { return candidate.start <= position; });
        if (entry === null) { return; }
        const target = function () {
            const box = blockBox(entry);
            return box.top + shareOfLines(entry, position) * box.height;
        };
        // The editor's position replaces any navigation in progress.
        dropNavigation();
        muteScrollSync();
        // 'instant', not the default: a page with scroll-behavior: smooth would
        // animate and feed scroll events back into the sync.
        window.scrollTo({ left: 0, top: Math.max(0, target()), behavior: 'instant' });
        settle(entry.el, function () { return hasPlace(entry.el) ? target() - window.scrollY : 0; });
    }

    Object.assign(P, {
        OffsetMap,
        buildBlockLineMap,
        flash,
        reportLineOf,
        scrollToLine,
        setScrollSyncEnabled,
        syncFromEditor
    });

})();
