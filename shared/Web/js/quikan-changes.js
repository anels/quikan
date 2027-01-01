// Marks what changed since the last read. The host sends the text as it was last read and the
// text on disk; the page can be ahead of both while the reader types, and typed text gets no mark.

(function () {
    'use strict';

    const P = window.QuikanParts;
    const S = P.state;
    const { hasPlace, jumpedHeading, navigateTo, postToHost, uiText } = P;

    // shortcut: past this many different lines, all lines between the common ends count as
    // changed; compare section by section if long rewritten files need better marks.
    const MAX_DIFFERENCES = 2000;
    const LOOK_DELAY = 300;
    // The start of a definition or a comment, which shows nothing where it stands.
    const DRAWS_NOTHING = /^ {0,3}(?:\*?\[[^\]]+\]:|<!--)/;

    // { id, before: text, disk: lines, changed: [], removed: [], frontLines, homes, needed }.
    // `changed` and `removed` go by line of the text on disk; `removed` has what is gone above it:
    // { name, here, from, drew }, or null. `here` is where the text last read goes on, `from` the
    // first of the changed lines in between, and `drew` tells whether the lines gone showed.
    // `homes` and `needed` come from the first render: the block of each line, and all keys.
    let changes = null;
    let drawn = null; // the text the page shows, or null while none is drawn
    let inSight = true; // false while the host covers the page
    let marked = []; // { els, keys, whole }, in page order
    let stops = []; // the elements of each run of marked blocks
    let seen = new Set(); // keys: a changed line's number on disk, or the name of a removal
    let reported = false;
    let lookTimer = null;

    // The lines that hold text, and where in the source each one is.
    function linesOf(text) {
        const texts = [];
        const at = [];
        text.replace(/\r\n?/g, '\n').split('\n').forEach(function (line, i) {
            const kept = line.trimEnd();
            if (kept !== '') { texts.push(kept); at.push(i); }
        });
        return { texts: texts, at: at };
    }

    // For each line of b its line in a, or -1: the shortest edit script, after Myers.
    function matchLines(a, b) {
        const match = new Int32Array(b.length).fill(-1);
        let start = 0;
        while (start < a.length && start < b.length && a[start] === b[start]) { match[start] = start; start += 1; }
        let aEnd = a.length;
        let bEnd = b.length;
        while (aEnd > start && bEnd > start && a[aEnd - 1] === b[bEnd - 1]) { aEnd -= 1; bEnd -= 1; match[bEnd] = aEnd; }
        const n = aEnd - start;
        const m = bEnd - start;
        if (n === 0 || m === 0) { return match; }

        // reach[middle + k] is how far into a the best path on diagonal k has come.
        const limit = Math.min(n + m, MAX_DIFFERENCES);
        const middle = limit + 1;
        const reach = new Int32Array(2 * limit + 3);
        const rounds = [];
        const cameDown = function (at, k, d) { return k === -d || (k !== d && at(k - 1) < at(k + 1)); };
        const now = function (k) { return reach[middle + k]; };
        let found = false;
        for (let d = 0; d <= limit && !found; d++) {
            rounds.push(reach.slice(middle - d, middle + d + 1));
            for (let k = -d; k <= d && !found; k += 2) {
                let x = cameDown(now, k, d) ? now(k + 1) : now(k - 1) + 1;
                while (x < n && x - k < m && a[start + x] === b[start + x - k]) { x += 1; }
                reach[middle + k] = x;
                found = x >= n && x - k >= m;
            }
        }
        if (!found) { return match; }
        let x = n;
        let y = m;
        for (let d = rounds.length - 1; d >= 0; d--) {
            const at = function (k) { return rounds[d][k + d]; };
            const k = x - y;
            const from = d === 0 ? 0 : cameDown(at, k, d) ? k + 1 : k - 1;
            const fromX = d === 0 ? 0 : at(from);
            while (x > fromX && y > fromX - from) { x -= 1; y -= 1; match[start + y] = start + x; }
            x = fromX;
            y = fromX - from;
        }
        return match;
    }

    // { id, before, after }: the text last read and the one on disk, or null. The host sends it
    // after the content it belongs to, and gets the id back once every change was on screen.
    function setChanges(next) {
        const old = changes;
        // What was seen stays seen when the file is written again, but not against another text.
        const goesOn = next && old && old.before === next.before;
        if (!goesOn) { seen = new Set(); }
        reported = false;
        changes = null;
        if (next) {
            const before = linesOf(next.before).texts;
            const disk = linesOf(next.after).texts;
            const match = matchLines(before, disk);
            const removed = [];
            let above = -1;
            let from = 0;
            // One more than there are lines: text can be gone from the end.
            for (let i = 0; i <= disk.length; i++) {
                const here = i === disk.length ? before.length : match[i];
                if (here < 0) { removed.push(null); continue; }
                removed.push(here - above === 1 ? null : {
                    name: above + ':' + here, here: here, from: from,
                    drew: before.slice(above + 1, here).some(function (text) { return !DRAWS_NOTHING.test(text); })
                });
                above = here;
                from = i + 1;
            }
            const front = P.frontMatterOf(next.before.replace(/\r\n?/g, '\n'));
            if (goesOn) {
                const names = Array.from(seen).filter(function (key) { return typeof key === 'string'; });
                const moved = Array.from(matchLines(old.disk, disk), function (was, i) { return seen.has(was) ? i : ''; });
                seen = new Set(names.concat(moved));
            }
            changes = {
                id: next.id, before: next.before, disk: disk,
                changed: Array.from(match, function (at) { return at < 0; }), removed: removed,
                frontLines: front ? linesOf(front.raw).texts.length : 0, homes: null, needed: []
            };
        }
        clearMarks();
        // A render under way ends by marking its own blocks.
        if (drawn !== null) { markChanges(drawn); }
    }

    // Reused blocks keep their nodes from one render to the next, and with them old marks.
    function clearMarks() {
        for (const el of marked.flatMap(function (mark) { return mark.els; })) {
            el.classList.remove('quikan-changed', 'quikan-removed-above', 'quikan-removed-below');
            el.removeAttribute('aria-description');
        }
        marked = [];
        stops = [];
    }

    function markChanges(markdown) {
        drawn = markdown;
        clearMarks();
        if (changes === null) { return; }
        const page = linesOf(markdown);
        const toDisk = matchLines(changes.disk, page.texts);
        const isChanged = function (i) { return toDisk[i] >= 0 && changes.changed[toDisk[i]]; };
        const lastLine = page.texts.length - 1;
        const hidden = S.frontMatterShown ? null : P.frontMatterOf(markdown);
        const textStart = hidden ? hidden.raw.split('\n').length - 1 : 0;
        const frontLines = S.frontMatterShown ? 0 : changes.frontLines;
        const holders = new Map(); // for each changed line in a block, the keys of that block
        // The keys of the changed block beside what is gone above a line on disk. The line of that
        // block marks the place, and it has to be seen for both.
        const holderOf = function (gone, at) {
            let i = at - 1;
            while (i >= gone.from && !holders.has(i)) { i -= 1; }
            return i >= gone.from ? holders.get(i) : null;
        };
        // The name of what is gone above a line on disk, or '' where that gets no mark of its own.
        const goneAbove = function (at) {
            const gone = changes.removed[at];
            if (!gone || gone.here <= frontLines || holderOf(gone, at)) { return ''; }
            return gone.from === at || gone.drew ? gone.name : '';
        };
        const removedAbove = function (i) { return toDisk[i] >= 0 ? goneAbove(toDisk[i]) : ''; };
        const isToTheEnd = lastLine >= 0 && toDisk[lastLine] === changes.disk.length - 1;
        const homes = changes.homes || new Int32Array(changes.disk.length).fill(-1);
        // Text gone from above lines i to end that draw nothing, such as definitions.
        const removedBetween = function (i, end) {
            const names = [];
            for (; i < end; i++) { if (page.at[i] >= textStart) { names.push(removedAbove(i)); } }
            return names;
        };

        // An entry for each element, and those of one block share its lines.
        const blocks = S.blockLineMap.filter(function (entry, i, all) { return i === 0 || all[i - 1].block !== entry.block; });
        // With no surviving block the content area itself carries the deletion.
        if (blocks.length === 0 && changes.disk.length === 0 && page.texts.length === 0
            && changes.removed[0]?.drew && goneAbove(0)) {
            const content = document.getElementById('content');
            content.classList.add('quikan-removed-above');
            content.setAttribute('aria-description', uiText('removedText'));
            marked.push({ els: [content], keys: [goneAbove(0)], whole: true });
            stops.push([content]);
        }
        let line = 0;
        let previous = -2;
        blocks.forEach(function (entry, at) {
            const between = line;
            while (line <= lastLine && page.at[line] < entry.start) { line += 1; }
            const first = line;
            while (line <= lastLine && page.at[line] <= entry.end) { line += 1; }
            if (first === line) { return; }
            const keys = [];
            const places = new Set();
            for (let i = first; i < line; i++) {
                if (toDisk[i] < 0) { continue; }
                if (changes.homes === null) { homes[toDisk[i]] = at; }
                places.add(homes[toDisk[i]]);
                const gone = i > first ? removedAbove(i) : '';
                if (gone !== '') { keys.push(gone); }
                if (isChanged(i)) { keys.push(toDisk[i]); holders.set(toDisk[i], keys); }
            }
            const isKey = function (key) { return key !== ''; };
            const changed = keys.length > 0;
            const above = removedBetween(between, first).concat(removedAbove(first)).filter(isKey);
            const below = at < blocks.length - 1 ? [] : removedBetween(line, lastLine + 1)
                .concat(isToTheEnd ? goneAbove(changes.disk.length) : '').filter(isKey);
            if (!changed && above.length === 0 && below.length === 0) { return; }

            const els = entry.block;
            if (changed) { els.forEach(function (el) { el.classList.add('quikan-changed'); }); }
            if (above.length > 0) { els[0].classList.add('quikan-removed-above'); }
            if (below.length > 0) { els[els.length - 1].classList.add('quikan-removed-below'); }
            // A coloured line says nothing to a screen reader.
            els[0].setAttribute('aria-description', uiText(changed ? 'changedBlock' : 'removedText'));
            keys.push(...above, ...below);
            // An open fence or tag the reader types takes in lines far below, which are not seen.
            marked.push({ els: els, keys: keys, whole: places.size < 2 });
            if (previous !== at - 1) { stops.push([]); }
            stops[stops.length - 1].push(...els);
            previous = at;
        });
        changes.removed.forEach(function (gone, at) {
            const keys = gone && holderOf(gone, at);
            if (keys) { keys.push(gone.name); }
        });
        if (changes.homes === null) {
            changes.homes = homes;
            changes.needed = marked.flatMap(function (mark) { return mark.keys; });
        }
        scheduleLook();
    }

    // Only what is on screen when the reader pauses, or every so often while the page moves.
    function scheduleLook() {
        if (changes === null || reported || lookTimer !== null) { return; }
        lookTimer = setTimeout(look, LOOK_DELAY);
    }

    function look() {
        lookTimer = null;
        // The render under way looks again when it ends, and so does showing the window.
        if (changes === null || reported || document.hidden || !inSight || drawn === null) { return; }
        const areSeen = function (keys) { return keys.every(function (key) { return seen.has(key); }); };
        for (const mark of marked) {
            if (mark.whole && !areSeen(mark.keys) && (mark.els.some(isOnScreen) || mark.els.every(isNeverShown))) { mark.keys.forEach(function (key) { seen.add(key); }); }
        }
        if (areSeen(changes.needed)) {
            reported = true;
            postToHost('changesSeen', { id: changes.id });
        }
    }

    // The host can cover the page without hiding it, which nothing here can tell.
    function setInSight(value) {
        inSight = value;
        scheduleLook();
    }

    // A render that fails leaves no text that could count as seen.
    function forgetDrawn() {
        drawn = null;
    }

    // HTML can hide itself, and nothing the reader does brings it on screen.
    function isNeverShown(el) {
        return el.getClientRects().length === 0 && !el.closest('.quikan-folded, details:not([open])');
    }

    function isOnScreen(el) {
        if (!hasPlace(el)) { return false; }
        const rect = el.getBoundingClientRect();
        return rect.bottom > 0 && rect.top < window.innerHeight;
    }

    // A click can open a folded section or a <details>.
    ['scroll', 'resize', 'click'].forEach(function (type) { window.addEventListener(type, scheduleLook, { passive: true }); });
    document.addEventListener('visibilitychange', scheduleLook);

    // The browser puts the look of what it copies into the clipboard, right after this event.
    document.addEventListener('copy', function () {
        if (marked.length === 0) { return; }
        clearMarks();
        setTimeout(function () { if (changes !== null && drawn !== null) { markChanges(drawn); } }, 0);
    });

    // How far down a change is. One in a folded section counts as right below what shows before it.
    function topOf(el) {
        if (hasPlace(el)) { return el.getBoundingClientRect().top; }
        let shown = el.previousElementSibling;
        while (shown && !hasPlace(shown)) { shown = shown.previousElementSibling; }
        return shown ? shown.getBoundingClientRect().bottom : 0;
    }

    // The element below (dir 1) or above (dir -1) the one just navigated to, which near the end of
    // the page may not be at the top, or else the viewport's top.
    function nextStop(els, dir) {
        const from = els.indexOf(jumpedHeading());
        if (from !== -1) { return els[from + dir]; }
        return dir > 0 ? els.find(function (el) { return topOf(el) > 1; }) : els.findLast(function (el) { return topOf(el) < -1; });
    }

    function goToChange(dir) {
        const starts = stops.map(function (els) { return els.find(function (el) { return !isNeverShown(el); }); }).filter(Boolean);
        const target = nextStop(starts, dir);
        if (!target) { return; }
        P.reportJump(target, P.OFF_START);
        navigateTo(target, 'start', function () { return target; });
    }

    Object.assign(P, {
        forgetDrawn,
        goToChange,
        markChanges,
        nextStop,
        setChanges,
        setInSight
    });

})();
