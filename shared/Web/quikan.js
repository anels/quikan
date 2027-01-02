// window.Quikan, the API both hosts call. Loads last and wires together the parts in js/.

(function () {
    'use strict';

    const P = window.QuikanParts;
    const S = P.state;
    const { clearSearch, closeLightbox, configureMermaid, contentElementById, dropNavigation, endHover, expireBlockCache, flash, flushHighlights, forgetMatch, fragmentTarget, hasPlace, keepPlaceThrough, mermaidLibrary, navigateTo, nextStop, outlineHeading, pageHeadings, postToHost, renderContent, reveal, rewriteLocalResources, scrollToLine, search, searchNext, searchPrevious, setScrollSyncEnabled, setUILanguage, syncFromEditor } = P;

    // Initial theme the host passes before the page loads. The <link> already exists at this
    // point in <head>, so the stylesheet is swapped before the first paint. No background is
    // set on <html> or <body>: the theme's body background reaches the canvas by itself.
    if (window.QuikanInitialTheme) {
        const initial = window.QuikanInitialTheme;
        document.getElementById('theme-css').href = `themes/${initial.css}.css`;
        document.addEventListener('DOMContentLoaded', function () {
            document.body.classList.toggle('dark-theme', initial.isDark);
        });
    }

    window.Quikan = {

        // What both apps' HTML export takes out of a copy of the page: the scripts, the on-screen
        // helpers, the search highlight, the folds and what makes a task clickable. Each app does the rest itself.
        cleanExport: function (root) {
            root.style.removeProperty('--reading-line-height');
            root.removeAttribute('data-paragraph-spacing');
            root.removeAttribute('data-wrap-code');
            root.querySelectorAll('script, .code-copy-button, .quikan-fold-button, .quikan-footnote-popover, .quikan-lightbox')
                .forEach(function (el) { el.remove(); });
            root.querySelectorAll('mark.quikan-search-hit').forEach(function (mark) { mark.replaceWith(...mark.childNodes); });
            root.querySelectorAll('.quikan-folded').forEach(function (el) {
                el.classList.remove('quikan-folded');
                if (!el.classList.length) { el.removeAttribute('class'); }
            });
            root.querySelectorAll('input[data-quikan-task]').forEach(function (box) {
                box.disabled = true;
                box.removeAttribute('data-quikan-task');
            });
        },

        // The next setContent belongs to another document, so nothing on the page is worth keeping,
        // nor is the picture on show, a navigation still under way, the match a search had
        // reached or the link under the pointer.
        newDocument: function (capture) {
            const place = P.takeOutgoingReadingPlace(capture);
            S.documentEpoch += 1;
            closeLightbox();
            dropNavigation();
            forgetMatch();
            endHover();
            P.setChanges(null);
            return place;
        },

        setContent: async function (markdown, line, revision = null) {
            const epoch = S.documentEpoch;
            S.currentMarkdown = markdown;
            S.currentRevision = revision;
            try {
                await renderContent(markdown);
                // A search result's line rides with its document, so a late
                // render of another one cannot apply it.
                if (Number.isFinite(line) && epoch === S.documentEpoch
                    && revision === S.currentRevision && S.currentMarkdown === markdown) { scrollToLine(line); }
            } catch (e) {
                // Swallowed, it would leave the preview white while the host thinks it rendered.
                console.error('Quikan render error:', e);
                postToHost('renderFailed', String(e && e.message ? e.message : e));
            }
        },

        // Resolves once the last content is on the page, its diagrams drawn and its code coloured,
        // for printing and export. A diagram that stalls is given up (see quikan-diagrams.js), and a
        // render waits a limited time for Shiki and the theme; without Shiki the code stays plain.
        whenDrawn: async function () {
            let run = null;
            // New content can come while this waits, and with it diagrams of its own.
            do {
                while (S.pendingRenders > 0) {
                    await new Promise(function (resolve) { setTimeout(resolve, 20); });
                }
                run = S.diagramsRun;
                await run;
            } while (S.pendingRenders > 0 || (S.diagramsRun !== null && S.diagramsRun !== run));
            flushHighlights();
        },

        // isDark comes from the host: theme names such as "nord" or "dracula"
        // are dark without saying so.
        setTheme: function (themeName, isDark) {
            const link = document.getElementById('theme-css');
            const href = `themes/${themeName}.css`;
            if (link.getAttribute('href') !== href) {
                const loading = new Promise(function (resolve) {
                    link.addEventListener('load', resolve, { once: true });
                    link.addEventListener('error', resolve, { once: true });
                    setTimeout(resolve, 2000); // never hold a render for good
                });
                S.themeLoading = loading;
                loading.then(function () {
                    if (S.themeLoading === loading) { S.themeLoading = null; }
                });
                link.href = href;
            }
            document.body.classList.toggle('dark-theme', isDark);

            // Mermaid may not be loaded yet; ensureMermaid() then uses this theme.
            S.mermaidThemeIsDark = isDark;
            if (mermaidLibrary()) { configureMermaid(); }
        },

        // { body, heading, code } font stacks, built by the host.
        setFonts: function (fonts) {
            const style = document.documentElement.style;
            keepPlaceThrough(function () {
                style.setProperty('--body-font', fonts.body);
                style.setProperty('--heading-font', fonts.heading);
                style.setProperty('--code-font', fonts.code);
            });
        },

        setFontSize: function (size) {
            keepPlaceThrough(function () { document.documentElement.style.setProperty('--font-size', size + 'px'); });
        },

        setReadingStyle: function ({ lineHeight, paragraphSpacing, wrapCodeBlocks }) {
            const anchors = P.captureAnchors();
            // Keep the same fraction of a long block when wrapping changes its height.
            const first = anchors[0];
            const height = first && first.node.getBoundingClientRect().height;
            const root = document.documentElement;
            root.style.setProperty('--reading-line-height', String(lineHeight));
            root.dataset.paragraphSpacing = paragraphSpacing;
            root.toggleAttribute('data-wrap-code', wrapCodeBlocks);
            if (height && first.offset < 0) {
                first.offset *= first.node.getBoundingClientRect().height / height;
            }
            P.restoreAnchors(anchors);
        },

        cancelReadingSave: P.cancelReadingSave,

        // Column width in px, or null for the full window. The host clamps it.
        setPageWidth: function (width) {
            keepPlaceThrough(function () {
                document.documentElement.style.setProperty('--content-max-width', width > 0 ? Math.round(width) + 'px' : 'none');
            });
        },

        // The host's saved place in this document, read back after the first
        // render: { trusted, anchors: [{ key, at, nth, ratio, signature }], ratio }.
        restoreReadingPosition: P.restoreReadingPosition,

        // For Back and Forward: the place the reader leaves now, the way back to one on this
        // page, and the report of a jump to a "#" link that the host or the browser follows.
        leavingPlace: P.leavingPlace,
        returnToPlace: function (position, capture) {
            const left = capture === true ? P.leavingPlace() : undefined;
            closeLightbox();
            P.returnToPlace(position);
            return left;
        },
        reportJump: function (fragment) {
            const target = fragmentTarget(fragment);
            if (target) { P.reportJump(target, P.OFF_START); }
        },

        // Takes effect from the next setContent; re-rendering is the host's job.
        setMathOptions: function (options) {
            S.mathBracketDelimiters = options.bracketDelimiters === true;
        },

        setFrontMatterShown: P.setFrontMatterShown,

        setUILanguage: setUILanguage,

        // On while the editor pane shows, which also lets tasks be ticked. syncFromEditor takes a source line and the fraction of
        // it scrolled past.
        setScrollSyncEnabled: setScrollSyncEnabled,

        syncFromEditor: syncFromEditor,

        // The line map without element references, for the e2e suite.
        __debugLineMap: function () {
            return S.blockLineMap.map(function (entry) {
                return { start: entry.start, end: entry.end, tag: entry.el ? entry.el.tagName : null };
            });
        },

        // Characters held by the block cache's keys, for the e2e suite.
        __debugCacheSize: function () {
            return S.blockCache.blocks.reduce(function (size, block) {
                return block.tokenKeys.reduce(function (n, key) { return n + key.length; }, size + block.key.length);
            }, 0);
        },

        // jump: as for scrollToLine.
        scrollToAnchor: function (anchorId, jump) {
            const resolve = function () { return outlineHeading(anchorId) || contentElementById(anchorId); };
            const el = resolve();
            if (el) {
                if (jump === true) { P.reportJump(el, P.OFF_START); }
                reveal(el);
                navigateTo(el, 'start', resolve);
                if (jump === true) { P.reportLineOf(el); }
                flash(el);
            }
        },

        scrollHeading: function (dir) {
            const target = nextStop(pageHeadings().filter(hasPlace), dir);
            if (!target) { return; }
            navigateTo(target, 'start', function () { return target; });
        },

        // What changed since the last read: see quikan-changes.js. Marks go with their document.
        setChanges: P.setChanges,

        setInSight: P.setInSight,

        nextChange: function () { P.goToChange(1); },

        previousChange: function () { P.goToChange(-1); },

        scrollToLine: scrollToLine,

        // Each returns { current, total }, which searchResultsChanged also sends to the host, as it does
        // after a re-render's re-count. With scroll false only the highlight changes, not the position.
        search: search,

        searchNext: searchNext,

        searchPrevious: searchPrevious,

        clearSearch: clearSearch,

        setBaseURL: function (url) {
            // No <base> element: it would also redirect the renderer's own theme CSS and scripts.
            if (url !== S.localBaseURL) {
                // The blocks on the page have image paths resolved against the old
                // document's directory.
                expireBlockCache();
            }
            S.localBaseURL = url;

            // The base may arrive after the content.
            const contentEl = document.getElementById('content');
            if (contentEl) { rewriteLocalResources(contentEl); }
        }
    };

})();
