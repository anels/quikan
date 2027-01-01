(function () {
    'use strict';

    const P = window.QuikanParts;
    const S = P.state;
    const { expireBlockCache } = P;

    // Resolves once the vendored script has run; rejects if it cannot be loaded.
    function loadScript(name) {
        return new Promise(function (resolve, reject) {
            const script = document.createElement('script');
            script.src = 'vendor/' + name;
            script.onload = function () { resolve(); };
            script.onerror = function () { reject(new Error(name + ' could not be loaded')); };
            document.head.appendChild(script);
        });
    }

    // Shiki loads on demand: it builds every grammar as it loads.
    let shikiLoading = null;

    // rerender draws the document again if a render gave up waiting.
    function ensureShiki(rerender) {
        if (!shikiLoading) {
            shikiLoading = loadScript('shiki.bundle.js').then(function () {
                return window.__shikiReady;
            }).then(function (h) {
                S.shikiHighlighter = h;
                // A render that gave up waiting went out unhighlighted.
                if (h && S.needsShikiRerender && S.currentMarkdown !== null) {
                    S.needsShikiRerender = false;
                    // Fallback-highlighted blocks must go through Shiki, not the
                    // reuse path that would keep them plain.
                    expireBlockCache();
                    rerender(S.currentMarkdown).catch(function (e) {
                        console.error('Quikan render error:', e);
                    });
                }
                return h;
            }).catch(function (e) {
                shikiLoading = null;
                console.warn('Shiki load error:', e);
                return null;
            });
        }
        return shikiLoading;
    }

    // Whether any token, however deeply nested, is a code block Shiki would color.
    function hasCodeBlock(node) {
        if (Array.isArray(node)) { return node.some(hasCodeBlock); }
        if (node === null || typeof node !== 'object') { return false; }
        if (node.type === 'code' && (node.lang || '').split(/\s+/)[0].toLowerCase() !== 'mermaid') { return true; }
        return Object.values(node).some(hasCodeBlock);
    }

    Object.assign(P, {
        ensureShiki,
        hasCodeBlock,
        loadScript
    });

})();
