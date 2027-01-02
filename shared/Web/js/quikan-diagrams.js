(function () {
    'use strict';

    const P = window.QuikanParts;
    const S = P.state;
    const { loadScript, notePosition, refreshSearch, releaseWhenDrawn, startHold, uiText } = P;

    // Mermaid (5.5 MB) loads on demand, for the first document with a diagram.
    let mermaidLoading = null;

    // The library, or null while it is not loaded. Not `typeof mermaid`: a heading "## Mermaid"
    // has id="mermaid", which makes window.mermaid that element.
    function mermaidLibrary() {
        const library = window.mermaid;
        return library && typeof library.run === 'function' ? library : null;
    }

    // Applies the current theme. Called once Mermaid has loaded, and again on a theme change.
    function configureMermaid() {
        mermaid.initialize({
            startOnLoad: false,
            theme: S.mermaidThemeIsDark ? 'dark' : 'default',
            securityLevel: 'strict',
            // Its error picture would take the place of our error block.
            suppressErrorRendering: true
        });
    }

    function ensureMermaid() {
        if (mermaidLibrary()) { return Promise.resolve(); }
        if (!mermaidLoading) {
            mermaidLoading = loadScript('mermaid.min.js').then(function () {
                try {
                    configureMermaid();
                } catch (e) {
                    console.warn('Mermaid init error:', e);
                }
            }, function (e) {
                mermaidLoading = null;
                throw e;
            });
        }
        return mermaidLoading;
    }

    // Source of each diagram as it was before Mermaid drew it. A failed render
    // can wipe the node, and the error block shows the source back.
    const mermaidSources = new WeakMap();

    const isUndrawn = function (el) { return el.getAttribute('data-processed') !== 'true'; };

    // A diagram that loads a picture which never arrives would otherwise hold the reading
    // position, the next diagrams and the print queue for good.
    const DRAW_STALL_SECONDS = 10;
    // For the rest of a page where one has stalled. The Windows export waits 30 seconds in all,
    // so a page has only so many; what is left then stays as source.
    const NEXT_STALL_SECONDS = 2;
    const MAX_STALLS = 5;

    // Resolves to true once no diagram of these has been started for that long, or for a second
    // when their page is gone.
    function stalled(targets, seconds) {
        return new Promise(function (resolve) {
            let undrawn = -1;
            let quiet = 0;
            const check = function () {
                const now = targets.filter(isUndrawn).length;
                quiet = now === undrawn ? quiet + 1 : 0;
                undrawn = now;
                if (quiet >= (targets.some(function (el) { return el.isConnected; }) ? seconds : 1)) {
                    resolve(true);
                } else {
                    setTimeout(check, 1000);
                }
            };
            check();
        });
    }

    // Built with textContent, never innerHTML: the message comes from the
    // library and the source from the document.
    function showMermaidError(el, error) {
        const source = mermaidSources.get(el) || '';
        const message = error ? String(error.message ? error.message : error) : '';
        el.textContent = '';
        el.classList.add('mermaid-error');
        // Mermaid would retry this block on every re-render; the error is shown
        // instead, and editing the block rebuilds it as a new node anyway.
        el.setAttribute('data-processed', 'true');
        const title = document.createElement('p');
        title.className = 'mermaid-error-title';
        title.textContent = uiText('mermaidError');
        el.append(title);
        if (message) {
            const detail = document.createElement('pre');
            detail.className = 'mermaid-error-detail';
            detail.textContent = message;
            el.append(detail);
        }
        if (source) {
            const code = document.createElement('pre');
            code.className = 'mermaid-error-source';
            code.textContent = source;
            el.append(code);
        }
    }

    // The newest run, of whichever page. They all share the library's queue, so each waits for the last.
    let latestRun = null;

    // Draws the page's new diagrams and keeps the reading position until they are in. earlierRun
    // is the draw the last render left under way (or null).
    function drawDiagrams(contentEl, earlierRun, stalls = 0) {
        // Without diagrams the page has its final height and the hold ends on the way out.
        // Reused diagrams carry data-processed, so only undrawn ones need work.
        const targets = Array.prototype.filter.call(contentEl.querySelectorAll('.mermaid'), isUndrawn);
        if (targets.length === 0 && !(earlierRun && contentEl.querySelector('.mermaid'))) { return; }
        // The text is already on screen; the library loads and draws behind it.
        // A navigation made meanwhile is repeated once the diagrams have moved
        // the page. With no earlier position to keep, y stays null.
        if (S.heldPosition === null) {
            startHold(contentEl);
            if (window.scrollY > 0) { notePosition(); }
        }
        // Diagrams render asynchronously, so search again once they are drawn,
        // their text included. Re-count before restoring the position, so a
        // search in progress lands back on the highlighted match.
        const diagramsDone = function () {
            if (S.diagramsRun === run) { S.diagramsRun = null; }
            refreshSearch();
            releaseWhenDrawn(contentEl);
        };
        const run = Promise.resolve(latestRun).then(ensureMermaid).then(function () {
            const current = targets.filter(function (el) { return el.isConnected && isUndrawn(el); });
            if (current.length === 0) { return undefined; }
            current.forEach(function (el) { mermaidSources.set(el, el.textContent); });
            // Mermaid measures what it draws, and a folded section has no boxes. The reader can
            // fold one that is being drawn, so every block gets the class.
            const measured = current.map(function (el) { return el.closest('#content > *'); });
            measured.forEach(function (block) { block.classList.add('quikan-measured'); });
            let gaveUp = false;
            // One at a time, so that a run given up takes no diagram the next one is to draw.
            const drawing = (async function () {
                // Only the first failed block shows the message.
                let reported = false;
                for (const el of current) {
                    if (gaveUp) { return; }
                    if (!el.isConnected || !isUndrawn(el)) { continue; }
                    try {
                        await mermaid.run({ nodes: [el] });
                    } catch (e) {
                        console.warn('Mermaid render error:', e);
                        if (el.isConnected) {
                            showMermaidError(el, reported ? null : e);
                            reported = true;
                        }
                    }
                }
            })();
            return Promise.race([drawing, stalled(current, stalls === 0 ? DRAW_STALL_SECONDS : NEXT_STALL_SECONDS)]).then(function (isStalled) {
                measured.forEach(function (block) { block.classList.remove('quikan-measured'); });
                if (!isStalled) { return; }
                gaveUp = true;
                // Mermaid draws everything in one queue, which now waits with the stalled diagram.
                // A fresh copy of the library has its own.
                mermaidLoading = null;
                window.mermaid = null;
                if (S.diagramsRun === run && stalls + 1 < MAX_STALLS) {
                    S.diagramsRun = null;
                    drawDiagrams(contentEl, null, stalls + 1);
                }
            });
        }).then(diagramsDone, function (e) {
            // The library itself did not load; the source stays as text.
            console.warn('Mermaid render error:', e);
            diagramsDone();
        });
        S.diagramsRun = run;
        latestRun = run;
    }

    Object.assign(P, {
        configureMermaid,
        drawDiagrams,
        mermaidLibrary
    });

})();
