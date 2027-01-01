// Folds the section under a heading. The page stays a flat list of blocks: those of a folded
// section carry a class that hides them on screen, and paper and exports show everything.

(function () {
    'use strict';

    const P = window.QuikanParts;
    const { uiText } = P;

    const FOLDED = 'quikan-folded';

    // The folded headings.
    let folded = new WeakSet();

    // The buttons this page made. A document's own HTML can carry the class.
    const buttons = new WeakSet();

    function blocks() { return Array.from(document.getElementById('content').children); }

    // The level of a heading that stands on the page itself, or 0.
    function levelOf(block) {
        const heading = /^H([1-6])$/.exec(block.tagName);
        return heading ? Number(heading[1]) : 0;
    }

    // Whether the section of a heading of this level ends before block. The list of footnotes
    // belongs to the whole document.
    function endsSection(block, level) {
        const own = levelOf(block);
        return (own > 0 && own <= level) || block.matches('section.footnotes[data-footnotes]');
    }

    function buttonOf(heading) {
        return Array.from(heading.children).find(function (el) { return buttons.has(el); }) || null;
    }

    // The button has no text: a title is compared, searched and copied by its text.
    function updateButton(heading, hasSection) {
        let button = buttonOf(heading);
        heading.classList.toggle('quikan-foldable', hasSection);
        if (!hasSection) {
            if (button) { button.remove(); }
            return;
        }
        if (!button) {
            button = document.createElement('button');
            button.type = 'button';
            button.className = 'quikan-fold-button';
            buttons.add(button);
            // A heading is named after all it holds, the button too. Text cannot stand for a
            // picture or a formula.
            if (!heading.hasAttribute('aria-label') && !heading.querySelector('img, .katex')) {
                heading.setAttribute('aria-label', heading.textContent.trim());
            }
            heading.prepend(button);
        }
        const isFolded = folded.has(heading);
        button.classList.toggle('is-folded', isFolded);
        button.title = uiText(isFolded ? 'unfoldSection' : 'foldSection');
        button.setAttribute('aria-label', button.title);
    }

    function applyFolds() {
        let hiddenUnder = 0; // the level of the folded heading above, or 0
        const all = blocks();
        all.forEach(function (block, i) {
            if (hiddenUnder > 0 && endsSection(block, hiddenUnder)) { hiddenUnder = 0; }
            if (block.classList.contains(FOLDED) !== hiddenUnder > 0) { block.classList.toggle(FOLDED); }
            const level = levelOf(block);
            if (level === 0) { return; }
            const hasSection = i + 1 < all.length && !endsSection(all[i + 1], level);
            updateButton(block, hasSection);
            if (hiddenUnder === 0 && hasSection && folded.has(block)) { hiddenUnder = level; }
        });
    }

    // A title as it is compared: a footnote in it is numbered by what comes before.
    function titleOf(heading) {
        if (!heading.querySelector('.footnote-ref')) { return heading.textContent; }
        const copy = heading.cloneNode(true);
        copy.querySelectorAll('.footnote-ref').forEach(function (el) { el.remove(); });
        return copy.textContent;
    }

    // The headings among these nodes, last first, each with its title, its path (that title after
    // those of the headings it is under) and its section (the path and the text up to the next
    // heading).
    function headingsOf(nodes) {
        const titles = [];
        const headings = [];
        nodes.forEach(function (node) {
            const level = node.nodeType === 1 ? levelOf(node) : 0;
            if (level > 0) {
                titles.length = level - 1;
                titles.push(titleOf(node));
                const path = titles.join('\u0000');
                headings.push({ el: node, title: titles[level - 1], path: path, section: path + '\u0000', isPaired: false });
            } else if (headings.length > 0) {
                headings[headings.length - 1].section += node.textContent.trim() + '\u0000';
            }
        });
        return headings.reverse();
    }

    // The sections of folded headings that a render took away. Half an edit can do that: until a
    // code fence is closed, all below it is code.
    let lost = new Set();

    // After a render that kept some nodes and put those added in place of removed. A heading is
    // folded if the one it was before is: that with the same section, or else the same path, or
    // else the same title. Even a kept element can head another section now, because titles
    // repeat (a changelog). New text mostly comes in above the old, so equal ones count from the
    // end. Another document starts open.
    function restoreFolds(isSameDocument, kept, removed, added) {
        const isFolded = function (node) { return folded.has(node); };
        if (!isSameDocument) {
            folded = new WeakSet();
            lost = new Set();
        } else if (lost.size > 0 || kept.some(isFolded) || removed.some(isFolded)) {
            const before = headingsOf(kept.concat(removed));
            const after = headingsOf(kept.concat(added));
            const stillFolded = new WeakSet();
            ['section', 'path', 'title'].forEach(function (by) {
                const unpaired = new Map();
                before.forEach(function (old) {
                    if (old.isPaired) { return; }
                    if (!unpaired.has(old[by])) { unpaired.set(old[by], []); }
                    unpaired.get(old[by]).push(old);
                });
                after.forEach(function (now) {
                    const old = now.isPaired ? undefined : unpaired.get(now[by])?.shift();
                    if (!old) { return; }
                    old.isPaired = now.isPaired = true;
                    if (folded.has(old.el)) { stillFolded.add(now.el); }
                });
            });
            after.forEach(function (now) {
                if (!now.isPaired && lost.delete(now.section)) { stillFolded.add(now.el); }
            });
            before.forEach(function (old) {
                if (!old.isPaired && folded.has(old.el)) { lost.add(old.section); }
            });
            folded = stillFolded;
        }
        applyFolds();
    }

    function foldsChanged() {
        applyFolds();
        document.dispatchEvent(new Event('quikan-folds-changed'));
    }

    // The block of a folded section that el is in, or null when no fold hides it.
    function foldedBlockOf(el) { return el.closest('#content > .' + FOLDED); }

    // The heading that shows in place of el: el itself, or the one whose fold hides it.
    function shownInPlaceOf(el) {
        let block = foldedBlockOf(el);
        if (block === null) { return el; }
        while (block.classList.contains(FOLDED)) { block = block.previousElementSibling; }
        return block;
    }

    // Opens every section that hides el.
    function unfoldAround(el) {
        let block = foldedBlockOf(el);
        if (block === null) { return; }
        let level = levelOf(block) || 7;
        for (block = block.previousElementSibling; block; block = block.previousElementSibling) {
            const own = levelOf(block);
            if (own > 0 && own < level) {
                level = own;
                folded.delete(block);
            }
        }
        foldsChanged();
    }

    document.addEventListener('click', function (event) {
        const button = event.target.closest('.quikan-fold-button');
        if (!button || !buttons.has(button)) { return; }
        const heading = button.parentElement;
        if (!folded.delete(heading)) { folded.add(heading); }
        // A jump still under way would go on to a place that may be gone.
        P.dropNavigation();
        foldsChanged();
    });

    Object.assign(P, {
        foldedBlockOf, restoreFolds, shownInPlaceOf, unfoldAround
    });

})();
