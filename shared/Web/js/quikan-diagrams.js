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

    const isUndrawn = function (el) { return el.getAttribute('data-processed') !== 'true'; };

    // Draws the page's new diagrams after earlierRun, the draw the last render left under
    // way (or null), and keeps the reading position until they are in.
    function drawDiagrams(contentEl, earlierRun) {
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
        const run = Promise.resolve(earlierRun).then(ensureMermaid).then(function () {
            const current = targets.filter(function (el) { return el.isConnected && isUndrawn(el); });
            if (current.length === 0) { return undefined; }
            current.forEach(function (el) { mermaidSources.set(el, el.textContent); });
            // Mermaid measures what it draws, and a folded section has no boxes. The reader can
            // fold one that is being drawn, so every block gets the class.
            const measured = current.map(function (el) { return el.closest('#content > *'); });
            measured.forEach(function (block) { block.classList.add('quikan-measured'); });
            return mermaid.run({ nodes: current }).catch(function (e) {
                // Mermaid marks a node processed before drawing it, leaves no
                // svg when one fails (suppressErrorRendering), draws the rest,
                // and throws the first error at the end. So the failed ones are
                // exactly the nodes still without an svg.
                console.warn('Mermaid render error:', e);
                // Only the first failed block can show the message.
                let reported = false;
                current.forEach(function (el) {
                    if (el.isConnected && !el.querySelector('svg')) {
                        showMermaidError(el, reported ? null : e);
                        reported = true;
                    }
                });
            }).then(function () {
                measured.forEach(function (block) { block.classList.remove('quikan-measured'); });
            });
        }).then(diagramsDone, function (e) {
            // The library itself did not load; the source stays as text.
            console.warn('Mermaid render error:', e);
            diagramsDone();
        });
        S.diagramsRun = run;
    }

    Object.assign(P, {
        configureMermaid,
        drawDiagrams,
        mermaidLibrary
    });

})();
