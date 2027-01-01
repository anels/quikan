// Tells the host which headings the page has and which one is being read.

(function () {
    'use strict';

    const P = window.QuikanParts;
    const { countLeading, foldedBlockOf, postToHost } = P;

    let allHeadings = [];
    let outline = [];
    let current = null;
    let jump = null;
    let frame = 0;

    function reportHeading(anchor) {
        if (current === anchor) { return; }
        current = anchor;
        postToHost('currentHeadingChanged', anchor);
    }

    // The closed <details> that hide el. One does not hide what is in its own summary.
    function closedDetailsAround(el) {
        const closed = [];
        for (let d = el.closest('details'); d; d = d.parentElement.closest('details')) {
            const summary = d.querySelector(':scope > summary');
            if (!d.open && !(summary && summary.contains(el))) { closed.push(d); }
        }
        return closed;
    }

    // Whether el has a place on the page. What is not displayed measures as zero, which reads as
    // the top of the page, and Chromium measures what a closed <details> hides as if it showed.
    function hasPlace(el) {
        return el.getClientRects().length > 0
            && closedDetailsAround(el).every(function (details) { return details === el; });
    }

    // Every heading a jump can go to: the outline's and those written as HTML with an id.
    function pageHeadings() {
        return Array.from(document.querySelectorAll('#content :is(h1,h2,h3,h4,h5,h6)[id]'));
    }

    // The heading an outline entry names. Another element of the document can have the same id.
    function outlineHeading(anchor) {
        return allHeadings.find(function (el) { return el.id === anchor; }) || null;
    }

    const visibleHeadings = function () {
        return allHeadings.filter(function (el) { return foldedBlockOf(el) === null && closedDetailsAround(el).length === 0; });
    };

    // A centred search hit may belong to a section below the reading line.
    function sectionOf(mark) {
        const before = countLeading(allHeadings.length, function (i) {
            return allHeadings[i].compareDocumentPosition(mark) & Node.DOCUMENT_POSITION_FOLLOWING;
        });
        return allHeadings[before - 1]?.id;
    }

    // Several headings can share the same final scroll position near the end.
    function headingJump(el) {
        const previous = jump;
        // Its <details> may have been opened just now; the toggle event comes later.
        if (el && !outline.includes(el)) { outline = visibleHeadings(); }
        jump = el;
        if (outline.includes(el)) { reportHeading(el.id); }
        // At the scroll limit a new target may not produce a scroll event.
        else if (previous) { scheduleHeading(); }
    }

    // The element last navigated to, until the reader scrolls away.
    function jumpedHeading() { return jump; }

    function scheduleHeading() {
        if (frame) { return; }
        frame = requestAnimationFrame(function () {
            frame = 0;
            if (!outline.length) { reportHeading(''); return; }
            const atEnd = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 1;
            if (atEnd && outline.includes(jump) && jump.getBoundingClientRect().top >= -1) {
                reportHeading(jump.id);
                return;
            }
            if (atEnd && window.scrollY > 0) {
                reportHeading(outline[outline.length - 1].id);
                return;
            }
            // Find the last heading above the reading line without measuring every section.
            const above = countLeading(outline.length, function (i) { return outline[i].getBoundingClientRect().top <= 24; });
            reportHeading(outline[Math.max(0, above - 1)].id);
        });
    }

    window.addEventListener('scroll', scheduleHeading, { passive: true });
    window.addEventListener('resize', scheduleHeading);
    function updateOutline() {
        outline = visibleHeadings();
        if (jump && !jump.isConnected) {
            jump = outlineHeading(jump.id) || pageHeadings().find(el => el.id === jump.id) || null;
        }
        scheduleHeading();
    }

    document.addEventListener('toggle', function (event) {
        if (event.target instanceof HTMLDetailsElement) { updateOutline(); }
    }, true);

    document.addEventListener('quikan-folds-changed', updateOutline);

    function notifyHeadings(headings) {
        const byAnchor = new Map(headings.map(h => [h.anchor, h]));
        // A heading written as HTML can have the id of one in the outline.
        const own = new Map();
        for (const el of pageHeadings().filter(el => byAnchor.has(el.id))) {
            const heading = byAnchor.get(el.id);
            const isOwn = el.tagName === 'H' + heading.level && el.textContent.trim() === heading.title.trim();
            if (!own.has(el.id) || (isOwn && !own.get(el.id).isOwn)) { own.set(el.id, { el: el, isOwn: isOwn }); }
        }
        allHeadings = pageHeadings().filter(el => own.get(el.id)?.el === el);
        current = null;
        updateOutline();
        postToHost('headingsExtracted', headings);
    }

    Object.assign(P, {
        closedDetailsAround,
        hasPlace,
        headingJump,
        jumpedHeading,
        notifyHeadings,
        outlineHeading,
        pageHeadings,
        sectionOf
    });

})();
