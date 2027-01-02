// Runs inside the sandboxed preview frame, before the renderer scripts. It gives the page the
// `webkit.messageHandlers` the macOS app provides, and accepts `Quikan.*` calls
// from the parent window. The frame has no access to the app's commands: all
// it can do is post these messages.
(function () {
    'use strict';
    const parentWindow = window.parent;
    const post = function (name, body) {
        parentWindow.postMessage({ quikan: name, body: body }, '*');
    };

    const names = ['headingsExtracted', 'currentHeadingChanged', 'renderComplete', 'renderFailed', 'linkHovered',
        'linkClicked', 'searchResultsChanged', 'scrollSync', 'readingPositionSaved', 'jumped', 'changesSeen', 'taskToggled'];
    const handlers = {};
    names.forEach(function (name) {
        handlers[name] = { postMessage: function (body) { post(name, body); } };
    });
    // The base URL names the document. A saved position carries the one that was
    // drawn, so a late save is not filed under the next document.
    let base;
    let drawn;
    let generation;
    ['readingPositionSaved', 'jumped'].forEach(function (name) {
        handlers[name] = { postMessage: function (body) {
            const message = Object.assign({ base: drawn, revision: window.QuikanParts.exportPage().revision }, body);
            if (name === 'readingPositionSaved' && generation) { message.generation = generation; }
            post(name, message);
        } };
    });
    window.webkit = { messageHandlers: handlers };

    // Scrollbars and form controls follow the theme, not the system.
    const setScheme = function (isDark) {
        document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';
    };

    const query = new URLSearchParams(window.location.search);
    if (query.get('theme')) {
        window.QuikanInitialTheme = {
            css: query.get('theme'),
            isDark: query.get('dark') === '1'
        };
        setScheme(window.QuikanInitialTheme.isDark);
    }

    const allowed = ['setContent', 'setTheme', 'setFonts', 'setFontSize', 'setPageWidth', 'setMathOptions', 'setFrontMatterShown', 'setBaseURL',
        'setReadingStyle', 'cancelReadingSave', 'setScrollSyncEnabled', 'syncFromEditor', 'search', 'searchNext', 'searchPrevious',
        'clearSearch', 'scrollToAnchor', 'scrollHeading', 'scrollToLine', 'setUILanguage',
        'restoreReadingPosition', 'returnToPlace', 'setChanges', 'setInSight', 'nextChange', 'previousChange'];

    // A copy of the rendered document for Export as HTML. Search highlights and
    // the on-screen helpers are dropped; the app embeds the local pictures and
    // videos from their files.
    const exportContent = function () {
        const content = document.getElementById('content');
        if (!content) { return ''; }
        const root = content.cloneNode(true);
        // currentSrc is only available on the live image, before removing its sources.
        const originals = content.querySelectorAll('picture img');
        root.querySelectorAll('picture img').forEach(function (img, index) {
            const selected = originals[index].currentSrc;
            if (selected) { img.setAttribute('src', selected); }
            else if (!img.getAttribute('src') && !img.getAttribute('srcset')) {
                const source = img.closest('picture').querySelector('source[srcset]');
                if (source) { img.setAttribute('srcset', source.getAttribute('srcset')); }
            }
        });
        const frontMatter = document.querySelector('body > .quikan-front-matter');
        if (frontMatter) { root.prepend(frontMatter.cloneNode(true)); }
        // Shared with the macOS export (quikan.js).
        window.Quikan.cleanExport(root);
        root.querySelectorAll('.quikan-changed, .quikan-removed-above, .quikan-removed-below').forEach(function (el) {
            el.classList.remove('quikan-changed', 'quikan-removed-above', 'quikan-removed-below');
            if (!el.classList.length) { el.removeAttribute('class'); }
            el.removeAttribute('aria-description');
        });
        root.querySelectorAll('picture source[srcset]').forEach(function (el) { el.remove(); });
        // An embedded src is useless while a srcset still wins over it; when there
        // is no src at all, the first srcset candidate becomes the one to inline.
        root.querySelectorAll('img').forEach(function (img) {
            const srcset = img.getAttribute('srcset');
            if (srcset && !img.getAttribute('src')) {
                const first = srcset.replace(/^[,\t\n\f\r ]+/, '').match(/^[^\t\n\f\r ]+/)?.[0].replace(/,+$/, '');
                if (first) { img.setAttribute('src', first); }
            }
            img.removeAttribute('srcset');
        });
        root.querySelectorAll('[srcset]').forEach(function (el) { el.removeAttribute('srcset'); });
        root.removeAttribute('style');
        return root.innerHTML;
    };

    // Calls run one after another, in the order they were sent. A call that
    // fails is logged, so it cannot stop the ones after it.
    let queue = Promise.resolve();
    const enqueue = function (name, run) {
        queue = queue.then(run).catch(function (e) { console.error(name, e); });
    };
    window.addEventListener('message', function (event) {
        if (event.source !== parentWindow || !event.data) { return; }
        const call = event.data.call;
        // Print only the page the host has approved for this request.
        if (call === 'print') {
            const requested = event.data.args[0];
            enqueue(call, function () {
                if (window.QuikanParts.exportPage().revision === requested) { window.print(); }
            });
            return;
        }
        if (call === 'getHTML') {
            const [id, requested, onlyPrint] = event.data.args;
            enqueue(call, async function () {
                await window.Quikan.whenDrawn();
                const revision = window.QuikanParts.exportPage().revision;
                post('documentHTML', { id, revision, html: revision === requested && !onlyPrint ? exportContent() : '' });
            });
            return;
        }
        // Asked before the page moves on, so that Back finds this place again.
        if (call === 'capturePlace') {
            const [id, revision] = event.data.args;
            enqueue(call, function () {
                const place = window.Quikan.leavingPlace();
                const same = window.QuikanParts.exportPage().revision === revision;
                post('placeCaptured', { id, anchors: same ? place.anchors : [], ratio: place.ratio });
            });
            return;
        }
        // Another document starts at its top, not where the last one was read,
        // and keeps none of the last one's page.
        if (call === 'newDocument') {
            enqueue(call, function () {
                window.Quikan.newDocument();
                window.scrollTo(0, 0);
            });
            return;
        }
        if (call === 'toTop') {
            enqueue(call, function () {
                window.Quikan.reportJump('');
                window.scrollTo(0, 0);
            });
            return;
        }
        if (allowed.indexOf(call) === -1) { return; }
        if (call === 'setTheme') { setScheme((event.data.args || [])[1]); }
        enqueue(call, function () {
            if (call === 'setBaseURL') { base = event.data.args[0]; }
            // Old messages already in transit must not repopulate cleared history.
            if (call === 'cancelReadingSave') { generation = event.data.args?.[0]; }
            const done = window.Quikan[call].apply(window.Quikan, event.data.args || []);
            if (call !== 'setContent') { return done; }
            return Promise.resolve(done).then(function () { drawn = base; });
        });
    });

    // The key a shortcut goes by; keyName in commands.ts has the same rule.
    const places = { Comma: ',', Minus: '-', Equal: '=', Digit0: '0' };
    function keyName(event) {
        if (event.key.length !== 1 || /[\p{ASCII}\p{Script=Latin}]/u.test(event.key)) { return event.key; }
        const letter = /^Key([A-Z])$/.exec(event.code);
        return places[event.code] ?? (letter ? letter[1].toLowerCase() : event.key);
    }

    // Shortcuts pressed while the preview has focus belong to the app. This also
    // stops the web view's own find, print and reload.
    window.addEventListener('keydown', function (event) {
        const key = keyName(event);
        // Ctrl with a character; Ctrl+Home, End and Insert stay with the page.
        // AltGr reports Ctrl+Alt while typing a character, so that is not a shortcut.
        const app = (event.ctrlKey && event.key.length === 1 && !event.getModifierState('AltGraph'))
            || event.key === 'F1' || event.key === 'F3' || event.key === 'F5' || event.key === 'F7'
            || (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown'))
            || (event.altKey && !event.shiftKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight'))
            || event.key === 'BrowserBack' || event.key === 'BrowserForward'
            // To a heading, unless a field in the document is being filled in.
            || (/^[1-9]$/.test(event.key) && !event.altKey && !event.shiftKey
                && !document.activeElement?.closest('input, textarea, select, [contenteditable]'));
        // Copy and select-all stay with the page. Escape also closes the find
        // bar, without taking it from the popover and lightbox here.
        if (event.key !== 'Escape') {
            if (!app || (event.ctrlKey && ['c', 'a'].indexOf(key.toLowerCase()) !== -1)) { return; }
            event.preventDefault();
        }
        post('key', {
            key: key, ctrlKey: event.ctrlKey,
            shiftKey: event.shiftKey, altKey: event.altKey
        });
    });

    // The side buttons of a mouse are the app's Back and Forward. The web view
    // would step through the links followed inside this frame.
    window.addEventListener('mouseup', function (event) {
        if (event.button !== 3 && event.button !== 4) { return; }
        event.preventDefault();
        post('key', {
            key: event.button === 3 ? 'BrowserBack' : 'BrowserForward',
            ctrlKey: false, shiftKey: false, altKey: false
        });
    });

    window.addEventListener('contextmenu', function (event) {
        if (!String(window.getSelection())) { event.preventDefault(); }
    });

    // quikan.js reports clicks on HTML links. SVG links and image-map areas would
    // otherwise navigate the frame away from the preview.
    document.addEventListener('click', function (event) {
        const link = event.target.closest ? event.target.closest('a, area') : null;
        if (!link) { return; }
        const href = link.getAttribute('href')
            ?? link.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
        // An empty href would load the frame again; other HTML links are quikan.js's.
        if (href === null || (link instanceof HTMLAnchorElement && href !== '')) { return; }
        // A place on this page: the frame scrolls there itself, as for an HTML link.
        // quikan.js sees the links with an href, but not those of an image map or an xlink:href.
        if (href.charAt(0) === '#') {
            if (!link.matches('a[href]')) { window.Quikan.reportJump(href.slice(1)); }
            return;
        }
        event.preventDefault();
        post('linkClicked', href);
    }, true);

    window.addEventListener('DOMContentLoaded', function () { post('ready', null); });
}());
