// The table of contents a [TOC] paragraph turns into.

(function () {
    'use strict';

    const P = window.QuikanParts;

    // The [TOC] placeholders this page made. Only these are filled: a
    // document's own HTML can carry the class, and its content must never be
    // wiped. Kept across renders, because a nav reused from the block cache was
    // made by an earlier one.
    const tocHolds = new WeakMap();

    // A top-level paragraph holding only the text [TOC] marks a TOC; any
    // markup (`[TOC]`, **[TOC]**, a link) leaves it alone.
    const TOC_PATTERN = /^\[toc\]$/i;
    function isTOCMarker(node) {
        return node.nodeType === 1 && node.tagName === 'P'
            && node.childNodes.length === 1 && node.firstChild.nodeType === 3
            && TOC_PATTERN.test(node.firstChild.data.trim());
    }

    // Each marker becomes an empty nav before the nodes join the block cache, so a cached block reuses it.
    function withTOCHolds(nodes) {
        return nodes.map(function (node) {
            if (!isTOCMarker(node)) { return node; }
            const nav = node.ownerDocument.createElement('nav');
            nav.className = 'quikan-toc';
            nav.hidden = true;
            tocHolds.set(nav, '[]');
            return nav;
        });
    }

    // Runs on every render, so a reused block shows the current list. Built
    // with createElement and textContent, so no unsanitized markup gets in.
    // Returns whether the shown list changed: that moves the page.
    function fillTOCHolds(root, headings) {
        const holds = Array.prototype.filter.call(root.querySelectorAll('nav.quikan-toc'), function (nav) { return tocHolds.has(nav); });
        if (holds.length === 0) { return false; }
        const entries = JSON.stringify(headings.map(({ title, level, anchor }) => [title, level, anchor]));
        let changed = false;
        for (const nav of holds) {
            if (tocHolds.get(nav) === entries) { continue; }
            changed = true;
            tocHolds.set(nav, entries);
            nav.replaceChildren();
            nav.hidden = headings.length === 0;
            if (nav.hidden) { continue; }
            const roots = [];
            const stack = [];
            for (const heading of headings) {
                while (stack.length > 0 && heading.level <= stack[stack.length - 1].level) { stack.pop(); }
                const node = { heading: heading, children: [] };
                if (stack.length > 0) { stack[stack.length - 1].node.children.push(node); }
                else { roots.push(node); }
                stack.push({ level: heading.level, node: node });
            }
            const list = nav.ownerDocument.createElement('ol');
            const renderNodes = function (nodes, into) {
                for (const node of nodes) {
                    const item = nav.ownerDocument.createElement('li');
                    const link = nav.ownerDocument.createElement('a');
                    link.setAttribute('href', '#' + node.heading.anchor);
                    link.textContent = node.heading.title;
                    item.appendChild(link);
                    if (node.children.length > 0) {
                        const sub = nav.ownerDocument.createElement('ol');
                        renderNodes(node.children, sub);
                        item.appendChild(sub);
                    }
                    into.appendChild(item);
                }
            };
            renderNodes(roots, list);
            nav.appendChild(list);
        }
        return changed;
    }

    Object.assign(P, {
        fillTOCHolds,
        withTOCHolds
    });

})();
