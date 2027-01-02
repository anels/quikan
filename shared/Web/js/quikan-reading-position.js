(function () {
    'use strict';

    const P = window.QuikanParts;
    const S = P.state;
    const { blockOfAnchor, captureAnchors, destination, dropNavigation, finishSettle, frontMatterBottom, hasPlace, hostHandler, postToHost, reveal, settle, unfoldAround } = P;

    const SAVE_DELAY = 250;
    let saveTimer = null;
    let cleared = false;

    // The nth of the only anchor of a reader in the front matter above the text. No block has as
    // many nodes. Its ratio is how much of the way to the text the reader has gone.
    const IN_FRONT_MATTER = 1e6;

    // The place in the page as the host stores it: which block, which node in
    // it, and how far into that node the top of the view sat. A ratio, not a
    // pixel count, so a font or window change still lands on the same line.
    function visibleAnchors() {
        const bottom = frontMatterBottom();
        if (window.scrollY > 0 && bottom > 0) {
            return [{ key: '', at: 0, nth: IN_FRONT_MATTER, ratio: window.scrollY / (window.scrollY + bottom) }];
        }
        return captureAnchors().filter(function (anchor) {
            return anchor.key !== undefined;
        }).map(function (anchor) {
            const rect = anchor.node.getBoundingClientRect();
            const ratio = rect.height > 0 ? Math.min(1, Math.max(0, -rect.top / rect.height)) : 0;
            return { key: anchor.key, at: anchor.at, nth: anchor.nth, ratio: ratio };
        });
    }

    function pageRatio() {
        const max = document.documentElement.scrollHeight - window.innerHeight;
        return max > 0 ? window.scrollY / max : 0;
    }

    function save() {
        saveTimer = null;
        // The handler is checked first so a page without a host skips the layout reads.
        const handler = hostHandler('readingPositionSaved');
        if (!handler) { return; }
        handler.postMessage(readingPlace());
    }

    // Where the reader is now, in the form restoreReadingPosition takes.
    function readingPlace() {
        const anchors = visibleAnchors();
        // Remember the top block without persisting its text. Its index can
        // change after an edit or a change of math delimiters.
        if (anchors[0]?.key) { anchors[0].signature = P.digest(anchors[0].key); }
        return { anchors: anchors, ratio: pageRatio() };
    }

    // A document switch can also capture a place, even when no timer is pending.
    function cancelReadingSave() {
        clearTimeout(saveTimer);
        saveTimer = null;
        cleared = true;
    }

    function scheduleSave() {
        // Restoring a layout anchor is not a new reading position. Reader input ends the mute.
        if (cleared && P.scrollSyncMuted()) { return; }
        cleared = false;
        if (saveTimer !== null) { clearTimeout(saveTimer); }
        saveTimer = setTimeout(save, SAVE_DELAY);
    }

    window.addEventListener('scroll', scheduleSave);
    window.addEventListener('pagehide', function () {
        if (saveTimer !== null) { clearTimeout(saveTimer); save(); }
    });

    // Puts the node's top (plus a ratio of its height) at the top of the view,
    // and follows it while blocks around it still have estimated heights.
    function place(node, ratio) {
        const off = function (rect) { return rect.top + ratio * rect.height; };
        window.scrollTo(0, Math.max(0, window.scrollY + off(node.getBoundingClientRect())));
        settle(node, off);
    }

    // The node a saved anchor points at, or null when its block was rebuilt
    // (the content changed, so the key is gone).
    function blockElement(anchor) {
        // A host can persist just the block index for unchanged documents.
        // Cache keys contain document text and may repeat within the page.
        const at = anchor.key === undefined && Number.isInteger(anchor.at) ? anchor.at : blockOfAnchor(anchor);
        const node = S.blockCache.blocks[at]?.nodes[anchor.nth];
        return node && node.nodeType === 1 ? node : null;
    }

    // The last heading on the page at or before y, else the first one if it was in view
    // there, else null: a heading further down would skip text not read yet.
    function headingNear(y) {
        const headings = document.querySelectorAll('#content h1, #content h2, #content h3, #content h4, #content h5, #content h6');
        let best = null;
        for (const heading of headings) {
            if (!hasPlace(heading)) { continue; }
            const top = heading.getBoundingClientRect().top + window.scrollY;
            if (top <= y || (best === null && top < y + window.innerHeight)) { best = heading; }
        }
        return best;
    }

    // Called by the host once after the first render. trusted says the document
    // is unchanged since the anchors were saved, so the blocks still mean the
    // same thing. Returns whether the page was moved.
    function restoreReadingPosition(position) {
        // A page already scrolled (the reader moved, or a fragment jumped) is
        // left alone: the saved place would pull it away.
        if (!position || window.scrollY > 0) { return false; }
        const anchors = Array.isArray(position.anchors) ? position.anchors : [];
        if (position.trusted) {
            for (const anchor of anchors) {
                if (anchor.nth === IN_FRONT_MATTER && frontMatterBottom() > 0) {
                    window.scrollTo(0, anchor.ratio * frontMatterBottom());
                    return true;
                }
                const node = blockElement(anchor);
                if (node && hasPlace(node)) { place(node, anchor.ratio || 0); return true; }
            }
        } else if (anchors[0]?.signature) {
            // A repeated paragraph cannot identify the reader's place on its own.
            const first = anchors[0];
            const matches = S.blockCache.blocks.filter(function (block) {
                return P.digest(block.key) === first.signature;
            });
            const node = matches.length === 1 && matches[0].nodes[first.nth];
            if (node && node.nodeType === 1 && hasPlace(node)) { place(node, first.ratio || 0); return true; }
        }
        // The ratio is all there is to go by, and it may lie in the front matter. It was
        // saved against what can be scrolled, as in pageRatio.
        const y = (position.ratio || 0) * (document.documentElement.scrollHeight - window.innerHeight);
        if (y < frontMatterBottom()) { window.scrollTo(0, y); return y > 0; }
        const heading = headingNear(y);
        if (heading) { place(heading, 0); return true; }
        if (position.ratio > 0) { window.scrollTo(0, y); return true; }
        return false;
    }

    // The place a reader who leaves now comes back to: of a jump still under way, its end.
    function leavingPlace() {
        finishSettle();
        return readingPlace();
    }

    // For a host with Back: the reader jumps to el, where off(rect) is how far it still is
    // from its place, and leaves the place posted. A jump that goes nowhere is none. Opening
    // the <details> around el can move the page, so the place is read before that; a caller
    // that has already opened something passes the one it read.
    function reportJump(el, off, left) {
        const place = left || leavingPlace();
        reveal(el);
        if (Math.abs(destination(el, off) - window.scrollY) >= 1) { postToHost('jumped', place); }
    }

    // Back or Forward to a place on the page already shown. The reader asked, so neither the
    // scroll position nor a jump under way matters. The top is a place too, not a missing one.
    function returnToPlace(position) {
        dropNavigation();
        const left = position.anchors.map(blockElement).find(Boolean);
        if (left) { unfoldAround(left); }
        window.scrollTo(0, 0);
        if (position.ratio > 0 || position.anchors.length > 0) { restoreReadingPosition(position); }
    }

    function takeOutgoingReadingPlace(capture) {
        clearTimeout(saveTimer);
        saveTimer = null;
        const place = capture && !cleared ? leavingPlace() : null;
        cleared = false;
        return place;
    }

    Object.assign(P, {
        cancelReadingSave, leavingPlace, reportJump, restoreReadingPosition, returnToPlace, takeOutgoingReadingPlace
    });

})();
