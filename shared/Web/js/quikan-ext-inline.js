(function () {
    'use strict';

    const P = window.QuikanParts;
    const S = P.state;
    const { countLeading, escapeHtml, slugify, unescapeEntities } = P;

    // marked calls start() on the remaining string at every cut, so rescanning it is quadratic on
    // long paragraphs. Our patched marked (check-vendor-notices.js) passes the walk's base string
    // and what is left of it, so one scan of the base answers every call by index.
    function memoizeStart(find) {
        const walks = []; // { base, need, cands }: newest first
        return function () {
            const base = this.base;
            // marked calls start on e.slice(1), where e is what is left of the walk.
            const need = base.length - this.e.length + 1;
            let walk = null;
            for (let i = 0; i < walks.length; i++) {
                if (walks[i].base === base) {
                    // The same text in another string: comparing with that one each time costs its length.
                    walks[i].base = base;
                    walk = walks[i].need <= need ? walks[i] : null;
                    // Kept in front, or the walks inside it push this one out.
                    walks.unshift(walks.splice(i, 1)[0]);
                    break;
                }
            }
            if (!walk) {
                walk = { base: base, need: need, cands: [] };
                walks.unshift(walk);
                if (walks.length > 8) { walks.pop(); }
                let from = need, at = find(base.slice(from));
                while (at !== -1) {
                    walk.cands.push(from + at);
                    from += at + 1;
                    at = find(base.slice(from));
                }
            }
            const next = countLeading(walk.cands.length, function (i) { return walk.cands[i] < need; });
            return next < walk.cands.length ? walk.cands[next] - need : undefined;
        };
    }

    // Own properties only, so names like ":constructor:" are rejected.
    function emojiFor(name) {
        const table = window.QuikanEmoji;
        return table && Object.prototype.hasOwnProperty.call(table, name) ? table[name] : undefined;
    }

    // Math is a placeholder made of letters while these run, but no letter or digit in the source.
    const MATH = 'MATH(?:BLOCK|INLINE)_\\d+_[a-z0-9]+_END';
    const MATH_AT_START = new RegExp('^' + MATH);
    // marked asks where an extension could start in a text without its first character.
    const MATH_AT_END = new RegExp('M?' + MATH.slice(1) + '$');
    const startsWithAlnum = function (text) { return /^[A-Za-z0-9]/.test(text) && !MATH_AT_START.test(text); };
    const endsWithAlnum = function (text) {
        const tail = text.slice(-80); // longer than any placeholder
        return /[A-Za-z0-9]$/.test(tail) && !MATH_AT_END.test(tail);
    };

    // Names flanked by alphanumerics (the ":30:" in 12:30:45), names right
    // after a colon (A:::cls:, though :smile::heart: in a row does convert),
    // and names missing from the table stay as text. Code, math, URLs and raw
    // HTML are read earlier by marked as their own tokens, so they never
    // reach here. Built per render.
    function createEmojiExtension() {
        return {
            name: 'emoji',
            level: 'inline',
            // marked cuts plain text at the returned position, so return only
            // positions that are in the table; cutting at the ":" of "https:"
            // would break URL autolinking.
            start: memoizeStart(function (src) {
                const re = /:([a-z0-9_+-]+):/g;
                let m;
                while ((m = re.exec(src)) !== null) {
                    const before = src.slice(0, m.index);
                    if (emojiFor(m[1]) !== undefined && !endsWithAlnum(before) && !before.endsWith(':') &&
                        !startsWithAlnum(src.slice(re.lastIndex))) {
                        return m.index;
                    }
                    // Advance one character so the ":smile:" in "12:30:smile:" is also found
                    re.lastIndex = m.index + 1;
                }
                return -1;
            }),
            tokenizer: function (src, tokens) {
                const m = /^:([a-z0-9_+-]+):/.exec(src);
                if (!m) { return undefined; }
                const emoji = emojiFor(m[1]);
                if (emoji === undefined || startsWithAlnum(src.slice(m[0].length))) { return undefined; }
                const last = tokens[tokens.length - 1];
                if (last && last.type !== 'emoji') {
                    if (endsWithAlnum(last.raw) || last.raw.endsWith(':')) { return undefined; }
                }
                return { type: 'emoji', raw: m[0], text: emoji };
            },
            // A heading's anchor is built from the shortcode text, matching in-document links.
            renderer: function (token) {
                return S.inlineTextMode === 'anchor' ? token.raw : escapeHtml(token.text);
            }
        };
    }

    // Superscript and subscript (Pandoc: x^2^, H~2~O). No spaces inside. CJK
    // text has none either and uses "~" for ranges, so these stay text:
    // full-width punctuation inside, a pair between CJK characters, a pair
    // joining numbers (20~25, a^2+b^2), footnote syntax ([^1]). Single tildes
    // only: ~~...~~ stays strikethrough. The _AT_START forms anchor the
    // tokenizer match; an unanchored exec rescans the remainder at every step.
    const SUPERSCRIPT_RE = /\^([^\^\s]+)\^/;
    const SUPERSCRIPT_AT_START = /^(?:\^([^\^\s]+)\^)/;
    const SUBSCRIPT_RE = /~([^~\s]+)~(?!~)/;
    const SUBSCRIPT_AT_START = /^(?:~([^~\s]+)~(?!~))/;
    const CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
    const WIDE_PUNCTUATION_RE = /[，。、；：！？（）「」『』《》【】“”‘’…]/;

    function scriptMatch(re, src, tokens) {
        const m = re.exec(src);
        if (!m) { return null; }
        const previous = tokens.length ? tokens[tokens.length - 1].raw.slice(-1) : '';
        const content = m[1];
        if (previous === '[' || WIDE_PUNCTUATION_RE.test(content)) { return null; }
        if (CJK_RE.test(previous) && CJK_RE.test(content.charAt(0))) { return null; }
        if (/^\d/.test(content) && /^\d/.test(src.charAt(m[0].length))) { return null; }
        return m;
    }

    // While a TOC string is built, a token renders as its raw source for the anchor (so TOC
    // anchors match the source) and as its text for the title; otherwise html(token).
    function textModeRenderer(html) {
        return function (token) {
            if (S.inlineTextMode === 'anchor') { return token.raw; }
            if (S.inlineTextMode === 'title') { return token.text; }
            return html(token);
        };
    }

    // fallback(src) is tried when the source at this point is no script.
    function createScriptExtension(name, tag, anywhereRe, atStartRe, fallback) {
        return {
            name: name,
            level: 'inline',
            start: memoizeStart(function (src) { return src.search(anywhereRe); }),
            tokenizer: function (src, tokens) {
                const m = scriptMatch(atStartRe, src, tokens);
                if (m) { return { type: name, raw: m[0], text: m[1] }; }
                return fallback ? fallback(src) : undefined;
            },
            renderer: textModeRenderer(function (token) {
                return '<' + tag + '>' + escapeHtml(unescapeEntities(token.text)) + '</' + tag + '>';
            })
        };
    }

    function createSupExtension() {
        return createScriptExtension('superscript', 'sup', SUPERSCRIPT_RE, SUPERSCRIPT_AT_START, null);
    }

    // No space just inside the markers, one line, and no ASCII letter or digit
    // just before the opening pair, so "x==y || z==w" stays as written while
    // CJK text needs no spaces around the markers.
    const MARK_AT_START = new RegExp('^==(?![\\s=])((?:`[^`\\n]*`|[^\\n=`]|=(?!=))*?(?:`[^`\\n]*`|[^\\s=]))==(?:(?=' + MATH + ')|(?![=A-Za-z0-9_]))');

    function createMarkExtension() {
        return {
            name: 'mark',
            level: 'inline',
            start: memoizeStart(function (src) { return src.search(/==(?![\s=])/); }),
            tokenizer: function (src, tokens) {
                const m = MARK_AT_START.exec(src);
                if (!m) { return undefined; }
                const previous = tokens.length ? tokens[tokens.length - 1].raw : '';
                if (/[_=)\]]$/.test(previous) || endsWithAlnum(previous)) { return undefined; }
                return { type: 'mark', raw: m[0], tokens: this.lexer.inlineTokens(m[1]) };
            },
            renderer: function (token) {
                // TOC titles and anchors are built from text, not HTML.
                if (S.inlineTextMode) { return this.parser.parseInline(token.tokens, this.parser.textRenderer); }
                return '<mark>' + this.parser.parseInline(token.tokens) + '</mark>';
            }
        };
    }

    function createSubExtension() {
        return createScriptExtension('subscript', 'sub', SUBSCRIPT_RE, SUBSCRIPT_AT_START, function (src) {
            // marked reads a single tilde pair as strikethrough, so a lone "~"
            // that is no subscript is taken as text here.
            return /^~(?!~)/.test(src) ? { type: 'text', raw: '~', text: '~' } : undefined;
        });
    }

    // [[Note]], [[Note#Heading]], [[Note|Alias]], [[#Heading]]. A page target
    // becomes "<page>.md" unless it names a Markdown file, a local path the host opens;
    // [[#Heading]] stays an in-page fragment. The anchor uses slugify on the source, as
    // heading anchors do.
    function createWikilinkExtension(asWritten) {
        const WIKILINK_RE = /\[\[([^\[\]\n]+)\]\]/;
        // Not before "(" or "[label]": that is a Markdown link with bracketed text.
        // "[[" is the next wikilink.
        const WIKILINK_AT_START = /^(?:\[\[([^\[\]\n]+)\]\])(?!\(|\[(?!\[))/;
        return {
            name: 'wikilink',
            level: 'inline',
            start: memoizeStart(function (src) { return src.search(WIKILINK_RE); }),
            tokenizer: function (src) {
                const m = WIKILINK_AT_START.exec(src);
                if (!m) { return undefined; }
                const body = m[1];
                const pipe = body.indexOf('|');
                const target = pipe === -1 ? body : body.slice(0, pipe);
                let alias = pipe === -1 ? '' : body.slice(pipe + 1).trim();
                const hash = target.indexOf('#');
                const page = (hash === -1 ? target : target.slice(0, hash)).trim();
                const heading = hash === -1 ? '' : target.slice(hash + 1).trim();
                // Ignore inline tags as headings do. A code span containing a tag stays literal.
                function anchorPart(token) {
                    if (token.type === 'html') { return ''; }
                    return token.tokens ? token.tokens.map(anchorPart).join('') : token.raw;
                }
                const anchorText = heading.includes('<') ? this.lexer.inlineTokens(heading).map(anchorPart).join('') : heading;
                const title = unescapeEntities(asWritten(anchorText));
                const slug = slugify(title);
                const localFallback = !page && title && !slug ? title : '';
                const fragment = title ? '#' + (slug || (localFallback ? encodeURIComponent(title) : '')) : '';
                let href;
                if (page) {
                    // encodeURI would keep "?" and ":", which cut the name or read as a scheme.
                    const file = unescapeEntities(asWritten(/\.(?:md|markdown)$/i.test(page) ? page : page + '.md'));
                    href = file.split('/').map(encodeURIComponent).join('/') + fragment;
                } else if (heading) {
                    href = fragment;
                } else {
                    return undefined;
                }
                if (!alias) { alias = page || heading; }
                return { type: 'wikilink', raw: m[0], href: href, text: alias, localFallback };
            },
            renderer: textModeRenderer(function (token) {
                const target = token.localFallback ? ' data-quikan-wikilink-heading="' + escapeHtml(token.localFallback) + '"' : '';
                return '<a href="' + escapeHtml(token.href) + '"' + target + '>' + escapeHtml(unescapeEntities(token.text)) + '</a>';
            })
        };
    }

    Object.assign(P, {
        createEmojiExtension,
        createMarkExtension,
        createSubExtension,
        createSupExtension,
        createWikilinkExtension
    });

})();
