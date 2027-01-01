(function () {
    'use strict';

    const P = window.QuikanParts;

    // Text the renderer writes itself, in English by default. The host passes
    // its translations before the first render: the app language only changes
    // on relaunch, so there is nothing to switch live.
    const UI_DEFAULTS = {
        mermaidError: 'Mermaid diagram error',
        copy: 'Copy',
        copied: 'Copied',
        copyCode: 'Copy code',
        foldSection: 'Fold section',
        unfoldSection: 'Unfold section',
        footnotes: 'Footnotes',
        backToReference: 'Back to reference {0}',
        close: 'Close',
        note: 'Note',
        tip: 'Tip',
        important: 'Important',
        warning: 'Warning',
        caution: 'Caution',
        changedBlock: 'Changed since you last read it',
        removedText: 'Text was removed here since you last read it'
    };
    let ui = Object.assign({}, UI_DEFAULTS);

    function uiText(key, arg) {
        // A host map with a null or non-string value must not break the render.
        const text = typeof ui[key] === 'string' ? ui[key] : UI_DEFAULTS[key];
        return arg === undefined ? text : text.replace('{0}', arg);
    }

    function setUILanguage(map) {
        ui = Object.assign({}, UI_DEFAULTS, map || {});
    }

    // HTML written in the document passes through marked untouched, so strip
    // scripts, event handlers, javascript: URLs and the like before it enters
    // the DOM. Links are limited to the schemes the host opens
    // (http, https, mailto, file) and to relative paths, plus data:image/png,
    // jpeg, gif and webp. data:image/svg+xml does not match (the "+" is
    // unescaped), so SVG data URIs in href, srcset and poster are dropped;
    // <img src> still gets them through DOMPurify's data-URI tags.
    const ALLOWED_URI = /^(?:(?:https?|mailto|file):|data:image\/(?:png|jpeg|gif|webp|svg+xml)[;,]|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i;

    // DOMPurify removes ids that share a name with a document property
    // ("title" or "images"), which would break links to the "## Title"
    // heading. Assigning an id never overwrites a document property (only
    // img/form name attributes do), so ids are kept.
    // purify.min.js loads with defer, after this script, so the hook cannot
    // be registered at load time; it goes on at the first sanitize instead.
    let purifyIdHookInstalled = false;
    const URL_ATTR_RE = /^(?:href|src|srcset|poster|action|formaction|xlink:href)$/;
    // An id on these also names them on `document`, where <img id="getElementById"> would
    // replace the method; DOMPurify's own check is left to drop such ids.
    const NAMED_ON_DOCUMENT_RE = /^(?:img|form|embed|object|iframe)$/i;

    function installPurifyIdHook() {
        if (purifyIdHookInstalled) { return; }
        purifyIdHookInstalled = true;
        DOMPurify.addHook('uponSanitizeAttribute', function (node, data) {
            if (data.attrName === 'id' && !NAMED_ON_DOCUMENT_RE.test(node.nodeName)) {
                data.forceKeepAttr = true;
            }
            // Control characters let "java\tscript:" slip past the scheme
            // check, so they go before the attribute is validated. Space is
            // kept: the check already rejects "java script:", and relative
            // paths with spaces are legitimate. In srcset, white space ends an address.
            if (URL_ATTR_RE.test(data.attrName)) {
                if (data.attrName === 'srcset') { data.attrValue = data.attrValue.replace(/[\t\n\f\r]/g, ' '); }
                data.attrValue = data.attrValue.replace(/[\x00-\x1f\x7f]/g, '');
            }
        });
    }

    // The page takes all that follows one of these tags for its text, up to the closing tag, and the
    // sanitizer then drops it. A tag its block (up to the next `boundary`) does not close is shown as text.
    function showUnclosedTags(html, boundary) {
        const found = Array.from(html.matchAll(new RegExp('<(/?)(title|textarea|style|xmp|iframe|noembed|noframes|script|plaintext)(?=[\\s/>])|' + boundary, 'gi')));
        const closedAt = [];
        let closing = {};
        for (let i = found.length - 1; i >= 0; i--) {
            const name = found[i][2]?.toLowerCase();
            if (name === undefined) {
                closing = {};
            } else if (!found[i][1]) {
                closedAt[i] = closing[name];
            } else if (name !== 'plaintext') { // nothing closes that one
                closing[name] = i;
            }
        }
        let result = '';
        let copied = 0;
        for (let i = 0; i < found.length; i++) {
            if (!found[i][2] || found[i][1]) { continue; }
            if (closedAt[i] !== undefined) { i = closedAt[i]; continue; }
            result += html.slice(copied, found[i].index) + '&lt;';
            copied = found[i].index + 1;
        }
        return result + html.slice(copied);
    }

    function sanitizeHTML(html) {
        // If the sanitizer failed to load, show the text as characters rather than render it as HTML
        if (typeof DOMPurify === 'undefined') {
            return `<pre>${escapeHtml(html)}</pre>`;
        }
        installPurifyIdHook();
        return DOMPurify.sanitize(html, { ALLOWED_URI_REGEXP: ALLOWED_URI });
    }

    function digest(text) {
        let a = 0xdeadbeef;
        let b = 0x41c6ce57;
        for (let i = 0; i < text.length; i++) {
            const c = text.charCodeAt(i);
            a = Math.imul(a ^ c, 2654435761);
            b = Math.imul(b ^ c, 1597334677);
        }
        return (a >>> 0).toString(36) + '.' + (b >>> 0).toString(36) + '.' + text.length;
    }

    // A <details> or <div> opened in one block and closed in a later one holds the blocks
    // between: they are rendered as one. Everything else is rendered block by block, so what
    // is left open ends with its block. One element is one unit for reuse, layout and the line
    // map, so a wrapper past these limits is not joined. A table is one element either way.
    const WRAPPER_TAG_RE = /<(\/?)(address|article|aside|blockquote|center|details|dialog|div|dl|fieldset|figure|footer|header|main|nav|ol|section|table|ul)(?=[\s/>])[^<>]*>/gi;
    const NOT_MARKUP_RE = /<!--[\s\S]*?(?:-->|$)|<(pre|script|style|textarea)\b[\s\S]*?(?:<\/\1\s*>|$)/gi;
    const JOIN_MAX_BLOCKS = 30;
    const JOIN_MAX_CHARS = 10000;

    // The [from, to) ranges of top-level tokens to render as one, in order.
    function wrapperRanges(tokens) {
        const open = [];
        const found = [];
        tokens.forEach(function (token, i) {
            if (token.type !== 'html') { return; }
            const markup = token.raw.replace(NOT_MARKUP_RE, '');
            for (const m of markup.matchAll(WRAPPER_TAG_RE)) {
                const name = m[2].toLowerCase();
                if (!m[1]) { open.push({ name: name, at: i }); continue; }
                for (let j = open.length - 1; j >= 0; j--) {
                    if (open[j].name !== name) { continue; }
                    if (open[j].at < i) { found.push({ from: open[j].at, to: i + 1, table: name === 'table' }); }
                    open.length = j;
                    break;
                }
            }
        });
        const fits = function (range) {
            const inside = tokens.slice(range.from, range.to).filter(function (t) { return t.type !== 'space'; });
            return range.table || (inside.length <= JOIN_MAX_BLOCKS
                && inside.reduce(function (n, t) { return n + t.raw.length; }, 0) <= JOIN_MAX_CHARS);
        };
        // Ranges that share a token become one.
        const ranges = [];
        for (const range of found.filter(fits).sort(function (a, b) { return a.from - b.from; })) {
            const last = ranges[ranges.length - 1];
            if (last && range.from < last.to) {
                if (range.to > last.to) {
                    last.to = range.to;
                    last.table = last.table && range.table;
                }
            } else {
                ranges.push(range);
            }
        }
        return ranges.filter(fits);
    }

    // GitHub-style slugs: keep Unicode letters, digits, marks, "_" and "-";
    // whitespace runs become "-" and repeated "-" collapse. Pinned by
    // macos/quikanTests/Fixtures/heading-anchors.json.
    function slugify(text) {
        return text
            .toLowerCase()
            .replace(/[^\p{L}\p{N}\p{M}_\s-]+/gu, '')
            .replace(/\s+/g, '-')
            .replace(/-+/g, '-')
            .replace(/^-+|-+$/g, '');
    }

    function escapeHtml(str) {
        return str
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    // Decodes the entities of a TOC string. Only a complete "&...;" is one, so "R&D" and "Q&A"
    // stay as written, and so does a name the browser does not know.
    function unescapeEntities(text) {
        const decoder = document.createElement('textarea');
        return text.replace(/&(?:#\d+|#[xX][0-9A-Fa-f]+|\w+);/g, function (entity) {
            decoder.innerHTML = entity; // text only: the pattern admits no markup
            return decoder.value;
        });
    }

    // Replaces code spans, as CommonMark reads them: a run of backticks is closed by the next
    // run of the same length in the same block, and an escaped backtick opens nothing. One
    // pass over the runs, so stray ones cost nothing.
    function replaceCodeSpans(text, replace) {
        const pattern = /`+|\n/g;
        // The start of a line, where no span continues: a blank line, a heading, a list item, a
        // thematic break or the line under a heading, all of them also in a quote.
        const blockStart = /([ \t]*(?:\n|$))| {0,3}(?:#{1,6}[ \t]|[*+-][ \t]|(\d{1,9})[.)][ \t]|(?:=+|-+|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})[ \t]*(?:\n|$))/y;
        const quoteMarkers = /(?: {0,3}>[ \t]?)*/y;
        // The whole line is checked first and once: tried from every dash, a long line of them stalls.
        const tableRule = /(?=[ \t:|-]*(?:\n|$))[ \t]*(?:\|[ \t]*:?-|:?-+:?[ \t]*\|)/y;
        const markersAt = function (at) {
            quoteMarkers.lastIndex = at;
            return quoteMarkers.exec(text)[0];
        };
        const depthOf = function (markers) { return markers.split('>').length - 1; };
        const runs = [];
        let block = 0;
        let afterBlank = true;
        // Only "1." starts a list inside a paragraph, but in one any number is the next item.
        let inOrderedList = /^(?: {0,3}>[ \t]?)* {0,3}\d{1,9}[.)][ \t]/.test(text);
        let inTable = false;
        let depth = depthOf(markersAt(0));
        for (let m = pattern.exec(text); m !== null; m = pattern.exec(text)) {
            if (m[0] === '\n') {
                const markers = markersAt(pattern.lastIndex);
                const from = pattern.lastIndex + markers.length;
                blockStart.lastIndex = from;
                const line = blockStart.exec(text);
                // A line with fewer markers can still go on with the paragraph.
                const isDeeper = depthOf(markers) > depth;
                const isBlank = line !== null && line[1] !== undefined;
                const isNumbered = line !== null && line[2] !== undefined;
                tableRule.lastIndex = from;
                inTable = !isBlank && (inTable || tableRule.test(text));
                const endsSpan = isDeeper || inTable
                    || (isNumbered ? line[2] === '1' || inOrderedList || afterBlank : line !== null);
                if (endsSpan || afterBlank) { depth = depthOf(markers); }
                if (endsSpan) { block += 1; }
                if (isNumbered && endsSpan) {
                    inOrderedList = true;
                } else if (!isBlank && (endsSpan || afterBlank) && !/[ \t]/.test(text.charAt(from))) {
                    inOrderedList = false; // a block at the margin ends the list
                }
                afterBlank = isBlank;
                continue;
            }
            let slashes = 0;
            while (text.charAt(m.index - 1 - slashes) === '\\') { slashes += 1; }
            runs.push({ start: m.index, end: pattern.lastIndex, escaped: slashes % 2, block: block, close: -1 });
        }
        const nextOfLength = new Map();
        for (let i = runs.length - 1; i >= 0; i--) {
            const length = runs[i].end - runs[i].start;
            const opening = length - runs[i].escaped;
            if (opening > 0 && nextOfLength.has(opening)) { runs[i].close = nextOfLength.get(opening); }
            nextOfLength.set(length, i);
        }
        let result = '';
        let copied = 0;
        for (let i = 0; i < runs.length; i++) {
            const close = runs[i].close;
            if (close === -1 || runs[close].block !== runs[i].block) { continue; }
            const start = runs[i].start + runs[i].escaped;
            const end = runs[close].end;
            result += text.slice(copied, start) + replace(text.slice(start, end), start);
            copied = end;
            i = close;
        }
        return result + text.slice(copied);
    }

    function escapeRegExp(text) {
        return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    // The host's handler for this message name, or null. Looked up on every call, not cached
    // at load: the e2e harness installs window.webkit after the page has loaded.
    function hostHandler(name) {
        return window.webkit?.messageHandlers?.[name] || null;
    }

    function postToHost(name, body) {
        const handler = hostHandler(name);
        if (handler) { handler.postMessage(body); }
    }

    // How many of `length` items pass, when all that do come first.
    function countLeading(length, passes) {
        let low = 0;
        let high = length;
        while (low < high) {
            const middle = (low + high) >> 1;
            if (passes(middle)) { low = middle + 1; } else { high = middle; }
        }
        return low;
    }

    // A random string for nonces and placeholder markers.
    function randomToken() {
        return Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
    }

    Object.assign(P, {
        countLeading,
        digest,
        escapeHtml,
        escapeRegExp,
        hostHandler,
        postToHost,
        randomToken,
        replaceCodeSpans,
        sanitizeHTML,
        setUILanguage,
        showUnclosedTags,
        slugify,
        uiText,
        unescapeEntities,
        wrapperRanges
    });

})();
