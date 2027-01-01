// First renderer script: creates window.QuikanParts. Each part (js/*.js) is a classic-script IIFE
// that adds its functions as it loads, so renderer.html lists a part after the parts it needs.
// state holds only what more than one file reads or writes.

(function () {
    'use strict';

    const state = {
        shikiHighlighter: null,

        // Reading position held across a redraw. Replacing #content drops drawn diagrams, so the
        // page shrinks and WebKit pulls scrollY back. #content keeps its old height until every
        // render and its diagrams are done; then the anchors (blocks at the top of the view), else
        // y, are restored. A navigation during the hold sets target, looked up again on release;
        // if it is gone, the position is used.
        heldPosition: null, // { y, seenY, anchors, target: null | { resolve, block, kind } }

        // Renders started and not finished; the hold outlasts all of them.
        pendingRenders: 0,

        // The Mermaid run drawing the diagrams #content shows, until it settles. The hold is
        // released only once these diagrams are drawn.
        diagramsRun: null,

        // Theme stylesheet requested by setTheme and not loaded yet. A diagram drawn before it has
        // loaded can come out taller, which moves everything below it, so a render waits for it.
        themeLoading: null,

        // A code block fell back to plain text while Shiki loaded; render once more when it lands.
        needsShikiRerender: false,
        currentMarkdown: null,
        currentRevision: null,

        // Bumped by newDocument(), so a render knows whether the page shows the same document.
        documentEpoch: 0,

        // The previous render's top-level blocks: token keys and the nodes they made. A render
        // keeps the nodes before the first changed block and rebuilds the rest. No blocks: rebuild
        // everything (see clearBlockCache). So does another abbrSignature, as an abbreviation wraps
        // text in every block, and isStale: those blocks only say where the reader is.
        // darkDiagrams is the theme Mermaid baked into the diagrams' colours.
        blockCache: { blocks: [], abbrSignature: '', darkDiagrams: false, isStale: false },

        mermaidThemeIsDark: window.QuikanInitialTheme ? window.QuikanInitialTheme.isDark : false,

        localBaseURL: null,

        // Whether \(...\) and \[...\] are math. Off by default: in Markdown they are escapes.
        mathBracketDelimiters: false,

        // Whether the metadata at the top of a file shows as a table.
        frontMatterShown: false,

        // While the TOC string for a heading is being built, emit extension
        // tokens as plain text instead of HTML. 'title' is the TOC display name,
        // 'anchor' is the string the anchor is built from.
        inlineTextMode: null,

        // Top-level elements with their source lines: written by each render, read by the sync.
        blockLineMap: []
    };

    // For a page whose blocks are not known.
    function clearBlockCache() {
        state.blockCache = { blocks: [], abbrSignature: '', darkDiagrams: false, isStale: false };
    }

    // The same source draws something else from now on: rebuild every block.
    function expireBlockCache() { state.blockCache.isStale = true; }

    const P = window.QuikanParts = { state: state };

    Object.assign(P, {
        clearBlockCache,
        expireBlockCache
    });

})();
