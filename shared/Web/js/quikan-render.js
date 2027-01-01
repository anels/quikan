// renderContentHeld stays one function: its helpers close over one render's tokens and math table.

(function () {
    'use strict';

    const P = window.QuikanParts;
    const S = P.state;
    const { COPY_NONCE, OffsetMap, SYNC_HIGHLIGHT_LIMIT, anchorsShifted, applyAbbreviations, buildBlockLineMap, cancelSettle, captureAnchors, clearBlockCache, createAbbreviationExtension, createCalloutExtension, createDefinitionListExtension, createEmojiExtension, createFootnoteExtension, createMarkExtension, createSubExtension, createSupExtension, createWikilinkExtension, digest, drawDiagrams, ensureShiki, escapeHtml, fillTOCHolds, frontMatterOf, hasCodeBlock, highlightCode, holdReadingPosition, keepDetailsState, notifyHeadings, plainCodeBlock, postToHost, randomToken, refreshSearch, registerPendingHighlights, releaseWhenDrawn, restoreAnchors, restoreFolds, rewriteLocalResources, sanitizeHTML, showFrontMatter, shownFrontMatter, showUnclosedTags, slugify, stashMathAndCode, unescapeEntities, withTOCHolds, wrapperRanges } = P;

    // Headings of the render #content is showing, re-reported when a render
    // keeps the previous content. Null until this page has drawn one, so a
    // freshly loaded page never reports an empty list over the sidebar.
    let displayedHeadings = null;

    let redrawGeneration = 0;
    // The newest render that has written #content; an older one must not overwrite it.
    let drawnGeneration = 0;
    // The S.documentEpoch of the render on the page.
    let drawnEpoch = 0;
    let exportRevision = null;

    // Clears the host's crash-loop guard. hasDiagrams is read from the page, not
    // the source (a kept-back render still shows the old content), so the host
    // knows a light/dark switch must redraw.
    function notifyRenderComplete(revision = null) {
        exportRevision = revision;
        const contentEl = document.getElementById('content');
        // Set before the handler guard: the hold decision needs it even where
        // no renderComplete handler is registered.
        contentHasDiagrams = contentEl.querySelector('.mermaid') !== null;
        postToHost('renderComplete', { hasDiagrams: contentHasDiagrams, revision });
    }

    // Cached so a keystroke need not query (and force layout) to decide on a hold.
    let contentHasDiagrams = false;

    // Exceptions are caught by setContent. The position is held before any wait, so a
    // navigation right after setContent is kept; the last render to finish, or its diagrams,
    // releases it, even after a throw. Only a page with drawn diagrams shrinks when replaced,
    // so only then (or during a hold) is it held: a hold costs two forced layouts per keystroke.
    async function renderContent(markdown) {
        const contentEl = document.getElementById('content');
        cancelSettle();
        const generation = ++redrawGeneration;
        // Without a hold the release below finds nothing held and does nothing.
        if (S.heldPosition !== null || contentHasDiagrams) { holdReadingPosition(contentEl); }
        S.pendingRenders += 1;
        P.forgetDrawn();
        try {
            await renderContentHeld(markdown, contentEl, generation);
        } finally {
            S.pendingRenders -= 1;
            releaseWhenDrawn(contentEl);
        }
    }

    // The block extensions a document needs, built for one reading of it; those it cannot use
    // are left out. Definitions can stand in quotes, lists and notes too. asWritten puts the
    // source of math back.
    function documentExtensions(source, asWritten) {
        // Looked for from the end of the label: tried from its start, a line of open ones stalls.
        const hasFootnotes = /\](?<=\[\^[^\]\s]+\]):/.test(source);
        const abbreviation = /\](?<=\*\[[^\]\n]+\]):/.test(source) ? createAbbreviationExtension(asWritten) : null;
        const definitionList = /(?:^|\n)[ \t>]*:(?:[ \t]+|$)/.test(source) ? createDefinitionListExtension() : null;
        const footnote = hasFootnotes ? createFootnoteExtension() : null;
        return { footnote, abbreviation, extensions: [abbreviation, definitionList, footnote].filter(Boolean) };
    }

    async function renderContentHeld(markdown, contentEl, generation) {
        // Capture before any await: another request can arrive while Shiki loads.
        const revision = S.currentRevision;
        const documentEpoch = S.documentEpoch;
        const bracketDelimiters = S.mathBracketDelimiters;
        // Keeps the split markers unforgeable, even by a document that contains marker markup.
        const boundaryNonce = randomToken();
        let topTokens = null;
        // The index of the first token of each block of the page.
        let groupStarts = [];
        let renderCacheValid = false;
        let renderAbbrSignature = '';
        let referenceSignature = '';
        let skipWork = null;
        let freshCodeCount = 0;

        // marked reads CRLF as LF, so every pass and the line map have to as well.
        markdown = markdown.replace(/\r\n?/g, '\n');

        // A leading `---` frontmatter block is metadata, not content: marked
        // would draw it as a thematic break plus a paragraph of YAML. Strip
        // it first so every later pass and the line map see the same text.
        const offsetMap = new OffsetMap();
        let processed = markdown;
        offsetMap.beginPass();
        const frontMatter = frontMatterOf(processed);
        if (frontMatter) {
            offsetMap.record(0, frontMatter.raw.length, 0);
            processed = processed.slice(frontMatter.raw.length);
        }
        const shownYaml = frontMatter && S.frontMatterShown ? frontMatter.yaml : null;
        offsetMap.endPass();

        if (S.themeLoading) { await S.themeLoading; }
        if (generation < drawnGeneration) { return; }

        const headingsRef = [];
        // Duplicate headings would share one id and only one would be
        // reachable, so "-1" and "-2" are appended from the second one, as
        // GitHub does.
        const usedAnchors = new Set();
        const lastNumbers = new Map();
        const uniqueSlug = function (base) {
            let anchor = base;
            let n = lastNumbers.get(base) || 0;
            while (usedAnchors.has(anchor)) {
                n += 1;
                anchor = `${base}-${n}`;
            }
            usedAnchors.add(anchor);
            lastNumbers.set(base, n);
            return anchor;
        };
        const renderer = new marked.Renderer();

        // The TOC title shows the emoji; the anchor is built from the shortcode
        // text, matching in-document links. marked's renderer.heading gets only
        // the rendered string, so this extension takes the token.
        const headingExtension = {
            name: 'heading',
            renderer: function (token) {
                const parser = this.parser;
                const plainText = function (mode) {
                    S.inlineTextMode = mode;
                    // Inline HTML is markup, not part of the title; code shows as written.
                    parser.textRenderer.html = function () { return ''; };
                    parser.textRenderer.codespan = function (span) { return span.text.replace(/&/g, '&amp;'); };
                    try {
                        return unescapeEntities(asWritten(parser.parseInline(token.tokens, parser.textRenderer)));
                    } finally {
                        // The parser goes on to draw the rest of the document.
                        delete parser.textRenderer.html;
                        delete parser.textRenderer.codespan;
                        S.inlineTextMode = null;
                    }
                };
                const level = token.depth;
                const text = parser.parseInline(token.tokens);
                const title = plainText('title');
                // A punctuation-only heading slugs to ""; without a fallback
                // its TOC entry would scroll to the top of the document.
                const slug = slugify(plainText('anchor'));
                const anchor = uniqueSlug(slug || `heading-${headingsRef.length + 1}`);
                headingsRef.push({ level: level, title: title, anchor: anchor });
                return `<h${level} id="${anchor}">${text}</h${level}>\n`;
            }
        };

        const stash = stashMathAndCode(processed, offsetMap, bracketDelimiters, documentExtensions(processed, String).extensions);
        const { mathBlocks, nonce, mathPattern, asWritten, cacheRaw } = stash;
        processed = stash.processed;

        // Lines can turn into code once the math above them is lifted out, so theirs goes back in.
        renderer.code = function (token) {
            const code = asWritten(token.text);
            const lang = (token.lang || '').split(/\s+/)[0];
            if (lang.toLowerCase() === 'mermaid') {
                return `<div class="mermaid">${escapeHtml(code)}</div>`;
            }
            if (skipWork.has(token.__quikanTop)) {
                // The block is expected to be reused from the previous render, so skip
                // the expensive highlight; if it is rebuilt after all, the queue does it.
                return plainCodeBlock(code, lang, true);
            }
            const deferred = freshCodeCount++ >= SYNC_HIGHLIGHT_LIMIT;
            return highlightCode(code, lang, deferred);
        };

        // Alt text is plain text, as a title in the outline is.
        renderer.image = function (token) {
            const mode = S.inlineTextMode;
            S.inlineTextMode = mode || 'title';
            this.parser.textRenderer.html = function () { return ''; };
            try {
                return marked.Renderer.prototype.image.call(this, token);
            } finally {
                delete this.parser.textRenderer.html;
                S.inlineTextMode = mode;
            }
        };

        // Rebuilt per render: footnote numbers and definitions belong to the document.
        const { footnote, abbreviation: abbreviationExtension, extensions: documentOnes } = documentExtensions(processed, asWritten);
        const markedExtensions = [
            ...documentOnes,
            { extensions: [createEmojiExtension(), createSupExtension(), createSubExtension(), createMarkExtension(), createWikilinkExtension(asWritten), headingExtension] },
            createCalloutExtension(),
        ];
        // What a top-level token renders from: its source, with the math its placeholders stand
        // for (their numbers say nothing about the formula) and, where "[" may refer to one, the
        // link and footnote definitions elsewhere in the document.
        const keyText = function (text) {
            // Any case: marked lowercases the labels of link definitions.
            return cacheRaw(text.replace(new RegExp(mathPattern.source, 'gi'), function (_, i) {
                return '\u0001' + mathBlocks[Number(i)].type + mathBlocks[Number(i)].raw;
            }));
        };
        const tokenKey = function (token) {
            const refers = token.type !== 'code' && token.raw.includes('[');
            return token.type + '\u0000' + keyText(token.raw) + (refers ? referenceSignature : '');
        };
        // The parser moves what follows an open table in front of it, so later text can change
        // what an earlier block renders to while that block's source stays the same.
        const tableMarkup = /<(?:table|caption|colgroup|col|thead|tbody|tfoot|tr|td|th)\b/i;
        const rendersAsBefore = function (block, group) {
            return block.htmlKey === group.htmlKey || topTokens.slice(group.from, group.to).some(function (token) {
                return skipWork.has(token.__quikanTop);
            });
        };
        // A theme change leaves text blocks as they are but not the colours Mermaid baked into
        // its diagrams, so those have to be drawn again.
        const stillValid = function (block) {
            return S.blockCache.darkDiagrams === S.mermaidThemeIsDark || !block.nodes.some(function (node) {
                return node.nodeType === 1 && (node.matches('.mermaid') || node.querySelector('.mermaid') !== null);
            });
        };
        // A marker before every block of the page lets the render be split, so
        // unchanged blocks can be reused. Put first, so its
        // processAllTokens runs last (marked runs the hooks of later extensions
        // first), after the footnote hook has added the token for the list.
        markedExtensions.unshift({
            extensions: [{
                name: 'quikanBlockBoundary',
                level: 'block',
                tokenizer: function () { return undefined; },
                renderer: function (token) {
                    return `<span data-quikan-b="${token.idx}-${boundaryNonce}"></span>`;
                }
            }],
            hooks: {
                processAllTokens: function (tokens) {
                    topTokens = tokens;
                    // The lexer has run by now, so the abbreviation list is
                    // complete. The signature lives on the cache: a changed
                    // list invalidates every reused block, since a definition
                    // wraps text in blocks before the reuse point too.
                    renderAbbrSignature = abbreviationExtension?.abbreviations.map(function (a) { return a.abbr + '\u0001' + a.title; }).join('\u0002') ?? '';
                    referenceSignature = '\u0001' + digest(keyText(JSON.stringify([footnote?.definitionLabels() ?? [], tokens.links || {}])));
                    // The cache is only trustworthy when the DOM still matches
                    // it (a failed earlier render may have left them apart)
                    // and abbreviation wrapping has not changed.
                    let cachedCount = 0;
                    for (const block of S.blockCache.blocks) { cachedCount += block.nodes.length; }
                    renderCacheValid = !S.blockCache.isStale && S.blockCache.abbrSignature === renderAbbrSignature
                        && contentEl.childNodes.length === cachedCount;
                    // Tokens of the blocks that look reusable: highlighting them would be wasted.
                    skipWork = new Set();
                    let at = 0;
                    // Next to table markup a block is reused only when it renders as before,
                    // which skipped work would hide.
                    for (const block of renderCacheValid && !tableMarkup.test(markdown) ? S.blockCache.blocks : []) {
                        const same = stillValid(block) && block.tokenKeys.every(function (key, j) {
                            return at + j < tokens.length && tokenKey(tokens[at + j]) === key;
                        });
                        if (!same) { break; }
                        for (const end = at + block.tokenKeys.length; at < end; at++) { skipWork.add(at); }
                    }
                    for (let i = 0; i < tokens.length; i++) { tokens[i].__quikanTop = i; }
                    const withMarkers = [];
                    // None goes inside a wrapper: in a table the parser would move it.
                    const ranges = wrapperRanges(tokens);
                    groupStarts = [];
                    for (let i = 0, joinedTo = 0, next = 0; i < tokens.length; i++) {
                        if (i >= joinedTo) {
                            groupStarts.push(i);
                            withMarkers.push({ type: 'quikanBlockBoundary', raw: '', idx: i });
                        }
                        if (next < ranges.length && ranges[next].from === i) { joinedTo = ranges[next++].to; }
                        withMarkers.push(tokens[i]);
                    }
                    return withMarkers;
                }
            }
        });

        const markdownParser = new marked.Marked(...markedExtensions);
        const lexTokens = markdownParser.lexer(processed);
        // Highlighting happens during the synchronous parse below, so Shiki has to
        // be in before it.
        if (!S.shikiHighlighter && hasCodeBlock(lexTokens)) {
            await Promise.race([
                ensureShiki(renderContent),
                new Promise(function (resolve) { setTimeout(resolve, 8000); })
            ]);
            if (generation < drawnGeneration) { return; }
        }
        const drawn = markdownParser.parse(processed, { renderer: renderer });
        const html = sanitizeHTML(showUnclosedTags(drawn, '<span data-quikan-b="\\d+-' + boundaryNonce));

        // An empty result (a failed read, a file caught mid-write) keeps the
        // previous render of the same document; only a truly empty document clears the page. A
        // regex, not trim(), which would copy the source.
        const hasContent = /\S/;
        // The block-boundary markers count as non-whitespace, so a render
        // whose every token draws nothing (a lone link-reference definition,
        // an HTML comment the sanitizer strips) still looks full. Test the
        // output without this render's markers, or the previous page is
        // wiped exactly when it should be kept.
        const markerPattern = new RegExp('<span data-quikan-b="(\\d+)-' + boundaryNonce + '"></span>', 'g');
        const unmarked = html.replace(markerPattern, '');
        if (!hasContent.test(unmarked) && shownYaml === null && hasContent.test(markdown) && documentEpoch === drawnEpoch) {
            // The previous render stays on screen, without a table turned off since, so
            // report its headings again; the render still completed.
            if (!S.frontMatterShown && showFrontMatter(null)) {
                S.blockLineMap = S.blockLineMap.filter(function (entry) { return entry.el.isConnected; });
            }
            if (displayedHeadings !== null) {
                notifyHeadings(displayedHeadings);
            }
            notifyRenderComplete();
            return;
        }

        // One chunk per block, split at this render's markers. On any mismatch
        // (markup left open that moves or swallows a marker) the page is
        // replaced whole and the block cache is left off.
        let groups = null;
        if (topTokens.length > 0) {
            const parts = html.split(markerPattern);
            if (parts.length === 2 * groupStarts.length + 1 && parts[0] === ''
                && groupStarts.every(function (from, i) { return parts[1 + 2 * i] === String(from); })) {
                groups = groupStarts.map(function (from, i) {
                    const to = i + 1 < groupStarts.length ? groupStarts[i + 1] : topTokens.length;
                    const tokens = topTokens.slice(from, to);
                    const group = { from: from, to: to, html: parts[2 + 2 * i], tokenKeys: tokens.map(tokenKey) };
                    group.key = group.tokenKeys.join('\u0002');
                    group.htmlKey = keyText(group.html);
                    // The footnote list has no source of its own: compare what it renders.
                    if (tokens.some(function (t) { return t.type === 'footnotes'; })) {
                        group.key += group.htmlKey;
                    }
                    return group;
                });
            }
        }

        // The nodes of a piece of the sanitized output, in an inert document: no
        // picture is asked for before its address is rewritten.
        const inertDocument = document.createElement('template').content.ownerDocument;
        const parseBlock = function (chunk) {
            const holder = inertDocument.createElement('div');
            holder.innerHTML = chunk;
            // Only this page's buttons may look like copy buttons.
            holder.querySelectorAll('.code-copy-button').forEach(function (button) {
                if (button.getAttribute('data-quikan-copy') !== COPY_NONCE) { button.classList.remove('code-copy-button'); }
            });
            rewriteLocalResources(holder);
            return Array.from(holder.childNodes);
        };

        // KaTeX output goes in after sanitizing (KaTeX escapes math strings, so
        // the only HTML is its own), and only where text is: an attribute gets
        // the source back as written, never markup. Reused blocks keep theirs.
        const rendered = [];
        const renderFor = function (i) {
            if (rendered[i] === undefined) {
                const m = mathBlocks[i];
                try {
                    rendered[i] = katex.renderToString(m.expr, {
                        displayMode: m.type === 'block',
                        throwOnError: false
                    });
                } catch (e) {
                    rendered[i] = escapeHtml(m.expr);
                }
            }
            return rendered[i];
        };
        const restoreText = function (node) {
            const parts = node.data.split(mathPattern); // text, index, text, ...
            if (parts.length === 1) { return node; }
            if (typeof katex === 'undefined' || node.parentElement.closest('code, pre, style, textarea')) {
                node.data = asWritten(node.data);
                return node;
            }
            const fragment = node.ownerDocument.createDocumentFragment();
            const holder = node.ownerDocument.createElement('span');
            parts.forEach(function (part, i) {
                if (i % 2 === 0) {
                    if (part) { fragment.appendChild(node.ownerDocument.createTextNode(part)); }
                    return;
                }
                holder.innerHTML = renderFor(Number(part));
                while (holder.firstChild) { fragment.appendChild(holder.firstChild); }
            });
            const added = Array.from(fragment.childNodes);
            node.replaceWith(fragment);
            return added;
        };
        const restoreAttributes = function (el) {
            for (const attribute of el.attributes) {
                if (attribute.value.includes(nonce)) { attribute.value = asWritten(attribute.value); }
            }
        };
        // Returns the node, or the nodes that replace a top-level text node holding math.
        const restoreMath = function (node) {
            if (mathBlocks.length === 0) { return node; }
            if (node.nodeType === 3) { return restoreText(node); }
            if (node.nodeType !== 1) { return node; }
            restoreAttributes(node);
            node.querySelectorAll('*').forEach(restoreAttributes);
            const walker = node.ownerDocument.createTreeWalker(node, NodeFilter.SHOW_TEXT);
            const texts = [];
            for (let text = walker.nextNode(); text; text = walker.nextNode()) {
                if (text.data.includes(nonce)) { texts.push(text); }
            }
            texts.forEach(restoreText);
            return node;
        };

        // Text beside raw HTML, in an element of its own: a bare text node cannot be folded.
        const asElement = function (node) {
            if (node.nodeType !== 3 || !hasContent.test(node.data)) { return node; }
            const span = document.createElement('span');
            span.append(node);
            return span;
        };

        // A hold has its own anchors, and another document starts at its own place.
        const sameDocument = documentEpoch === drawnEpoch;
        const reading = S.heldPosition === null && sameDocument ? captureAnchors() : [];
        drawnGeneration = generation;
        drawnEpoch = documentEpoch;
        const textMoved = showFrontMatter(shownYaml);

        // Blocks before the reuse point stay in the page untouched; the tail
        // is detached and rebuilt.
        let freshFrom = 0;
        if (groups !== null && renderCacheValid) {
            while (freshFrom < groups.length && freshFrom < S.blockCache.blocks.length
                && S.blockCache.blocks[freshFrom].key === groups[freshFrom].key
                && rendersAsBefore(S.blockCache.blocks[freshFrom], groups[freshFrom])
                && stillValid(S.blockCache.blocks[freshFrom])) {
                freshFrom += 1;
            }
        }
        const removed = [];
        if (freshFrom > 0) {
            for (let i = freshFrom; i < S.blockCache.blocks.length; i++) {
                for (const node of S.blockCache.blocks[i].nodes) {
                    if (node.parentNode === contentEl) { removed.push(contentEl.removeChild(node)); }
                }
            }
        } else {
            while (contentEl.firstChild) { removed.push(contentEl.removeChild(contentEl.firstChild)); }
        }
        const stayed = contentEl.childNodes.length;
        if (groups === null) {
            for (const node of withTOCHolds(parseBlock(unmarked))) {
                for (const added of [].concat(restoreMath(node))) { contentEl.appendChild(added); }
            }
            clearBlockCache();
        } else {
            const blocks = groups.map(function (group, i) {
                let nodes;
                // A reused block keeps the text it was built from: this render may have skipped work in it.
                let htmlKey = group.htmlKey;
                if (i < freshFrom) {
                    nodes = S.blockCache.blocks[i].nodes;
                    htmlKey = S.blockCache.blocks[i].htmlKey;
                } else {
                    nodes = withTOCHolds([].concat(...parseBlock(group.html).map(restoreMath))).map(asElement);
                    for (const node of nodes) { contentEl.appendChild(node); }
                }
                return { key: group.key, tokenKeys: group.tokenKeys, htmlKey: htmlKey, nodes: nodes };
            });
            S.blockCache = { blocks: blocks, abbrSignature: renderAbbrSignature, darkDiagrams: S.mermaidThemeIsDark, isStale: false };
        }
        const fresh = Array.from(contentEl.childNodes).slice(stayed);
        keepDetailsState(sameDocument ? removed : [], fresh);
        restoreFolds(sameDocument, Array.from(contentEl.childNodes).slice(0, stayed), removed, fresh);
        displayedHeadings = headingsRef;
        const wikilinks = contentEl.querySelectorAll('a[data-quikan-wikilink-heading]');
        if (wikilinks.length > 0) {
            const headingsByTitle = new Map();
            for (const heading of headingsRef) {
                const title = heading.title.normalize('NFC');
                if (!headingsByTitle.has(title)) { headingsByTitle.set(title, heading.anchor); }
            }
            for (const link of wikilinks) {
                const title = link.getAttribute('data-quikan-wikilink-heading');
                const anchor = headingsByTitle.get(title.normalize('NFC')) ?? encodeURIComponent(title);
                link.setAttribute('href', '#' + anchor);
            }
        }
        // A draw still under way marks its nodes processed before they are
        // drawn, so whatever follows has to wait for it.
        const earlierRun = S.diagramsRun;
        S.diagramsRun = null;

        registerPendingHighlights(contentEl);

        let placed;
        if (groups !== null) {
            placed = groups.map(function (g, i) { return { from: g.from, to: g.to, nodes: S.blockCache.blocks[i].nodes }; });
        } else {
            const elements = Array.from(contentEl.children);
            placed = [];
            topTokens.forEach(function (token, i) {
                if (placed.length < elements.length && !/^(?:space|def|.*Definition)$/.test(token.type)) {
                    placed.push({ from: i, to: i + 1, nodes: [elements[placed.length]] });
                }
            });
        }
        // A literal HTML checkbox looks like a task in the DOM. Keep the first
        // source line of each actual list task alongside the block that drew it.
        if (contentEl.querySelector('li input[type="checkbox"]')) {
            for (const group of placed) {
                const tasks = [];
                P.forEachToken(topTokens.slice(group.from, group.to), function (token) {
                    if (token.type === 'list_item' && token.task) {
                        // Restoring a math placeholder can put line breaks back.
                        const first = asWritten(token.raw.split('\n', 1)[0]);
                        tasks.push(first.split('\n', 1)[0].trim());
                    }
                });
                group.tasks = tasks;
            }
        }
        S.blockLineMap = buildBlockLineMap(topTokens, offsetMap, markdown, placed);
        if (shownYaml !== null) {
            const shown = shownFrontMatter();
            S.blockLineMap.unshift({ el: shown, block: [shown], start: 0, end: shownYaml.split('\n').length + 1 });
        }

        P.updateTasks(markdown);

        // An older text says nothing about changes, which belong to the newest.
        if (generation === redrawGeneration) { P.markChanges(markdown); }

        // After everything is in place: the TOC needs every heading, reused blocks' too.
        const tocChanged = fillTOCHolds(contentEl, headingsRef);

        if (abbreviationExtension && abbreviationExtension.abbreviations.length > 0) {
            const kept = Array.from(contentEl.children).filter(function (el) { return !fresh.includes(el); });
            const outlines = kept.flatMap(function (el) {
                return Array.from(el.matches('nav.quikan-toc') ? [el] : el.querySelectorAll('nav.quikan-toc'));
            });
            applyAbbreviations(fresh.concat(outlines), abbreviationExtension.abbreviations);
        }

        // Only blocks rebuilt above the one being read move the view; a layout now, with
        // estimated heights, would only disturb it. A TOC refilled in a reused block can
        // change height too, so it asks for the restore as well.
        if (reading.length > 0 && (tocChanged || textMoved
            || freshFrom < reading[0].at
            || (!reading[0].node.isConnected && anchorsShifted(reading)))) {
            restoreAnchors(reading);
        }

        drawDiagrams(contentEl, earlierRun);

        notifyHeadings(headingsRef);

        notifyRenderComplete(revision);

        // A re-render wipes the search highlight, so while a search is active, re-count for the same query
        refreshSearch();
    }

    Object.assign(P, {
        renderContent,
        exportPage: () => ({
            revision: S.documentEpoch === drawnEpoch ? exportRevision : null,
            headings: displayedHeadings ?? []
        })
    });

})();
