(function () {
    'use strict';

    const P = window.QuikanParts;
    const S = P.state;
    const { escapeHtml, escapeRegExp, uiText } = P;

    // marked.walkTokens collects return values with concat, which copies once
    // per token (quadratic in token count). Walk in the same order without
    // collecting values.
    function forEachToken(tokens, visit) {
        tokens.forEach(function (token) {
            visit(token);
            if (token.type === 'table') {
                token.header.forEach(function (cell) { forEachToken(cell.tokens, visit); });
                token.rows.forEach(function (row) {
                    row.forEach(function (cell) { forEachToken(cell.tokens, visit); });
                });
            } else if (token.type === 'list') {
                forEachToken(token.items, visit);
            } else if (token.type === 'defList') {
                forEachToken(token.termTokens, visit);
                token.defTokens.forEach(function (tokens) { forEachToken(tokens, visit); });
            } else if (token.type !== 'image' && token.tokens) { // alt text draws no elements
                forEachToken(token.tokens, visit);
            }
        });
    }

    // marked matches its block rules against the whole rest of the document. Older WebKit (18, on
    // macOS 15) goes through all of it for some of them, even after ^, which is quadratic.
    // A sticky rule is tried at the start only.
    for (const rules of Object.values(marked.Lexer.rules.block)) {
        for (const [name, rule] of Object.entries(rules)) {
            if (!(rule instanceof RegExp) || rule.source[0] !== '^') { continue; }
            const sticky = new RegExp(rule, rule.flags + 'y');
            sticky.exec = function (src) {
                this.lastIndex = 0; // a match leaves it at its end
                return RegExp.prototype.exec.call(this, src);
            };
            rules[name] = sticky;
        }
    }

    // The start of a line that necessarily ends a marked paragraph (just after
    // the previous newline). Same as the part of vendor/marked.min.js's GFM
    // paragraph rules that replaces lines that cannot continue a paragraph:
    // blank lines (including whitespace-only lines; a tab-only line does not
    // end a paragraph), headings, quotes, code fences, and lists. Stopping on
    // any other line would miss definitions further back.
    const PARAGRAPH_END = /\n(?: *(?:\n|$)| {0,3}#{1,6}(?:\s|$)| {0,3}>| {0,3}(?:`{3,}(?=[^`\n]*\n)|~{3,})[^\n]*\n| {0,3}(?:[*+-]|1[.)]) )/;

    // src up to the next line that certainly ends a paragraph (scanning the
    // whole rest of the document per paragraph is quadratic).
    function paragraphOf(src) {
        const end = src.search(PARAGRAPH_END);
        return end === -1 ? src : src.slice(0, end + 1);
    }

    // Lexes a definition's body, which lays out as paragraphs even inside a list.
    function bodyTokens(lexer, lines) {
        const top = lexer.state.top;
        lexer.state.top = true;
        const tokens = lexer.blockTokens(lines.join('\n'), []);
        lexer.state.top = top;
        return tokens;
    }

    // The start of another block, which must not be absorbed as a continuation of a footnote definition
    const FOOTNOTE_BLOCK_START = /^ {0,3}(?:#{1,6}(?:\s|$)|>|[-*+](?:\s|$)|\d{1,9}[.)](?:\s|$)|`{3,}|~{3,}|\[\^[^\]\s]+\]:|(?:\*[ \t]*){3,}$|(?:-[ \t]*){3,}$|(?:_[ \t]*){3,}$)/;

    // Definitions may appear anywhere; notes are numbered in reference order
    // and listed at the end. Footnote ids contain ":", which slugify never
    // produces, so they cannot collide with heading anchors.
    function createFootnoteExtension() {
        const footnotes = new Map(); // lowercased label → { tokens, number, refCount }
        const numbered = [];         // in number order

        const labelKey = function (label) { return label.toLowerCase(); };
        const refId = function (fn, n) {
            return n === 1 ? `fnref:${fn.number}` : `fnref:${fn.number}:${n}`;
        };

        const definition = {
            name: 'footnoteDefinition',
            level: 'block',
            // When a definition line starts mid-paragraph, cut the paragraph
            // there. marked hands over the string minus its first character,
            // so treat only a position right after a newline as the start of a
            // line; returning a mid-line position would split paragraphs like
            // "text[^1]: continued".
            start: function (src) {
                const m = /\n {0,3}\[\^[^\]\s]+\]:/.exec(paragraphOf(src));
                return m ? m.index + 1 : undefined;
            },
            tokenizer: function (src) {
                const head = /^ {0,3}\[\^([^\]\s]+)\]:[ \t]*/.exec(src);
                if (!head) { return undefined; }

                // The rest of the first line, lines indented four or more
                // spaces (blank lines between them included), and the lines of
                // the paragraph's lazy continuation form the definition body.
                const lines = [];
                let pendingBlanks = 0;
                let rawLength = head[0].length; // the head alone, at the end of the file
                let pos = head[0].length;
                while (pos < src.length) {
                    const nl = src.indexOf('\n', pos);
                    const next = nl === -1 ? src.length : nl + 1;
                    const line = src.slice(pos, nl === -1 ? src.length : nl);
                    if (lines.length === 0) {
                        lines.push(line);
                    } else if (/^[ \t]*$/.test(line)) {
                        pendingBlanks += 1;
                        pos = next;
                        continue;
                    } else if (/^(?: {4}|\t)/.test(line)) {
                        for (; pendingBlanks > 0; pendingBlanks--) { lines.push(''); }
                        lines.push(line.replace(/^(?: {4}|\t)/, ''));
                    } else if (pendingBlanks === 0 && lines[lines.length - 1] !== '' &&
                               !FOOTNOTE_BLOCK_START.test(line)) {
                        lines.push(line);
                    } else {
                        break;
                    }
                    rawLength = next;
                    pos = next;
                }

                const tokens = bodyTokens(this.lexer, lines);

                // When the same label is defined twice, the first definition wins
                const key = labelKey(head[1]);
                if (!footnotes.has(key)) {
                    footnotes.set(key, { tokens: tokens, number: 0, refCount: 0 });
                }
                // `body` is only there so hasCodeBlock can see code in a note.
                return { type: 'footnoteDefinition', raw: src.slice(0, rawLength), body: tokens };
            },
            renderer: function () { return ''; }
        };

        // References without definitions stay as literal text, not handled by
        // the extension. Blocks are all read before inlines, so a definition
        // placed after its reference is still known.
        const reference = {
            name: 'footnoteRef',
            level: 'inline',
            tokenizer: function (src) {
                const m = /^\[\^([^\]\s]+)\]/.exec(src);
                if (!m || !footnotes.has(labelKey(m[1]))) { return undefined; }
                return { type: 'footnoteRef', raw: m[0], key: labelKey(m[1]) };
            },
            // A reference in a heading is rendered twice (HTML and TOC string),
            // so numbers are assigned beforehand in processAllTokens. The TOC
            // title leaves the number out; the anchor keeps the raw "[^1]".
            renderer: function (token) {
                if (S.inlineTextMode === 'title') { return ''; }
                if (S.inlineTextMode === 'anchor') { return token.raw; }
                return `<sup class="footnote-ref"><a href="#fn:${token.number}" id="${token.id}" data-footnote-ref>${token.number}</a></sup>`;
            }
        };

        // Count references in the body from the top, then references inside footnotes in footnote order
        const numberReferences = function (tokens) {
            const visit = function (token) {
                if (token.type !== 'footnoteRef') { return; }
                const fn = footnotes.get(token.key);
                if (fn.number === 0) {
                    numbered.push(fn);
                    fn.number = numbered.length;
                }
                fn.refCount += 1;
                token.number = fn.number;
                token.id = refId(fn, fn.refCount);
            };
            forEachToken(tokens, visit);
            // References inside footnotes can raise the count, so re-read the length each time
            for (let i = 0; i < numbered.length; i++) {
                forEachToken(numbered[i].tokens, visit);
            }
        };

        // Renders the token processAllTokens appends last.
        const list = {
            name: 'footnotes',
            renderer: function () {
                if (numbered.length === 0) { return ''; }
                const parser = this.parser;
                const items = numbered.map(function (fn) {
                    let backrefs = '';
                    // So screen readers can tell which reference to return to,
                    // number backlinks "1-2" and so on from the second one
                    // (as GitHub does).
                    for (let n = 1; n <= fn.refCount; n++) {
                        const sup = n === 1 ? '' : `<sup>${n}</sup>`;
                        const label = n === 1 ? `${fn.number}` : `${fn.number}-${n}`;
                        backrefs += ` <a href="#${refId(fn, n)}" class="footnote-backref" data-footnote-backref aria-label="${escapeHtml(uiText('backToReference', label))}">↩${sup}</a>`;
                    }
                    // The back link goes at the end of the last paragraph (as GitHub does)
                    const body = parser.parse(fn.tokens);
                    const lastParagraphEnd = /<\/p>\n?$/;
                    const html = lastParagraphEnd.test(body)
                        ? body.replace(lastParagraphEnd, `${backrefs}</p>\n`)
                        : `${body}<p>${backrefs.trim()}</p>\n`;
                    return `<li id="fn:${fn.number}">\n${html}</li>\n`;
                });
                // A heading for screen readers only (not shown on screen); left out of the TOC
                return `<section class="footnotes" data-footnotes>\n<h2 class="sr-only">${escapeHtml(uiText('footnotes'))}</h2>\n<ol>\n${items.join('')}</ol>\n</section>\n`;
            }
        };

        return {
            extensions: [definition, reference, list],
            definitionLabels: () => Array.from(footnotes.keys()),
            hooks: {
                processAllTokens: function (tokens) {
                    numberReferences(tokens);
                    tokens.push({ type: 'footnotes', raw: '' });
                    return tokens;
                }
            }
        };
    }

    // The inline tokens for the source from one offset to another. Plain text can be cut, and
    // a line break that is cut goes; null when an offset falls inside any other token.
    function rawRange(tokens, from, to) {
        const range = [];
        let at = 0;
        for (const token of tokens) {
            const start = Math.max(from - at, 0);
            const end = Math.min(to - at, token.raw.length);
            at += token.raw.length;
            if (start >= end) { continue; }
            if (end - start === token.raw.length) { range.push(token); continue; }
            if (token.type === 'br') { continue; }
            if (token.type !== 'text' || token.tokens) { return null; }
            const raw = token.raw.slice(start, end);
            range.push({ type: 'text', raw: raw, text: raw });
        }
        return range;
    }

    // HTML in these tokens as text to read, not markup.
    function withHtmlAsText(tokens) {
        return tokens.map(function (token) {
            if (token.type === 'html') { return { type: 'text', raw: token.raw, text: escapeHtml(token.raw), escaped: true }; }
            // Text between code tags is "escaped", which would let markup in it through.
            const copy = Object.assign({}, token, { escaped: false });
            if (token.tokens) { copy.tokens = withHtmlAsText(token.tokens); }
            return copy;
        });
    }

    // GitHub alerts: a blockquote opening with [!NOTE], [!TIP], [!IMPORTANT],
    // [!WARNING] or [!CAUTION]; text after the type is a custom title, with
    // inline Markdown but no HTML. GitHub
    // does not render nested alerts, so processAllTokens marks the top-level
    // blockquotes and the renderer falls back to a plain quote for the rest.
    function createCalloutExtension() {
        const CALLOUT_HEAD = /^ {0,2}\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*([^\n]*)/i;
        const icon = function (d) {
            return '<svg class="callout-icon" viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true">'
                + '<path fill-rule="evenodd" d="' + d + '"></path></svg>';
        };
        const ICONS = {
            note: icon('M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8Zm6.5-.25a.75.75 0 0 1 .75-.75h.5a.75.75 0 0 1 .75.75v5.5a.75.75 0 0 1-1.5 0v-5.5ZM8 4.75a.75.75 0 1 1 0 1.5.75.75 0 0 1 0-1.5Z'),
            tip: icon('M8 1.5c-2.363 0-4 1.69-4 3.75 0 .984.424 1.89 1.12 2.634.29.311.487.593.592.83.103.23.163.454.163.686v.25h4.25v-.25c0-.232.06-.455.163-.687.105-.236.302-.518.592-.83C11.576 7.141 12 6.235 12 5.25c0-2.06-1.637-3.75-4-3.75ZM2.5 5.25C2.5 2.21 4.974 0 8 0s5.5 2.21 5.5 5.25c0 1.42-.61 2.63-1.347 3.42-.274.294-.47.505-.57.673-.09.157-.083.263-.083.407v.75H5.5v-.75c0-.144.007-.25-.083-.407a3.72 3.72 0 0 0-.57-.673C4.11 7.88 3.5 6.67 3.5 5.25ZM5 13h6v1a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-1Z'),
            important: icon('M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8Zm7.25-3.25a.75.75 0 0 1 1.5 0v4.5a.75.75 0 0 1-1.5 0v-4.5ZM8 12.5a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z'),
            warning: icon('M6.457 1.047c.659-1.234 2.427-1.234 3.086 0l6.082 11.378A1.75 1.75 0 0 1 14.083 15H1.917a1.75 1.75 0 0 1-1.543-2.575L6.457 1.047ZM8 5a.75.75 0 0 1 .75.75v2.5a.75.75 0 0 1-1.5 0v-2.5A.75.75 0 0 1 8 5Zm1 6a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z'),
            caution: icon('M4.47.22A.75.75 0 0 1 4.96 0h6.08c.185 0 .36.068.495.192l4.253 3.946c.144.133.212.317.212.5v6.724a.75.75 0 0 1-.244.553l-4.253 3.946a.75.75 0 0 1-.51.192H4.96a.75.75 0 0 1-.51-.192L.205 11.915a.75.75 0 0 1-.205-.553V4.638c0-.183.068-.367.212-.5L4.47.22ZM8 4a.75.75 0 0 1 .75.75v3.5a.75.75 0 0 1-1.5 0v-3.5A.75.75 0 0 1 8 4Zm0 8a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z')
        };
        return {
            extensions: [{
                name: 'blockquote',
                level: 'block',
                renderer: function (token) {
                if (S.inlineTextMode || !token.calloutTopLevel) { return false; }
                const first = token.tokens && token.tokens[0];
                if (!first || first.type !== 'paragraph') { return false; }
                const head = first.tokens && first.tokens[0];
                if (!head || head.type !== 'text') { return false; }
                const match = CALLOUT_HEAD.exec(/^[^\n]*/.exec(first.text)[0]);
                if (!match) { return false; }

                // The head always spans the whole first line, so the title's inline
                // tokens end there and the body's start at the line break after it.
                const titleTokens = rawRange(first.tokens, match[0].length - match[2].length, match[0].trimEnd().length);
                const trimmed = rawRange(first.tokens, match[0].length, Infinity);
                // A link, code or the like that starts in the head and ends below it: keep the quote plain.
                if (!titleTokens || !trimmed) { return false; }

                // The line break between the head and the body is not body content
                while (trimmed.length > 0) {
                    const part = trimmed[0];
                    if (part.type === 'br') { trimmed.shift(); continue; }
                    if (part.type === 'text') {
                        const rest = part.raw.replace(/^[\r\n]+/, '');
                        if (rest !== part.raw) { part.raw = rest; part.text = rest; }
                        if (part.raw === '') { trimmed.shift(); continue; }
                    }
                    break;
                }

                const hasBody = trimmed.some(function (part) {
                    return part.type === 'br' || part.raw.trim() !== '';
                });
                if (hasBody) {
                    const text = trimmed.map(function (part) { return part.raw; }).join('');
                    first.tokens = trimmed;
                    first.raw = text;
                    first.text = text;
                } else {
                    token.tokens = token.tokens.slice(1);
                }

                const title = titleTokens.length > 0
                    ? this.parser.parseInline(withHtmlAsText(titleTokens))
                    : escapeHtml(uiText(match[1].toLowerCase()));
                const body = this.parser.parse(token.tokens);
                return '<div class="callout callout-' + match[1].toLowerCase() + '">\n'
                    + '<p class="callout-title">' + ICONS[match[1].toLowerCase()]
                    + '<span>' + title + '</span></p>\n'
                    + body
                    + '</div>\n';
                }
            }],
            hooks: {
                processAllTokens: function (tokens) {
                    tokens.forEach(function (token) {
                        if (token.type === 'blockquote') { token.calloutTopLevel = true; }
                    });
                    return tokens;
                }
            }
        };
    }

    // Definition lists ("Term\n: Definition"): the term is the single line
    // before the first `: `; further non-blank lines fold into the definition
    // until a blank line or a block start. start() cuts a paragraph like
    // "Intro\nTerm\n: def" before the term, so the tokenizer never guesses.
    const DEF_MARKER = /^ {0,3}:(?:[ \t]+|$)/;
    // Block starts that end a definition, and lines that cannot be a term.
    // The footnote set plus the `: ` marker itself (a `[` line is kept out on
    // purpose: "[text]:" is link-reference syntax, "*[text]:" is an
    // abbreviation).
    const DEF_BLOCK_END = /^ {0,3}(?:#{1,6}(?:\s|$)|>|[-*+](?:\s|$)|\d{1,9}[.)](?:\s|$)|`{3,}|~{3,}|\[|(?:\*[ \t]*){3,}$|(?:-[ \t]*){3,}$|(?:_[ \t]*){3,}$|:(?:[ \t]+|$))/;

    function createDefinitionListExtension() {
        const definition = {
            name: 'defList',
            level: 'block',
            start: function (src) {
                const paragraph = paragraphOf(src);
                const marker = /\n {0,3}:(?:[ \t]+|$)/.exec(paragraph);
                if (!marker) { return undefined; }
                const nl = paragraph.slice(0, marker.index).lastIndexOf('\n');
                // -1: the term is src's first line, which the tokenizer matches itself
                return nl === -1 ? undefined : nl + 1;
            },
            tokenizer: function (src) {
                const nl = src.indexOf('\n');
                if (nl === -1) { return undefined; }
                const termLine = src.slice(0, nl);
                if (/^(?: {4}| *\t|[ \t]*$)/.test(termLine) || DEF_BLOCK_END.test(termLine)) { return undefined; }

                const defs = [];
                let pos = nl + 1;
                let rawLength = 0;
                let fence = null; // the open fence of a code block that starts on a definition line
                for (;;) {
                    const end = src.indexOf('\n', pos);
                    const next = end === -1 ? src.length : end + 1;
                    const line = src.slice(pos, end === -1 ? src.length : end);
                    const isBlank = /^[ \t]*$/.test(line);
                    if (fence && (isBlank || /^[ \t]/.test(line))) {
                        const code = line.replace(fence.indent, '');
                        defs[defs.length - 1].push(code);
                        if (fence.end.test(code)) { fence = null; }
                        if (!isBlank) { rawLength = next; }
                        pos = next;
                        if (end === -1) { break; }
                        continue;
                    }
                    fence = null;
                    if (DEF_MARKER.test(line)) {
                        defs.push([line.replace(/^ {0,3}:[ \t]?/, '')]);
                        const opener = /^( {0,3}:[ \t]*)(`{3,}(?=[^`]*$)|~{3,})/.exec(line);
                        if (opener) {
                            fence = {
                                indent: new RegExp('^[ \\t]{0,' + opener[1].length + '}'),
                                end: new RegExp('^ {0,3}' + opener[2] + opener[2].charAt(0) + '*[ \\t]*$')
                            };
                        }
                    } else if (isBlank || DEF_BLOCK_END.test(line)) {
                        break;
                    } else if (defs.length === 0) {
                        return undefined;
                    } else {
                        defs[defs.length - 1].push(line);
                    }
                    rawLength = next;
                    pos = next;
                    if (end === -1) { break; }
                }
                if (defs.length === 0) { return undefined; }
                // A trailing newline is a separator in marked's token stream;
                // keeping it in raw would put the following blank line inside
                // the block for the scroll-sync line map.
                if (rawLength > 0 && src[rawLength - 1] === '\n') { rawLength -= 1; }

                // Queued like other inline text: a link may be defined further down.
                const termTokens = this.lexer.inline(termLine);
                const defTokens = defs.map(function (lines) { return bodyTokens(this.lexer, lines); }, this);
                return { type: 'defList', raw: src.slice(0, rawLength), termTokens: termTokens, defTokens: defTokens };
            },
            renderer: function (token) {
                const parser = this.parser;
                const defs = token.defTokens.map(function (t) {
                    return '<dd>\n' + parser.parse(t) + '</dd>';
                }).join('\n');
                return '<dl>\n<dt>' + parser.parseInline(token.termTokens) + '</dt>\n' + defs + '\n</dl>\n';
            }
        };
        return { extensions: [definition] };
    }

    // *[HTML]: HyperText Markup Language. applyAbbreviations wraps occurrences
    // after sanitizing, because marked has no inline hook that reaches text
    // from other renderers. The first definition of a label wins.
    function createAbbreviationExtension(asWritten) {
        const abbreviations = [];
        const definition = {
            name: 'abbreviationDefinition',
            level: 'block',
            start: function (src) {
                const m = /\n {0,3}\*\[[^\]\n]+\]:/.exec(paragraphOf(src));
                return m ? m.index + 1 : undefined;
            },
            tokenizer: function (src) {
                // No end anchor: the tokenizer sees the rest of the document, not just this line
                const head = /^ {0,3}\*\[([^\]\n]+)\]:[ \t]*([^\n]*)/.exec(src);
                if (!head) { return undefined; }
                const abbr = asWritten(head[1]);
                if (!abbreviations.some(function (a) { return a.abbr === abbr; })) {
                    abbreviations.push({ abbr: abbr, title: asWritten(head[2].trim()) });
                }
                const nl = src.indexOf('\n', head[0].length);
                return { type: 'abbreviationDefinition', raw: nl === -1 ? src : src.slice(0, nl + 1) };
            },
            renderer: function () { return ''; }
        };
        return {
            abbreviations: abbreviations,
            extensions: [definition]
        };
    }

    const ABBR_SKIP_SELECTOR = 'pre, code, .katex, .mermaid, script, style, abbr, .sr-only, svg';

    // The abbr element goes in after the text node is split, so a later
    // definition sees already-split nodes and cannot wrap inside another
    // abbreviation. Where matches overlap, the first one wins, and of those
    // that start together the longest. They are applied last to first so
    // earlier offsets in the same node stay valid.
    // `roots` are the parts of the page that were just drawn: in a part already done, the text
    // beside an abbreviation would now pass for a word of its own.
    function applyAbbreviations(roots, abbreviations) {
        const patterns = abbreviations.map(function (a) {
            return {
                abbr: a.abbr,
                title: a.title,
                re: new RegExp('(?<![\\p{L}\\p{N}_])' + escapeRegExp(a.abbr) + '(?![\\p{L}\\p{N}_])', 'gu')
            };
        });
        const nodes = [];
        for (const root of roots) {
            const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
            for (let node = root.nodeType === 3 ? root : walker.nextNode(); node; node = walker.nextNode()) {
                if (!node.parentElement.closest(ABBR_SKIP_SELECTOR)
                    && patterns.some(function (p) { return node.data.includes(p.abbr); })) { nodes.push(node); }
            }
        }
        for (const node of nodes) {
            const matches = [];
            for (const p of patterns) {
                p.re.lastIndex = 0;
                let m;
                while ((m = p.re.exec(node.data)) !== null) {
                    matches.push({ start: m.index, end: m.index + m[0].length, title: p.title, text: m[0] });
                    p.re.lastIndex = m.index + m[0].length;
                }
            }
            matches.sort(function (a, b) { return a.start - b.start || b.end - a.end; });
            const chosen = [];
            for (const match of matches) {
                if (chosen.length === 0 || match.start >= chosen[chosen.length - 1].end) { chosen.push(match); }
            }
            for (const match of chosen.reverse()) {
                node.splitText(match.end);
                const piece = node.splitText(match.start);
                const abbr = document.createElement('abbr');
                abbr.title = match.title;
                abbr.textContent = match.text;
                piece.parentNode.replaceChild(abbr, piece);
            }
        }
    }

    Object.assign(P, {
        applyAbbreviations,
        createAbbreviationExtension,
        createCalloutExtension,
        createDefinitionListExtension,
        forEachToken,
        createFootnoteExtension
    });

})();
