// Loads after the other parts so its document listeners run after theirs.

(function () {
    'use strict';

    const P = window.QuikanParts;
    const { COPY_NONCE, OFF_START, contentElementById, copyText, fragmentTarget, muteScrollSync, outlineHeading, postToHost, reportJump, retargetReadingPosition, settle, uiText } = P;

    // The raw href is sent: link.href resolves against renderer.html in the app
    // bundle, and the host resolves it against the document's folder. The same
    // href is never sent twice in a row: each send costs the Mac host a Task
    // and a published update.
    let lastHoveredHref = null;
    function endHover() {
        if (lastHoveredHref === null) { return; }
        lastHoveredHref = null;
        postToHost('linkHovered', '');
    }
    // A link in an SVG, such as a diagram, can have its address in xlink:href.
    function addressOf(link) { return link && (link.getAttribute('href') ?? link.getAttribute('xlink:href')); }
    function hover(e) {
        const href = addressOf(e.target.closest('a'));
        // A link that a render removed has sent no mouseout.
        if (!href) { endHover(); return; }
        if (href === lastHoveredHref) { return; }
        lastHoveredHref = href;
        postToHost('linkHovered', href);
    }
    document.addEventListener('mouseover', hover);
    // A menu opened without the pointer: the Mac's Copy Link asks which link it is for.
    document.addEventListener('contextmenu', hover);
    document.addEventListener('mouseout', function (e) {
        if (addressOf(e.target.closest('a'))) { endHover(); }
    });
    P.endHover = endHover;

    document.addEventListener('click', function (e) {
        const button = e.target.closest('.code-copy-button');
        if (!button || button.getAttribute('data-quikan-copy') !== COPY_NONCE) return;

        const pre = button.parentElement.querySelector('pre');
        if (!pre) return;

        copyText(pre.textContent).then(function (ok) {
            if (!ok) return;
            button.classList.add('copied');
            button.title = uiText('copied');
            clearTimeout(button._copiedTimer);
            button._copiedTimer = setTimeout(function () {
                button.classList.remove('copied');
                button.title = uiText('copy');
            }, 1500);
        });
    });

    // Fragment links scroll in-page; the host opens every other link.
    document.addEventListener('click', function (e) {
        const link = e.target.closest('a[href]');
        if (!link) return;

        const href = link.getAttribute('href');
        if (!href) return;
        // The Windows shim has already reported a link that is not an HTML one (SVG <a>).
        if (!(link instanceof HTMLAnchorElement) && e.defaultPrevented) return;

        if (href.startsWith('#')) {
            // WebKit follows the link itself. During a redraw, end on its target.
            const followed = !e.defaultPrevented && e.button === 0
                && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
            const fragment = href.slice(1);
            const inTOC = link.closest('.quikan-toc') !== null;
            const resolve = function () { return (inTOC && outlineHeading(fragment)) || fragmentTarget(fragment); };
            const target = followed ? resolve() : null;
            if (!target) { return; }
            reportJump(target, OFF_START);
            muteScrollSync();
            // "#content" natively goes to the page's container, not the heading, and a
            // [TOC] entry to the first element with the heading's id.
            if (target !== document.documentElement && document.getElementById(target.id) !== target) {
                e.preventDefault();
                target.scrollIntoView({ behavior: 'instant', block: 'start' });
            }
            settle(target, OFF_START);
            retargetReadingPosition(resolve, 'start');
            return;
        }

        e.preventDefault();
        postToHost('linkClicked', href);
    });

    // The popover copies the sanitized footnote and lives outside #content, so
    // search and block reuse never see it.
    (function initFootnotePopover() {
        let popover = null;
        let owner = null;
        let hideTimer = null;

        function hide() {
            clearTimeout(hideTimer);
            if (popover) { popover.remove(); popover = null; }
            owner = null;
        }
        function hideSoon() {
            clearTimeout(hideTimer);
            hideTimer = setTimeout(hide, 250); // time to move onto the popover
        }
        function show(ref) {
            clearTimeout(hideTimer);
            if (owner === ref && popover) { return; }
            const href = ref.getAttribute('href') || '';
            const note = contentElementById(href.slice(1));
            if (!note) { return; }
            hide();
            owner = ref;
            popover = document.createElement('div');
            popover.className = 'quikan-footnote-popover';
            popover.setAttribute('role', 'tooltip');
            note.childNodes.forEach(function (node) { popover.appendChild(node.cloneNode(true)); });
            popover.querySelectorAll('[data-footnote-backref]').forEach(function (el) { el.remove(); });
            popover.querySelectorAll('[id]').forEach(function (el) { el.removeAttribute('id'); });
            document.body.appendChild(popover);
            place(ref);
        }

        function place(ref) {
            const at = ref.getBoundingClientRect();
            const box = popover.getBoundingClientRect();
            const width = document.documentElement.clientWidth;
            const left = Math.max(8, Math.min(at.left, width - box.width - 8));
            const below = at.bottom + 6;
            const top = below + box.height > window.innerHeight && at.top - box.height - 6 > 0
                ? at.top - box.height - 6 : below;
            popover.style.left = (left + window.scrollX) + 'px';
            popover.style.top = (top + window.scrollY) + 'px';
        }

        function reference(target) {
            return target && target.closest ? target.closest('a[data-footnote-ref]') : null;
        }
        function enter(event) {
            // A reference inside the popover must not tear the popover down.
            if (popover && popover.contains(event.target)) { clearTimeout(hideTimer); return; }
            const ref = reference(event.target);
            if (ref) { show(ref); }
        }
        function leave(event) {
            const to = event.relatedTarget;
            if (!popover || (to && (popover.contains(to) || reference(to) === owner))) { return; }
            if (reference(event.target) || popover.contains(event.target)) { hideSoon(); }
        }
        document.addEventListener('mouseover', enter);
        document.addEventListener('focusin', enter);
        document.addEventListener('mouseout', leave);
        document.addEventListener('focusout', leave);
        document.addEventListener('click', function (event) {
            if (reference(event.target)) { hide(); }
        }, true);
        document.addEventListener('keydown', function (event) {
            if (event.key === 'Escape') { hide(); }
        });
        window.addEventListener('scroll', function () {
            // Tabbing to a reference scrolls it into view; keep its popover.
            if (popover && owner === document.activeElement) { place(owner); } else { hide(); }
        }, { passive: true });
        // A re-render replaces the reference the popover belongs to.
        new MutationObserver(function () {
            if (owner && !owner.isConnected) { hide(); }
        }).observe(document.documentElement, { childList: true, subtree: true });
    })();

    // An image inside a link follows the link instead of opening the lightbox.
    (function initLightbox() {
        let overlay = null;
        let savedOverflow = null;

        function onKeydown(event) {
            if (event.key === 'Escape') { close(); }
        }

        function close() {
            if (!overlay) { return; }
            overlay.remove();
            overlay = null;
            document.documentElement.style.overflow = savedOverflow;
            document.removeEventListener('keydown', onKeydown, true);
        }

        function open(img) {
            savedOverflow = document.documentElement.style.overflow;
            document.documentElement.style.overflow = 'hidden';

            overlay = document.createElement('div');
            overlay.className = 'quikan-lightbox';

            const clone = document.createElement('img');
            clone.className = 'quikan-lightbox-img';
            clone.alt = img.alt || '';
            clone.src = img.currentSrc || img.src;
            overlay.appendChild(clone);

            const caption = document.createElement('div');
            caption.className = 'quikan-lightbox-caption';
            caption.textContent = img.alt || '';
            overlay.appendChild(caption);

            const button = document.createElement('button');
            button.className = 'quikan-lightbox-close';
            button.type = 'button';
            button.setAttribute('aria-label', uiText('close'));
            button.textContent = '\u00d7';
            overlay.appendChild(button);

            document.body.appendChild(overlay);
            document.addEventListener('keydown', onKeydown, true);
        }

        document.addEventListener('click', function (e) {
            if (overlay) {
                e.preventDefault();
                close();
                return;
            }
            const img = e.target instanceof window.HTMLImageElement ? e.target : null;
            if (!img || !img.closest('#content') || img.closest('a[href]')) { return; }
            e.preventDefault();
            open(img);
        }, true);

        Object.assign(P, { closeLightbox: close });
    })();

})();
