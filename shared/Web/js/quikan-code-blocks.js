(function () {
    'use strict';

    const P = window.QuikanParts;
    const S = P.state;
    const { SEARCH_HIT_CLASS, escapeHtml, randomToken, refreshSearch, sanitizeHTML, uiText } = P;

    const COPY_ICON = '<svg class="icon-copy" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">' +
        '<path fill="currentColor" d="M5 1.5A1.5 1.5 0 0 1 6.5 0h6A1.5 1.5 0 0 1 14 1.5v8a1.5 1.5 0 0 1-1.5 1.5h-6A1.5 1.5 0 0 1 5 9.5v-8zm1.5-.5a.5.5 0 0 0-.5.5v8a.5.5 0 0 0 .5.5h6a.5.5 0 0 0 .5-.5v-8a.5.5 0 0 0-.5-.5h-6z"/>' +
        '<path fill="currentColor" d="M2 4.5A1.5 1.5 0 0 1 3.5 3H4v1h-.5a.5.5 0 0 0-.5.5v8a.5.5 0 0 0 .5.5h6a.5.5 0 0 0 .5-.5V12h1v.5A1.5 1.5 0 0 1 9.5 14h-6A1.5 1.5 0 0 1 2 12.5v-8z"/></svg>';
    const CHECK_ICON = '<svg class="icon-check" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">' +
        '<path fill="currentColor" d="M13.78 3.97a.75.75 0 0 1 0 1.06l-6.5 6.5a.75.75 0 0 1-1.06 0l-3-3a.75.75 0 1 1 1.06-1.06l2.47 2.47 5.97-5.97a.75.75 0 0 1 1.06 0z"/></svg>';
    // Marks the buttons this page made: document HTML can write the class but cannot guess this.
    const COPY_NONCE = randomToken();
    function copyButton() {
        return '<button type="button" class="code-copy-button" data-quikan-copy="' + COPY_NONCE +
            '" title="' + escapeHtml(uiText('copy')) + '" aria-label="' + escapeHtml(uiText('copyCode')) + '">' +
            COPY_ICON + CHECK_ICON + '</button>';
    }

    function wrapCodeBlock(preHtml, lang, deferred) {
        const label = lang ? `<span class="code-lang-label">${escapeHtml(lang)}</span>` : '';
        const lazy = deferred ? ' data-quikan-lazy="1"' : '';
        return `<div class="code-block-wrapper"${lazy}>${label}${copyButton()}${preHtml}</div>`;
    }

    function plainCodeBlock(code, lang, deferred) {
        return wrapCodeBlock(`<pre><code>${escapeHtml(code)}</code></pre>`, lang, deferred);
    }

    // Shiki's markup for the code; a language Shiki has not loaded is shown as text.
    function shikiHtml(code, lang) {
        const loaded = S.shikiHighlighter.getLoadedLanguages();
        const name = String(lang || '').toLowerCase();
        return S.shikiHighlighter.codeToHtml(code, {
            lang: loaded.includes(name) ? name : 'text',
            themes: { light: 'github-light', dark: 'github-dark' }
        });
    }

    function highlightCode(code, lang, deferred) {
        const fallback = function () {
            // Plain text while Shiki is still loading; ensureShiki renders once
            // more when it lands. A queued block needs no re-render: the lazy
            // queue colours it.
            if (!deferred) { S.needsShikiRerender = true; }
            return plainCodeBlock(code, lang, deferred);
        };

        if (deferred || !S.shikiHighlighter) { return fallback(); }

        try {
            return wrapCodeBlock(shikiHtml(code, lang), lang, false);
        } catch (_) {
            return fallback();
        }
    }

    // Past SYNC_HIGHLIGHT_LIMIT fresh blocks a render queues the rest, so a
    // document with hundreds paints at once. The queue drains near the
    // viewport, in the background, and all at once on beforeprint and for
    // whenDrawn, so printed pages, PDFs and exports keep their colours.
    const SYNC_HIGHLIGHT_LIMIT = 8;

    const pendingHighlights = new Set();
    let highlightObserver = null;
    let highlightTrickleTimer = null;
    let highlightTrickleWaits = 0;

    function registerPendingHighlights(contentEl) {
        contentEl.querySelectorAll('.code-block-wrapper[data-quikan-lazy]').forEach(function (wrapper) {
            if (pendingHighlights.has(wrapper)) { return; }
            pendingHighlights.add(wrapper);
            if (typeof IntersectionObserver === 'function') {
                if (highlightObserver === null) {
                    highlightObserver = new IntersectionObserver(function (entries) {
                        entries.forEach(function (entry) {
                            if (!entry.isIntersecting) { return; }
                            highlightObserver.unobserve(entry.target);
                            highlightWrapper(entry.target);
                        });
                    }, { rootMargin: '200px 0px' });
                }
                highlightObserver.observe(wrapper);
            }
        });
        scheduleHighlightTrickle();
    }

    function highlightWrapper(wrapper) {
        if (!wrapper.isConnected) { pendingHighlights.delete(wrapper); return; }
        if (!S.shikiHighlighter) { return; } // stays queued; the trickle retries once Shiki is in
        if (!pendingHighlights.delete(wrapper)) { return; }
        const pre = wrapper.querySelector('pre');
        if (!pre) { wrapper.removeAttribute('data-quikan-lazy'); return; }
        const label = wrapper.querySelector('.code-lang-label');
        const lang = label ? label.textContent : '';
        try {
            const holder = document.createElement('div');
            // Inserted after the render's sanitize pass, so it is sanitized here.
            holder.innerHTML = sanitizeHTML(shikiHtml(pre.textContent, lang));
            const highlighted = holder.firstElementChild;
            if (highlighted) {
                const marked = pre.querySelector('mark.' + SEARCH_HIT_CLASS) !== null;
                pre.replaceWith(highlighted);
                if (marked) { refreshSearch(); }
            }
        } catch (_) {
            // Give up on this block until the next full render rather than
            // queue it again and loop.
        }
        wrapper.removeAttribute('data-quikan-lazy');
    }

    function highlightTick() {
        highlightTrickleTimer = null;
        if (pendingHighlights.size === 0) { return; }
        if (!S.shikiHighlighter) {
            // Still loading: back off, and give up after half a second so a page without Shiki
            // (tests, embedders) does not keep timers alive.
            highlightTrickleWaits += 1;
            if (highlightTrickleWaits <= 3) { highlightTrickleTimer = setTimeout(highlightTick, 100); }
            return;
        }
        highlightTrickleWaits = 0;
        const batch = Math.max(8, Math.ceil(pendingHighlights.size / 12));
        Array.from(pendingHighlights).slice(0, batch).forEach(highlightWrapper);
        if (pendingHighlights.size > 0) { highlightTrickleTimer = setTimeout(highlightTick, 16); }
    }

    function scheduleHighlightTrickle() {
        if (highlightTrickleTimer !== null) { return; }
        // The first tick waits a beat: a burst of renders would otherwise
        // highlight blocks that are about to be replaced.
        highlightTrickleTimer = setTimeout(highlightTick, 250);
    }

    // Does nothing while Shiki is not loaded: those blocks stay as text.
    function flushHighlights() {
        Array.from(pendingHighlights).forEach(highlightWrapper);
    }
    window.addEventListener('beforeprint', flushHighlights);

    // navigator.clipboard may be unavailable for local pages; execCommand is the fallback.
    async function copyText(text) {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            try {
                await navigator.clipboard.writeText(text);
                return true;
            } catch (_) { /* fall through to the fallback */ }
        }
        const area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        let ok = false;
        try { ok = document.execCommand('copy'); } catch (_) { ok = false; }
        document.body.removeChild(area);
        return ok;
    }

    Object.assign(P, {
        COPY_NONCE,
        SYNC_HIGHLIGHT_LIMIT,
        copyText,
        flushHighlights,
        highlightCode,
        plainCodeBlock,
        registerPendingHighlights
    });

})();
