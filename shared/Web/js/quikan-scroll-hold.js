(function () {
    'use strict';

    const P = window.QuikanParts;
    const S = P.state;
    const { closedDetailsAround, frontMatterBottom, hasPlace, headingJump, unfoldAround } = P;

    let scrollSyncMuteUntil = 0;

    // Programmatic scrolls (the hold, anchor jumps, search hits) must not drag
    // the editor along, so the sync is muted briefly around them.
    function muteScrollSync() {
        scrollSyncMuteUntil = Date.now() + 300;
    }

    function scrollSyncMuted() { return Date.now() < scrollSyncMuteUntil; }

    function notePosition() {
        // Keep the fallback if the search is cleared. Reader input and editor sync clear the target.
        if (S.heldPosition.target && S.heldPosition.target.kind === 'search') { return; }
        S.heldPosition.y = S.heldPosition.seenY = window.scrollY;
        S.heldPosition.anchors = captureAnchors();
    }

    // The browser's own scroll anchoring is off while a position is held: it moves the page as
    // blocks change height, which would then be taken for the reader's scroll.
    function startHold(contentEl) {
        S.heldPosition = { y: null, seenY: window.scrollY, anchors: [], target: null };
        contentEl.style.overflowAnchor = 'none';
    }

    function holdReadingPosition(contentEl) {
        if (S.heldPosition === null) {
            startHold(contentEl);
            notePosition();
        } else if (S.heldPosition.y === null || window.scrollY !== S.heldPosition.seenY) {
            notePosition();
        }
        const height = contentEl.getBoundingClientRect().height;
        const held = parseFloat(contentEl.style.minHeight) || 0;
        contentEl.style.minHeight = Math.max(height, held) + 'px';
    }

    // The first blocks in view, each with its distance from the top of the viewport. Pixel
    // positions do not survive a redraw that changes the heights above them; blocks do. None at
    // the top or in the front matter above the text: that reader stays where the page is.
    function captureAnchors() {
        if (!(window.scrollY > 0) || frontMatterBottom() > 0) { return []; }
        const blocks = document.getElementById('content').children;
        let lo = 0;
        let hi = blocks.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            // A block without a place is where the next one is.
            let at = mid;
            while (at < hi && !hasPlace(blocks[at])) { at += 1; }
            if (at === hi || blocks[at].getBoundingClientRect().bottom > 0) { hi = mid; } else { lo = at + 1; }
        }
        const inView = [];
        for (let i = lo; i < blocks.length && inView.length < 3; i++) {
            if (hasPlace(blocks[i])) { inView.push(blocks[i]); }
        }
        return inView.map(function (node) {
            const anchor = { node: node, offset: node.getBoundingClientRect().top };
            const cached = S.blockCache.blocks;
            for (let i = 0; i < cached.length; i++) {
                const nth = cached[i].nodes.indexOf(node);
                if (nth !== -1) {
                    Object.assign(anchor, { key: cached[i].key, at: i, nth: nth });
                    break;
                }
            }
            return anchor;
        });
    }

    // The index of the block with this anchor's content, nearest to where it was, or -1.
    function blockOfAnchor(anchor) {
        let found = -1;
        S.blockCache.blocks.forEach(function (block, i) {
            if (block.key === anchor.key && (found === -1 || Math.abs(i - anchor.at) < Math.abs(found - anchor.at))) {
                found = i;
            }
        });
        return found;
    }

    // The node itself, or, when a render replaced it, the same block where it is now.
    function anchorElement(anchor) {
        if (anchor.node.isConnected) { return anchor.node; }
        const at = anchor.key === undefined ? -1 : blockOfAnchor(anchor);
        const node = at === -1 ? null : S.blockCache.blocks[at].nodes[anchor.nth];
        return node && node.nodeType === 1 ? node : null;
    }

    // Whether b reads as a after an edit: most of it is unchanged at one end or the other.
    function isEditOf(a, b) {
        if (a.tagName !== b.tagName) { return false; }
        const x = a.textContent;
        const y = b.textContent;
        const shorter = Math.min(x.length, y.length);
        let same = 0;
        while (same < shorter && x[same] === y[same]) { same += 1; }
        let end = 0;
        while (end < shorter - same && x[x.length - 1 - end] === y[y.length - 1 - end]) { end += 1; }
        return shorter > 0 && same + end >= shorter / 2;
    }

    // The block at the top of the view changed itself: the block now in its place, counted
    // from an unchanged neighbour if there is one.
    function editedAnchor(anchors) {
        const top = anchors[0];
        if (top.at === undefined) { return null; }
        const places = [top.at];
        for (const anchor of anchors.slice(1)) {
            const at = blockOfAnchor(anchor);
            if (at !== -1) { places.unshift(top.at + at - anchor.at); break; }
        }
        for (const at of places) {
            const node = S.blockCache.blocks[at] && S.blockCache.blocks[at].nodes[top.nth];
            if (node && node.nodeType === 1 && isEditOf(top.node, node)) { return node; }
        }
        return null;
    }

    // Whether blocks were added or removed before the anchors, going by the first of them
    // that is still the same.
    function anchorsShifted(anchors) {
        for (const anchor of anchors) {
            const at = blockOfAnchor(anchor);
            if (at !== -1) { return at !== anchor.at; }
        }
        return false;
    }

    // Puts the block that was at the top of the view back where it was, or else one of
    // the blocks under it. False if none of them is in the page.
    function restoreAnchors(anchors) {
        for (let i = 0; i < anchors.length; i++) {
            const anchor = anchors[i];
            const el = anchorElement(anchor) || (i === 0 ? editedAnchor(anchors) : null);
            if (!el || !hasPlace(el)) { continue; }
            const off = function (rect) { return rect.top - anchor.offset; };
            scrollInstantly(window.scrollY + off(el.getBoundingClientRect()));
            settle(el, off);
            return true;
        }
        return false;
    }

    // Runs a change of fonts or widths and keeps the block being read in place. The part of a
    // long block that is above the view grows with it.
    function keepPlaceThrough(change) {
        finishSettle();
        const anchors = captureAnchors();
        const height = function () { return anchors[0].node.getBoundingClientRect().height; };
        const before = anchors.length > 0 && anchors[0].offset < 0 ? height() : 0;
        change();
        if (before > 0) { anchors[0].offset *= height() / before; }
        restoreAnchors(anchors);
    }

    // Whether each <details> had the open attribute when it was rendered.
    const renderedOpen = new WeakMap();

    // A rebuilt <details> stays open, or closed, as the reader left the one it replaces:
    // the one with the same text, or else the same summary, in document order. An edited open
    // attribute wins.
    function keepDetailsState(removed, added) {
        const detailsIn = function (nodes) {
            const all = [];
            for (const node of nodes) {
                if (node.nodeType !== 1) { continue; }
                if (node.matches('details')) { all.push(node); }
                all.push(...node.querySelectorAll('details'));
            }
            return all;
        };
        const before = detailsIn(removed);
        const title = function (details) {
            const summary = details.querySelector('summary');
            return summary ? summary.textContent : '';
        };
        const after = detailsIn(added);
        for (const now of after) { renderedOpen.set(now, now.open); }
        const pair = function (unpaired, text) {
            return unpaired.filter(function (now) {
                const i = before.findIndex(function (old) { return text(old) === text(now); });
                if (i === -1) { return true; }
                const old = before.splice(i, 1)[0];
                if (renderedOpen.get(old) === now.open) { now.open = old.open; }
                return false;
            });
        };
        pair(pair(after, function (details) { return title(details) + '\u0000' + details.textContent; }), title);
    }

    // Blocks off screen are not laid out (content-visibility), so a scroll goes by estimated
    // heights and the destination moves as the blocks around it come into view. settle()
    // follows it until it stays: off(rect) is how far the element still is from its place.
    let settleRun = 0;
    // The element and its off() while one is followed.
    let settling = null;
    const SETTLE_QUIET_FRAMES = 4;
    const SETTLE_MAX_FRAMES = 300;
    const OFF_START = function (rect) { return rect.top; };
    const OFF_CENTER = function (rect) { return rect.top + rect.height / 2 - window.innerHeight / 2; };

    function cancelSettle() {
        settleRun += 1;
        settling = null;
    }

    // Where the page ends once el is in its place: near its end it cannot scroll that far.
    function destination(el, off) {
        const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        return Math.min(max, Math.max(0, window.scrollY + off(el.getBoundingClientRect())));
    }

    // Goes at once to where a jump still under way was heading.
    function finishSettle() {
        const target = settling;
        cancelSettle();
        if (target === null || !target.el.isConnected) { return; }
        const to = destination(target.el, target.off);
        if (Math.abs(to - window.scrollY) >= 1) { scrollInstantly(to); }
    }

    function settle(el, off) {
        const run = ++settleRun;
        settling = { el: el, off: off };
        let lastY = null;
        let lastOff = null;
        let quiet = 0;
        let frames = 0;
        const step = function () {
            if (run !== settleRun) { return; }
            if (!el.isConnected || ++frames > SETTLE_MAX_FRAMES) { settling = null; return; }
            // A smooth scroll can take longer than the mute that began it.
            muteScrollSync();
            const y = window.scrollY;
            const distance = off(el.getBoundingClientRect());
            // A smooth scroll still under way is left to finish.
            quiet = y === lastY && distance === lastOff ? quiet + 1 : 0;
            lastY = y;
            lastOff = distance;
            if (quiet >= SETTLE_QUIET_FRAMES) {
                const to = destination(el, off);
                if (Math.abs(to - y) < 1) { settling = null; return; }
                scrollInstantly(to);
                quiet = 0;
            }
            window.requestAnimationFrame(step);
        };
        window.requestAnimationFrame(step);
    }

    function scrollInstantly(top) {
        muteScrollSync();
        window.scrollTo({ left: window.scrollX, top: top, behavior: 'instant' });
    }

    // Forgets any navigation still in progress: its settling, its heading and its held target.
    function dropNavigation() {
        cancelSettle();
        headingJump(null);
        if (S.heldPosition !== null) { S.heldPosition.target = null; }
    }

    // Input that scrolls: the reader has taken over from any navigation still in progress.
    const SCROLL_KEYS = ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ', 'Tab'];
    function readerTookOver(event) {
        // Alt with an arrow asks for the next heading.
        if (event.type === 'keydown' && (event.altKey || SCROLL_KEYS.indexOf(event.key) === -1)) { return; }
        // The side buttons of a mouse go back and forward. They do not scroll.
        if (event.type === 'mousedown' && event.button > 2) { return; }
        dropNavigation();
        scrollSyncMuteUntil = 0;
    }
    ['wheel', 'touchstart', 'mousedown', 'keydown'].forEach(function (type) {
        window.addEventListener(type, readerTookOver, { capture: true, passive: true });
    });
    window.addEventListener('scroll', function () {
        if (S.heldPosition !== null && window.scrollY !== S.heldPosition.seenY) { notePosition(); }
    });

    // Called by a navigation that has just scrolled. resolve() returns the element to end on.
    // kind is 'search' for a search hit, which a later search can re-point (see Quikan.search).
    function retargetReadingPosition(resolve, block, kind) {
        headingJump(block === 'start' ? resolve() : null);
        if (S.heldPosition !== null) {
            S.heldPosition.target = { resolve: resolve, block: block, kind: kind || 'element' };
        }
    }

    // A smooth scroll that puts el at the start or center of the view (block), followed until
    // it settles, then kept as the place to end on. resolve() finds the element again after a
    // redraw. A search hit and a fragment link scroll their own way and do not use this.
    function navigateTo(el, block, resolve) {
        muteScrollSync();
        el.scrollIntoView({ behavior: 'smooth', block: block });
        settle(el, block === 'center' ? OFF_CENTER : OFF_START);
        retargetReadingPosition(resolve, block);
    }

    function releaseWhenDrawn(contentEl) {
        if (S.pendingRenders === 0 && S.diagramsRun === null) { releaseReadingPosition(contentEl); }
    }

    function releaseReadingPosition(contentEl) {
        if (S.heldPosition === null) { return; }
        // A scroll whose event has not arrived yet; read before the page can shrink.
        if (window.scrollY !== S.heldPosition.seenY && S.heldPosition.y !== null) { notePosition(); }
        const position = S.heldPosition;
        S.heldPosition = null;
        contentEl.style.minHeight = '';
        contentEl.style.overflowAnchor = '';
        const el = position.target ? position.target.resolve() : null;
        if (el !== null && el.isConnected) {
            muteScrollSync();
            el.scrollIntoView({ block: position.target.block, inline: 'nearest', behavior: 'instant' });
            settle(el, position.target.block === 'center' ? OFF_CENTER : OFF_START);
            return;
        }
        // A first draw of diagrams has no position to go back to, unless the reader has moved.
        if (!restoreAnchors(position.anchors) && position.y !== null) {
            scrollInstantly(position.y);
        }
    }

    // The document's element with this id, or else its <a> with this name. Looked up inside
    // #content: a heading "## Content" or "## Theme CSS" would otherwise find the page's own element.
    function contentElementById(id) {
        const content = document.getElementById('content');
        const value = '"' + CSS.escape(id) + '"';
        return content.querySelector('[id=' + value + ']') || content.querySelector('a[name=' + value + ']');
    }

    // A place inside a closed <details> or a folded section has none on the page.
    function reveal(el) {
        unfoldAround(el);
        closedDetailsAround(el).forEach(function (details) { details.open = true; });
    }

    // The element an in-page link goes to, as WebKit resolves it: the id or name as written, then
    // percent-decoded; "#" and "#top" go to the top of the page. Null if nothing matches.
    function fragmentTarget(fragment) {
        let el = fragment ? contentElementById(fragment) : null;
        if (!el && fragment) {
            try {
                el = contentElementById(decodeURIComponent(fragment));
            } catch (e) {
                el = null; // malformed escape: WebKit finds nothing either
            }
        }
        if (el) { return el; }
        if (fragment === '' || fragment.toLowerCase() === 'top') { return document.documentElement; }
        return null;
    }

    Object.assign(P, {
        OFF_CENTER,
        OFF_START,
        anchorsShifted,
        blockOfAnchor,
        cancelSettle,
        captureAnchors,
        contentElementById,
        destination,
        dropNavigation,
        finishSettle,
        fragmentTarget,
        holdReadingPosition,
        keepPlaceThrough,
        keepDetailsState,
        muteScrollSync,
        navigateTo,
        notePosition,
        releaseWhenDrawn,
        restoreAnchors,
        retargetReadingPosition,
        reveal,
        scrollSyncMuted,
        settle,
        startHold
    });

})();
