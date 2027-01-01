(function () {
    'use strict';

    const P = window.QuikanParts;
    const S = P.state;

    // The quikan-local:// URLs to try for a relative reference, most likely first. The reference
    // is a URL (marked has percent-encoded it), so it is decoded and each path segment encoded
    // once: the hosts decode once. A trailing "?..." or "#..." is not part of the name. The
    // later entries are for files whose real name holds "%20", "#" or "?".
    function localURLs(reference) {
        const decode = function (text) {
            try {
                return decodeURIComponent(text);
            } catch (e) {
                return text; // a literal "%", as in "50%.png"
            }
        };
        // A URL drops a ".." that climbs above its root, which would name another file
        // inside the folder.
        const climbsOut = function (path) {
            let depth = 0;
            return path.split('/').some(function (part) {
                if (part === '..') { depth -= 1; } else if (part !== '' && part !== '.') { depth += 1; }
                return depth < 0;
            });
        };
        const encode = function (path) {
            const relative = path.startsWith('/') ? path.slice(1) : path;
            // With its slashes encoded the ".." reaches the host, which refuses it.
            return S.localBaseURL + (climbsOut(relative)
                ? encodeURIComponent(relative)
                : relative.split('/').map(encodeURIComponent).join('/'));
        };
        const cut = reference.search(/[?#]/);
        // "C#.png" has no extension before the "#", so the "#" belongs to the name.
        const end = cut > 0 && reference.slice(0, cut).includes('.') ? cut : reference.length;
        return Array.from(new Set([
            encode(decode(reference.slice(0, end))) + reference.slice(end),
            encode(decode(reference)),
            encode(reference)
        ]));
    }

    function rewriteLocalResources(root) {
        if (!S.localBaseURL) { return; }

        const isAbsolute = function (src) {
            return /^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith('//') || src.startsWith('#');
        };

        root.querySelectorAll('img[src], video[src], audio[src], source[src]').forEach(function (el) {
            const src = el.getAttribute('src');
            if (!src || isAbsolute(src)) { return; }
            const urls = localURLs(src);
            el.setAttribute('src', urls.shift());
            if (urls.length === 0) { return; }
            el.addEventListener('error', function retry() {
                el.setAttribute('src', urls.shift());
                if (urls.length === 0) { el.removeEventListener('error', retry); }
                // A <source> is only read again when its player reloads.
                if (el.tagName === 'SOURCE' && el.parentNode.load) { el.parentNode.load(); }
            });
        });
        root.querySelectorAll('video[poster]').forEach(function (el) {
            const poster = el.getAttribute('poster');
            if (poster && !isAbsolute(poster)) { el.setAttribute('poster', localURLs(poster)[0]); }
        });
        // As in HTML, a srcset URL runs to the next space, so a comma inside a
        // data: URL belongs to it.
        root.querySelectorAll('[srcset]').forEach(function (el) {
            const srcset = el.getAttribute('srcset');
            if (!srcset) { return; }
            el.setAttribute('srcset', srcset.replace(/([\s,]*)(\S*[^\s,])(,+|[^,]*)/g,
                function (_, before, url, after) {
                    return before + (isAbsolute(url) ? url : localURLs(url)[0]) + after;
                }));
        });
    }

    Object.assign(P, {
        rewriteLocalResources
    });

})();
