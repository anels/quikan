// The stage before lexing: code, escapes and math are swapped for placeholders.

(function () {
    'use strict';

    const P = window.QuikanParts;
    const { randomToken, replaceCodeSpans } = P;

    const lineBreaks = function (text) { return text.split('\n').length - 1; };

    // The lines of every code block and table, in order, as marked reads them with these extensions.
    // The raws of tokens side by side add up to their text, and a quote, list item or note
    // cuts something off each line but keeps the lines, so counting line breaks is enough.
    // Only where a list or quote inside a quote takes in a line without ">" does marked lose a
    // break; the block is then a line or so further on.
    function blockLines(source, extensions) {
        const found = [];
        const tables = [];
        const lines = source.split('\n');
        const bare = function (text) { return (text || '').replace(/\s+/g, ''); };
        const linesOf = function (token, line) {
            const opener = bare(token.raw.split('\n', 1)[0]);
            const first = line + Math.max(0, [0, 1, 2, 3].findIndex(function (lost) { return bare(lines[line + lost]).endsWith(opener); }));
            return { first: first, last: Math.min(lines.length - 1, first + lineBreaks(token.raw.trimEnd())) };
        };
        const visit = function (tokens, line) {
            for (const token of tokens) {
                if (token.type === 'code') {
                    if (found.length > 0) { line = Math.max(line, found[found.length - 1].last + 1); }
                    const block = linesOf(token, line);
                    line = block.first;
                    found.push({ ...block, fenced: token.codeBlockStyle !== 'indented' });
                } else if (token.type === 'table') {
                    tables.push({ ...linesOf(token, line), columns: token.header.length });
                } else if (token.type === 'list') {
                    let at = line;
                    for (const item of token.items) {
                        visit(item.tokens, at);
                        at += lineBreaks(item.raw);
                    }
                } else if (token.type === 'defList') {
                    let at = line + 1; // after the term
                    for (const definition of token.defTokens) { at = visit(definition, at) + 1; }
                } else if (token.type === 'blockquote' || token.type === 'footnoteDefinition') {
                    visit(token.body || token.tokens, line);
                }
                line += lineBreaks(token.raw);
            }
            return line;
        };
        const lexer = new marked.Lexer(new marked.Marked(...extensions).defaults);
        visit(lexer.blockTokens(source, []), 0);
        return { code: found, tables: tables };
    }

    // A bare address, where a "$" can stand, as in "?$select=id&$filter=x". Brackets count
    // only in pairs, so the ones around the address end it. A "$" right after a letter that is
    // not ASCII belongs to the text around the address: Chinese has no space between them.
    const URL_RE = /(?<![A-Za-z0-9_])(?:(?:https?|ftp):\/\/|www\.)(?:[\p{L}\p{M}\p{N}!#%&'*+,\-./:;=?@\\^_~]|\([^\s()]*\)|\{[^\s{}]*\}|\[[^\s\[\]]*\]|(?<=[!-~])\$)*/giu;

    // `source` has LF line ends and no frontmatter. Each replacement is recorded
    // in `offsetMap`, so later positions still map to the document. `extensions` are
    // the document's block extensions, which decide what is code.
    function stashMathAndCode(source, offsetMap, bracketDelimiters, extensions) {
        let processed = '';
        // Placeholders stand in for code, escapes and math while marked parses the rest. A literal
        // "MDCODE_0_END" in the source would collide with one: in range it is rewritten with another
        // span's content, out of range the restore throws. A random nonce per render prevents that.
        const nonce = randomToken();
        const makePlaceholder = function (kind, index) {
            return `${kind}_${index}_${nonce}_END`;
        };
        const placeholderPattern = function (kinds) {
            return new RegExp(`(?:${kinds})_(\\d+)_${nonce}_END`, 'g');
        };
        // Block-cache keys compare token raws across renders; with the nonce
        // left in, every render would see fresh raws and reuse nothing.
        const cacheRaw = function (raw) { return raw.split(nonce).join(''); };
        // Math placeholders back to the source as written, for text that shows no rendered math.
        const mathPattern = placeholderPattern('MATHBLOCK|MATHINLINE');
        const asWritten = function (text) {
            return text.replace(mathPattern, function (_, i) { return mathBlocks[Number(i)].raw; });
        };

        const mathBlocks = [];

        // Set code aside first: a `$` in a shell snippet such as `cp $f $f.bak`
        // would otherwise be paired up and rendered as math.
        const codeParts = [];
        const fenceParts = new Set(); // the indexes of fenced blocks
        const restoreCodeIn = function (text) {
            return text.replace(placeholderPattern('MDCODE'), function (_, i) {
                return codeParts[Number(i)];
            });
        };
        // The stashing passes change offsets, so each replacement is recorded;
        // the code comes back before lexing, but the passes in between scan the
        // stashed string and their match positions must still map home.
        const stashCodeAt = function (code, offset) {
            // An address can hold a code span that is set aside already.
            codeParts.push(restoreCodeIn(code));
            const placeholder = makePlaceholder('MDCODE', codeParts.length - 1);
            offsetMap.record(offset, code.length, placeholder.length);
            return placeholder;
        };
        // One replace over the whole document; replace records its offsets in the map.
        const runPass = function (pattern, replace) {
            offsetMap.beginPass();
            processed = processed.replace(pattern, replace);
            offsetMap.endPass();
        };
        // A replacer that puts stashed parts back and records the shift.
        const restoreRecorded = function (parts) {
            return function (match, i, offset) {
                const original = parts[Number(i)];
                offsetMap.record(offset, match.length, original.length);
                return original;
            };
        };
        // Blocks first, and the code spans between them: no span reaches over a block.
        const lineStarts = [0];
        for (let nl = source.indexOf('\n'); nl !== -1; nl = source.indexOf('\n', nl + 1)) { lineStarts.push(nl + 1); }
        lineStarts.push(source.length + 1);
        let copied = 0;
        const stashSpansUpTo = function (end) {
            const from = copied;
            processed += replaceCodeSpans(source.slice(from, end), function (code, offset) {
                return stashCodeAt(code, from + offset);
            });
            copied = end;
        };
        const sourceStart = offsetMap.toOriginal(0);
        const { code, tables } = blockLines(source, extensions);
        offsetMap.beginPass();
        for (const block of code) {
            stashSpansUpTo(lineStarts[block.first]);
            copied = lineStarts[block.last + 1] - 1;
            processed += stashCodeAt(source.slice(lineStarts[block.first], copied), lineStarts[block.first]);
            if (block.fenced) { fenceParts.add(codeParts.length - 1); }
        }
        stashSpansUpTo(source.length);
        offsetMap.endPass();

        // A comment is markup up to its end, so a "$" or a "\(" in it pairs with nothing after it.
        // One that starts a line can hold blank lines; one inside a paragraph cannot. The search
        // ends at the next opener, so a page full of unclosed ones is scanned once.
        runPass(/^[ \t>]*<!--(?:-?>|(?:(?!<!--)[^])*?-->)|(?<!\\)<!--(?:-?>|(?:(?!<!--|\n[ \t>]*\n)[^])*?-->)/gm, function (comment, offset) {
            return /[$\\]/.test(comment) ? stashCodeAt(comment, offset) : comment;
        });

        // Set escapes aside too, so `\$` is a literal dollar sign. `\\` is
        // taken first in the same pass, so in `\\$` the `$` still opens math.
        // \[...\] and \(...\) are taken in the same pass, for the same reason:
        // `\\[` is a backslash followed by `[`, not display math. Inside,
        // a backslash and the character after it are read as one unit, so
        // `\\)` does not close. A blank line ends the search, since TeX does
        // not allow one in math either; an unclosed `\[` stays an escape.
        // The search also ends at the next opener of the same kind, so a long
        // paragraph full of unclosed `\[` is scanned once, not once per `\[`.
        const escapeParts = [];
        // The lines of display math in a quote repeat its markers, which are not math.
        const withoutQuoteMarkers = function (expr, offset, text) {
            // Also keeps a long line of formulas from being searched once for each.
            if (expr.indexOf('\n') === -1) { return expr; }
            const line = text.slice(text.lastIndexOf('\n', offset - 1) + 1, offset);
            const depth = /^(?:[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*>)*/.exec(line)[0].split('>').length - 1;
            return depth === 0 ? expr : expr.replace(new RegExp('\\n(?:[ \\t]*>){1,' + depth + '} ?', 'g'), '\n');
        };
        // Restores escapes inside a math expression: a small string, never the
        // document, so no offsets to record.
        const restoreEscapesIn = function (text) {
            return text.replace(placeholderPattern('MDESC'), function (_, i) {
                return escapeParts[Number(i)];
            });
        };
        // Equal formulas share a placeholder: marked compares the labels of links and
        // footnotes, which can hold one.
        const mathIndexes = new Map();
        const stashMath = function (type, expr, raw, offset) {
            const written = function (text) { return restoreCodeIn(restoreEscapesIn(asWritten(text))); };
            const block = { type: type, expr: written(expr), raw: written(raw) };
            const key = [block.type, block.expr, block.raw].join('\u0000');
            if (!mathIndexes.has(key)) { mathIndexes.set(key, mathBlocks.push(block) - 1); }
            const ph = makePlaceholder(type === 'block' ? 'MATHBLOCK' : 'MATHINLINE', mathIndexes.get(key));
            offsetMap.record(offset, raw.length, ph.length);
            return ph;
        };
        const stashDisplay = function (expr, raw, offset, text) {
            // Code goes back in first: the lines of an indented block have markers too.
            return stashMath('block', withoutQuoteMarkers(restoreCodeIn(expr), offset, text).trim(), raw, offset);
        };
        // The content run is capped at 20000 characters: without a bound, a long line
        // with an unclosed \[ makes the lazy alternation backtrack quadratically and
        // stalls the render. Longer bracket content stays literal text.
        const escapePattern = bracketDelimiters
            ? /\\\\|\\\$|\\\[((?:\\[^[\n]|[^\\\n]|\\?\n(?![ \t>]*\n)){1,20000}?)\\\]|\\\(((?:\\[^(\n]|[^\\\n]|\\?\n(?![ \t>]*\n)){1,20000}?)\\\)/g
            : /\\[\\$]/g;
        // The off-state regex has no groups, so arguments from the second one on are the match position and the full text
        const stashPlainEscape = function (esc, offset) {
            escapeParts.push(esc);
            const ph = makePlaceholder('MDESC', escapeParts.length - 1);
            offsetMap.record(offset, esc.length, ph.length);
            return ph;
        };
        const stashEscape = bracketDelimiters
            ? function (esc, display, inline, offset, text) {
                if (display !== undefined) { return stashDisplay(display, esc, offset, text); }
                if (inline !== undefined) { return stashMath('inline', inline, esc, offset); }
                // `\\` and `\$` match no group: a plain escape.
                return stashPlainEscape(esc, offset);
            }
            : stashPlainEscape;
        runPass(escapePattern, stashEscape);
        // Display math ends within its paragraph, as in TeX, so two "$$" in prose do not
        // swallow the headings between them, with or without a blank line. A fenced block
        // inside is code, not math; an indented one is math after a line that marked reads as a
        // heading, such as a lone "=".
        // \text{...} may hold inline math of its own.
        runPass(/\$\$((?:[^$\n\\]|\\(?:text[a-z]*|mbox)\{(?:[^{}\n$]|\$(?!\$)|\{[^{}\n]*\})*\}|\\(?!(?:text[a-z]*|mbox)\{(?:[^{}\n$]|\$(?!\$)|\{[^{}\n]*\})*\})|\n(?![ \t>]*(?:\n|#{1,6}[ \t])))+?)\$\$/g, function (raw, expr, offset, text) {
            const fenced = Array.from(expr.matchAll(placeholderPattern('MDCODE'))).some(function (m) {
                return fenceParts.has(Number(m[1]));
            });
            return fenced ? raw : stashDisplay(expr, raw, offset, text);
        });

        // GitHub's $`...`$: inline math written as a code span.
        runPass(new RegExp('\\$MDCODE_(\\d+)_' + nonce + '_END\\$', 'g'), function (raw, i, offset) {
            const code = /^`([^`]+)`$/.exec(codeParts[Number(i)]);
            return code ? stashMath('inline', code[1], raw, offset) : raw;
        });

        runPass(URL_RE, function (match, offset, text) {
            // Emphasis around an address ends it: the formula in **https://a.com/**$x$ is no part of it.
            const mark = /(?:\*+|~~|)$/.exec(text.slice(Math.max(0, offset - 3), offset))[0];
            const end = mark === '' ? -1 : match.indexOf(mark);
            let url = end === -1 ? match : match.slice(0, end);
            // The "$" that ends an address closes the formula it stands in, as in $a=www.x.com$.
            const opener = url.indexOf('$') === url.length - 1 ? text.lastIndexOf('$', offset - 1) : -1;
            if (offset > 0 && opener !== -1 && /^\$(?!\s)[^\n]*$/.test(text.slice(opener, offset))) { url = url.slice(0, -1); }
            return url.includes('$') ? stashCodeAt(url, offset) + match.slice(url.length) : match;
        });

        // Pandoc's rule for inline math: the opening `$` is followed by a
        // non-space, the closing `$` is preceded by a non-space and not
        // followed by a digit. Prices such as `$7,463 and $356` stay text.
        // So `$HOME/$USER` in prose is a formula. A code span and an address bind tighter
        // than "$", so neither is inside a match. In a table row a "|" ends the cell, unless it
        // is written as "\|" or gives the row more cells than the table has, as in |$P(A|B)$|0.3|.
        const inlineMath = function (any, last) {
            return new RegExp('\\$(?=[^\\s$])((?:(?!MDCODE_\\d+_' + nonce + ')' + any + ')*?' + last + ')\\$(?!\\d)', 'g');
        };
        const inText = inlineMath('[^$\\n]', '[^\\s$]');
        const inRow = inlineMath('(?:\\\\\\||[^$|\\n])', '(?:\\\\\\||[^\\s$|])');
        const cellsIn = function (line) {
            const row = line.replace(/^(?:[\s>]|[-*+]\s|\d+[.)]\s)*/, '').trimEnd().replace(/\\\|/g, '');
            return row.replace(/^\||\|$/g, '').split('|').length;
        };
        // Where the rows start now, and the columns of their table. Their lines are known in the source.
        const rows = new Map();
        let table = 0;
        let start = 0;
        do {
            const at = offsetMap.toOriginal(start) - sourceStart;
            while (table < tables.length && at >= lineStarts[tables[table].last + 1]) { table += 1; }
            if (table === tables.length) { break; }
            if (at >= lineStarts[tables[table].first]) { rows.set(start, tables[table].columns); }
            start = processed.indexOf('\n', start) + 1;
        } while (start > 0);
        runPass(/[^\n]+/g, function (line, offset) {
            return line.replace(rows.has(offset) && cellsIn(line) <= rows.get(offset) ? inRow : inText, function (raw, expr, at) {
                return stashMath('inline', expr, raw, offset + at);
            });
        });

        // marked turns the restored `\$` into `$` and `\\` into `\`. An address can hold escapes.
        runPass(placeholderPattern('MDCODE'), restoreRecorded(codeParts));
        runPass(placeholderPattern('MDESC'), restoreRecorded(escapeParts));

        return { processed, mathBlocks, nonce, mathPattern, asWritten, cacheRaw };
    }

    Object.assign(P, { stashMathAndCode });
})();
