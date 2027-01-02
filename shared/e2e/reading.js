const {
  path, assert, waitFor, SHIKI_LOAD, quietPeriod, settlesAt, freshPage, render, test, fakeLayout, paragraphs,
} = require('./harness');

/** Scrolls to y and returns the place the page then reports. */
async function savedPlace(w, y) {
  const before = w.__cap.readingPositionSaved.length;
  w.scrollTo(0, y);
  await waitFor(() => w.__cap.readingPositionSaved.length > before, 'the reading position to save');
  return w.__cap.readingPositionSaved.at(-1);
}

module.exports = async function () {
  await test('a late search jump cannot follow identical text into another document', async () => {
    const { w } = await freshPage();
    const text = paragraphs(30);
    await render(w, text);
    fakeLayout(w);
    const first = w.Quikan.setContent(text, 20, '1');
    w.Quikan.newDocument();
    await Promise.all([first, w.Quikan.setContent(text, undefined, '2')]);
    assert.strictEqual(w.scrollY, 0);
    await w.Quikan.setContent(text, 20, '2');
    assert.ok(w.scrollY > 0);
  });

  await test('clearing positions cancels queued saves and outgoing capture until the reader scrolls', async () => {
    const { w } = await freshPage();
    await render(w, paragraphs(20));
    fakeLayout(w);
    w.scrollTo(0, 300);
    w.Quikan.cancelReadingSave();
    w.dispatchEvent(new w.Event('pagehide'));
    assert.strictEqual(w.__cap.readingPositionSaved.length, 0);
    assert.strictEqual(w.Quikan.newDocument(true), null);
    await render(w, paragraphs(21));
    w.Quikan.cancelReadingSave();
    assert.ok((await savedPlace(w, 400)).ratio > 0);
    assert.ok(w.Quikan.newDocument(true).ratio > 0);
  });

  await test('a document switch captures its last scroll position before resetting', async () => {
    const { w } = await freshPage();
    await render(w, '# A\n\n' + paragraphs(20));
    fakeLayout(w);
    w.scrollTo(0, 250);
    assert.strictEqual(w.__cap.readingPositionSaved.length, 0);
    const outgoing = w.eval('Quikan.newDocument(true)');
    assert.ok(outgoing.ratio > 0);
    assert.ok(outgoing.anchors.length > 0);
    w.scrollTo(0, 0);
    await render(w, '# B\n\n' + paragraphs(20));
    await waitFor(() => w.__cap.readingPositionSaved.length > 0, 'new document position');
    assert.strictEqual(w.__cap.readingPositionSaved[0].ratio, 0);
  });

  await test('an unchanged table of contents keeps keyboard focus through a redraw', async () => {
    const { w } = await freshPage();
    await render(w, '[TOC]\n\n# A\n\none');
    const link = w.document.querySelector('nav a');
    link.focus();
    await render(w, '[TOC]\n\n# A\n\ntwo');
    assert.strictEqual(w.document.activeElement, link);
  });

  await test('TOC row changes request a restore even when the combined text is the same', async () => {
    const { w } = await freshPage();
    await render(w, '[TOC]\n\n# AB\n\nText');
    const content = w.document.querySelector('#content');
    const headings = [{ title: 'A', anchor: 'a', level: 1 }, { title: 'B', anchor: 'b', level: 1 }];
    assert.strictEqual(w.QuikanParts.fillTOCHolds(content, headings), true);
    assert.strictEqual(content.querySelector('nav').textContent, 'AB');
    assert.strictEqual(content.querySelectorAll('nav li').length, 2);
    assert.strictEqual(w.QuikanParts.fillTOCHolds(content, headings), false);
  });

  await test('scrolling reports the visible anchors to the host', async () => {
    const { w } = await freshPage();
    await render(w, '# A\n\n' + paragraphs(10));
    fakeLayout(w);
    const saved = await savedPlace(w, 250);
    assert.ok(saved, 'nothing was saved');
    assert.ok(saved.anchors.length > 0, 'no anchors');
    const keys = w.eval('QuikanParts.state.blockCache.blocks.map(b => b.key)');
    assert.ok(keys.includes(saved.anchors[0].key), 'the anchor names a cached block');
    assert.ok(saved.anchors[0].ratio > 0 && saved.anchors[0].ratio < 1, 'a place inside the block');
    assert.ok(saved.ratio > 0 && saved.ratio < 1, 'a place inside the page');
  });

  await test('closing the page saves a place that was still waiting to be saved', async () => {
    const { w } = await freshPage();
    await render(w, '# A\n\n' + paragraphs(20));
    fakeLayout(w);
    w.scrollTo(0, 250);
    assert.strictEqual(w.__cap.readingPositionSaved.length, 0, 'saved before its delay');
    w.dispatchEvent(new w.Event('pagehide'));
    assert.strictEqual(w.__cap.readingPositionSaved.length, 1);
    assert.ok(w.__cap.readingPositionSaved[0].anchors.length > 0, 'no anchors');
  });

  await test('a jump to a heading near the end comes to rest at the end of the page', async () => {
    const { w } = await freshPage();
    await render(w, '# A\n\n' + paragraphs(20) + '\n\n## Last\n\nend\n');
    fakeLayout(w);
    const end = w.document.documentElement.scrollHeight - w.innerHeight;
    w.Quikan.scrollToAnchor('last');
    await settlesAt(() => w.scrollY, end, 'the end of the page', 200);
    w.eval('window.__scrolls = 0; const scroll = window.scrollTo; window.scrollTo = function (...to) { window.__scrolls += 1; scroll(...to); };');
    await quietPeriod(500);
    assert.strictEqual(w.__scrolls, 0, 'still scrolling to a place past the end');
  });

  await test('a render waiting for the theme keeps its original bracket math setting', async () => {
    const { w } = await freshPage();
    let release;
    w.QuikanParts.state.themeLoading = new Promise(resolve => { release = resolve; });
    w.Quikan.setMathOptions({ bracketDelimiters: true });
    const first = w.Quikan.setContent('\\[\n# Not a heading\n\\]\n\nTarget', undefined, 'math');
    w.Quikan.setMathOptions({ bracketDelimiters: false });
    release();
    await first;
    assert.strictEqual(w.__cap.renderComplete.at(-1).revision, 'math');
    assert.strictEqual(w.document.querySelector('#content h1'), null);
    assert.ok(w.document.querySelector('#content').textContent.includes('Target'));
  });

  await test('render completion distinguishes retained content from a replacement', async () => {
    const { w } = await freshPage();
    await w.Quikan.setContent('# Original', undefined, 'first');
    assert.strictEqual(w.__cap.renderComplete.at(-1).revision, 'first');
    await w.Quikan.setContent('<!-- nothing to show -->', undefined, 'second');
    assert.strictEqual(w.__cap.renderComplete.at(-1).revision, null);
    assert.strictEqual(w.document.querySelector('h1').textContent, 'Original');
    await w.Quikan.setContent('', undefined, 'third');
    assert.strictEqual(w.__cap.renderComplete.at(-1).revision, 'third');
  });

  await test('a compact reading anchor restores the right occurrence of repeated text', async () => {
    const { w } = await freshPage();
    await render(w, '# A\n\n' + 'Same paragraph.\n\n'.repeat(12));
    fakeLayout(w);
    const saved = await savedPlace(w, 450);
    const anchors = saved.anchors.map(({ at, nth, ratio }) => ({ at, nth, ratio }));
    assert.ok(Number.isInteger(anchors[0].at));
    w.eval('window.scrollTo(0, 0)');
    w.Quikan.restoreReadingPosition({ trusted: true, anchors, ratio: saved.ratio });
    await settlesAt(() => w.scrollY, 450, 'the restored position', 200);
  });

  await test('a trusted saved place is restored by its block', async () => {
    const { w } = await freshPage();
    await render(w, '# A\n\n' + paragraphs(10));
    fakeLayout(w);
    const saved = await savedPlace(w, 250);
    w.eval('window.scrollTo(0, 0)');
    const legacy = saved.anchors.map(({ key, nth, ratio }) => ({ key, nth, ratio }));
    const moved = w.Quikan.restoreReadingPosition({ trusted: true, anchors: legacy, ratio: saved.ratio });
    await settlesAt(() => w.scrollY, 250, 'the restored position', 200);
    assert.strictEqual(moved, true);
  });

  await test('Back returns to a place on the page wherever that is scrolled to', async () => {
    const { w } = await freshPage();
    await render(w, '# A\n\n' + paragraphs(10) + '\n\n## Far\n\n' + paragraphs(20));
    fakeLayout(w);
    w.eval('window.scrollTo(0, 250)');
    const place = w.Quikan.leavingPlace();
    assert.ok(place.anchors.length > 0, 'no anchors');
    // A jump still under way must not pull the page to its own target afterwards.
    w.Quikan.scrollToAnchor('far');
    w.Quikan.returnToPlace({ trusted: true, ...place });
    await settlesAt(() => w.scrollY, 250, 'the place it was left', 200);
    w.Quikan.returnToPlace({ trusted: true, anchors: [], ratio: 0 });
    await settlesAt(() => w.scrollY, 0, 'the top', 200);
  });

  await test('Back to the top of a page does not stop at its first heading', async () => {
    const { w } = await freshPage();
    await render(w, paragraphs(2) + '\n\n## Details\n\n' + paragraphs(20));
    fakeLayout(w);
    const top = w.Quikan.leavingPlace();
    w.eval('window.scrollTo(0, 900)');
    const left = w.Quikan.returnToPlace({ trusted: true, ...top }, true);
    await settlesAt(() => w.scrollY, 0, 'the top', 200);
    w.Quikan.returnToPlace({ trusted: true, ...left });
    await settlesAt(() => w.scrollY, 900, 'Forward to the place left by Back', 200);
  });

  await test('leaving during a jump leaves from where it was heading', async () => {
    const { w } = await freshPage();
    await render(w, paragraphs(10) + '\n\n## Far\n\n' + paragraphs(20));
    fakeLayout(w);
    // A smooth scroll that has not moved yet.
    w.eval('Element.prototype.scrollIntoView = function () {};');
    w.Quikan.scrollToAnchor('far');
    // The side button of a mouse, which is Back, does not scroll.
    w.eval(`window.dispatchEvent(new MouseEvent('mousedown', { button: 3 }));`);
    const { anchors } = w.Quikan.leavingPlace();
    assert.strictEqual(w.scrollY, 1000);
    assert.ok(anchors[0].key.includes('Far'), anchors[0].key);
  });

  await test('a jump is reported once, and not when the reader is there already', async () => {
    const { w } = await freshPage();
    await render(w, '# A\n\n' + paragraphs(10) + '\n\n## Far\n\n' + paragraphs(20));
    fakeLayout(w);
    const jumps = () => w.__cap.jumped.length;
    w.Quikan.scrollToAnchor('far');
    assert.strictEqual(jumps(), 0, 'a link that opened the document is no jump in it');
    // The reader scrolls away, which ends the jump.
    const toTop = () => w.eval(`window.dispatchEvent(new Event('wheel')); window.scrollTo(0, 0);`);
    toTop();
    w.Quikan.scrollToAnchor('far', true);
    w.Quikan.scrollToAnchor('far', true);
    assert.strictEqual(jumps(), 1);
    // The stand-in layout knows the blocks of the document only.
    w.eval('document.documentElement.getBoundingClientRect = () => ({ top: -window.scrollY });');
    w.Quikan.reportJump('nowhere');
    w.Quikan.reportJump('');
    assert.strictEqual(jumps(), 2);
    toTop();
    w.Quikan.scrollToLine(30);
    assert.strictEqual(jumps(), 2, 'a search hit that opened the document is no jump in it');
    toTop();
    w.Quikan.scrollToLine(30, true);
    w.Quikan.scrollToLine(30, true);
    assert.strictEqual(jumps(), 3);
  });

  await test('a jump into a closed section above leaves the block that was read', async () => {
    const { w } = await freshPage();
    await render(w, '<details>\n<summary>More</summary>\n\n## Inside\n\n</details>\n\n' + paragraphs(30) + '\n\n[in](#inside)');
    // Opening the section makes it five times as high, and jsdom has no scroll anchoring.
    fakeLayout(w, `return el.tagName === 'DETAILS' && el.open ? 500 : 100;`, { boxlessDetails: true });
    const jump = go => {
      w.eval(`document.querySelector('details').open = false; window.dispatchEvent(new Event('wheel')); window.scrollTo(0, 1200);`);
      const { anchors } = w.Quikan.leavingPlace();
      go();
      assert.deepStrictEqual(w.__cap.jumped.at(-1).anchors, anchors);
    };
    jump(() => w.Quikan.scrollToAnchor('inside', true));
    jump(() => w.document.querySelector('a[href="#inside"]').click());
    assert.strictEqual(w.__cap.jumped.length, 2);
  });

  await test('Back closes an enlarged picture', async () => {
    const { w } = await freshPage();
    await render(w, '# A\n\n![demo](https://example.com/a.png)');
    fakeLayout(w);
    w.document.querySelector('#content img').click();
    assert.ok(w.document.querySelector('.quikan-lightbox'));
    w.Quikan.returnToPlace({ trusted: true, anchors: [], ratio: 0 });
    assert.ok(!w.document.querySelector('.quikan-lightbox'));
  });

  await test('a link inside the page reports the place it was followed from', async () => {
    const { w } = await freshPage();
    await render(w, '# A\n\n[far](#far) [nowhere](#nowhere)\n\n' + paragraphs(10) + '\n\n## Far\n\n' + paragraphs(20));
    fakeLayout(w);
    w.eval('window.scrollTo(0, 250)');
    const place = w.Quikan.leavingPlace();
    w.document.querySelector('a[href="#nowhere"]').click();
    assert.strictEqual(w.__cap.jumped.length, 0, 'a link without a target goes nowhere');
    w.document.querySelector('a[href="#far"]').click();
    assert.strictEqual(w.__cap.jumped.length, 1);
    assert.deepStrictEqual(w.__cap.jumped[0], place);
  });

  await test('a heading-free page without anchors restores proportional progress', async () => {
    const { w } = await freshPage();
    await render(w, paragraphs(20));
    fakeLayout(w);
    const extent = w.document.documentElement.scrollHeight - w.innerHeight;
    assert.ok(extent > 0);
    assert.ok(w.Quikan.restoreReadingPosition({ trusted: true, anchors: [], ratio: 0.6 }));
    assert.strictEqual(w.scrollY, 0.6 * extent);
  });

  await test('a unique paragraph survives a changed layout without storing its text', async () => {
    const { w } = await freshPage();
    const text = paragraphs(30);
    await render(w, text);
    fakeLayout(w);
    const saved = await savedPlace(w, 650);
    const anchors = saved.anchors.map(({ key, ...anchor }) => anchor);
    const restore = async (prefix) => {
      w.Quikan.newDocument();
      w.scrollTo(0, 0);
      await render(w, prefix + text);
      w.Quikan.restoreReadingPosition({ trusted: false, anchors, ratio: 0 });
    };
    await restore('inserted\n\nanother\n\n');
    assert.strictEqual(w.scrollY, 850);
    await restore('p6\n\n');
    assert.strictEqual(w.scrollY, 0, 'a duplicate leaves the decision to the ratio');
  });

  await test('an untrusted saved place falls back to the nearest heading', async () => {
    const { w } = await freshPage();
    await render(w, paragraphs(5) + '\n\n# A\n\n' + paragraphs(10));
    fakeLayout(w);
    const stale = w.QuikanParts.state.blockCache.blocks.findIndex(block => block.nodes.some(node => node.nodeName === 'P'));
    assert.ok(stale >= 0);
    const moved = w.Quikan.restoreReadingPosition({ trusted: false, anchors: [{ at: stale, nth: 0, ratio: 0.5 }], ratio: 0.5 });
    await settlesAt(() => w.scrollY, 500, 'the restored position (the heading before the saved place)', 200);
    assert.strictEqual(moved, true);
  });

  await test('an untrusted saved place above the first heading keeps its share of the page', async () => {
    const { w } = await freshPage();
    await render(w, paragraphs(20) + '\n\n# First\n\n' + paragraphs(20));
    fakeLayout(w);
    const extent = w.document.documentElement.scrollHeight - w.innerHeight;
    assert.ok(w.Quikan.restoreReadingPosition({ trusted: false, anchors: [], ratio: 600 / extent }));
    await settlesAt(() => Math.round(w.scrollY), 600, 'the saved share of the page', 200);
    w.eval('window.scrollTo(0, 0)');
    assert.strictEqual(w.Quikan.restoreReadingPosition({ trusted: false, anchors: [], ratio: 0 }), false);
    assert.strictEqual(w.scrollY, 0, 'a place at the top moved to the first heading');
  });

  await test('an untrusted saved place does not go to a heading that is not displayed', async () => {
    const wrappers = [['<div hidden>', '</div>'], ['<details>\n<summary>S</summary>', '</details>']];
    for (const [open, close] of wrappers) {
      for (const boxlessDetails of [false, true]) {
        const { w } = await freshPage();
        await render(w, ['# One', paragraphs(5), '## Two', paragraphs(2), open, '## Inside', close, paragraphs(15)].join('\n\n'));
        fakeLayout(w, '', { boxlessDetails });
        const ratio = 1000 / (w.document.documentElement.scrollHeight - w.innerHeight);
        assert.ok(w.Quikan.restoreReadingPosition({ trusted: false, anchors: [], ratio }));
        await settlesAt(() => w.scrollY, 600, 'the visible heading before the saved place', 200);
      }
    }
  });

  await test('a block that is not displayed is never the place being read', async () => {
    const savedAt = async (markdown, y, past = false) => {
      const { w } = await freshPage();
      await render(w, markdown);
      fakeLayout(w);
      w.eval('Object.defineProperty(window, "innerHeight", { configurable: true, value: 100 });');
      // A Mac page can be pulled past its end for a moment.
      if (past) w.eval('window.scrollTo = (x, y) => { window.__y = y; window.dispatchEvent(new Event("scroll")); };');
      const saved = await savedPlace(w, y);
      const blocks = w.QuikanParts.state.blockCache.blocks;
      return { w, saved, texts: Array.from(saved.anchors, a => blocks[a.at].nodes[a.nth].textContent) };
    };
    const off = '<div hidden>x</div>';
    // Without headings a [TOC] is hidden; here it is the first block the search looks at.
    const toc = await savedAt(paragraphs(12) + '\n\n[TOC]\n\n' + paragraphs(11), 250);
    assert.deepStrictEqual(toc.texts, ['p2', 'p3', 'p4']);
    toc.w.eval('window.scrollTo(0, 0)');
    assert.ok(toc.w.Quikan.restoreReadingPosition({ trusted: true, ...toc.saved }));
    await settlesAt(() => toc.w.scrollY, 250, 'the restored position', 200);
    const run = [off, off, off].join('\n\n');
    assert.deepStrictEqual((await savedAt([run, 'a', run, 'b', run, 'c', run].join('\n\n'), 150)).texts, ['b', 'c']);
    assert.deepStrictEqual((await savedAt(['a', 'b', run, run].join('\n\n'), 300, true)).texts, []);
  });

  await test('a saved or held place whose block is no longer displayed goes by the next one', async () => {
    const { w } = await freshPage();
    await render(w, '[TOC]\n\n# A\n\n' + paragraphs(20));
    fakeLayout(w);
    w.eval('window.scrollTo(0, 50)');
    // The last heading goes, and the list of headings with it.
    await render(w, '[TOC]\n\nA\n\n' + paragraphs(20));
    assert.ok(w.document.querySelector('#content nav').hidden);
    await settlesAt(() => w.scrollY, 0, 'the paragraphs back where they were, or as near as the page goes', 200);
    const anchors = [{ at: 0, nth: 0, ratio: 0 }, { at: 4, nth: 0, ratio: 0.5 }];
    assert.ok(w.Quikan.restoreReadingPosition({ trusted: true, anchors, ratio: 0.5 }));
    await settlesAt(() => w.scrollY, w.eval('QuikanParts.state.blockCache.blocks[4].nodes[0].offsetTop') + 50, 'the next saved block', 200);
  });

  await test('a saved place does not pull a reader who already scrolled', async () => {
    const { w } = await freshPage();
    await render(w, '# A\n\n' + paragraphs(10));
    fakeLayout(w);
    w.eval('window.scrollTo(0, 200)');
    const moved = w.eval('Quikan.restoreReadingPosition({trusted: true, anchors: [], ratio: 0.5})');
    assert.strictEqual(moved, false);
    assert.strictEqual(w.scrollY, 200);
  });

  await test('every renderer part in js/ is loaded once, before quikan.js, in an order that satisfies its imports', async () => {
    const fs = require('fs');
    const webDir = path.join(__dirname, '..', 'Web');
    const html = fs.readFileSync(path.join(webDir, 'renderer.html'), 'utf8');
    const tags = [...html.matchAll(/<script\b([^>]*)>/gi)].map(m => ({
      attrs: m[1], src: (/\bsrc="([^"]+)"/.exec(m[1]) || [])[1],
    }));
    const srcs = tags.map(t => t.src);
    const parts = fs.readdirSync(path.join(webDir, 'js')).filter(f => f.endsWith('.js')).map(f => 'js/' + f);
    assert.ok(parts.length > 0, 'no renderer parts found');
    assert.strictEqual(srcs.filter(s => s === 'quikan.js').length, 1, 'quikan.js must be listed exactly once');
    assert.strictEqual(srcs[srcs.length - 1], 'quikan.js', 'quikan.js must be the last script');
    for (const part of parts) {
      assert.strictEqual(srcs.filter(s => s === part).length, 1, `${part} must be listed exactly once`);
    }
    for (const src of srcs.filter(s => s && s.startsWith('js/'))) {
      assert.ok(parts.includes(src), `${src} is listed but not on disk`);
      assert.ok(!/\b(?:defer|async|type)\b/.test(tags[srcs.indexOf(src)].attrs), `${src} must be a plain synchronous classic script`);
    }
    // The Windows shell puts its shim at this marker, ahead of every renderer script.
    const marker = html.indexOf('<!-- quikan:host-shim -->');
    assert.ok(marker !== -1 && marker < html.indexOf('src="js/'), 'host shim marker must precede the first renderer part');
    // A part destructures what it needs from window.QuikanParts while it loads, so the part that
    // adds each name has to be listed earlier.
    const provided = new Set(['state']);
    for (const src of srcs.filter(s => s && s.startsWith('js/'))) {
      const code = fs.readFileSync(path.join(webDir, src), 'utf8');
      const wanted = [...code.matchAll(/const \{([^}]*)\} = P;/g)].flatMap(m => m[1].split(',').map(n => n.trim()).filter(Boolean));
      for (const name of wanted) assert.ok(provided.has(name), `${src} takes ${name} from QuikanParts before any earlier part adds it`);
      for (const m of code.matchAll(/Object\.assign\(P, \{([^}]*)\}\)/g)) {
        m[1].split(',').map(n => n.trim()).filter(Boolean).forEach(n => provided.add(n));
      }
    }
    const { w } = await freshPage();
    assert.ok(w.QuikanParts && w.QuikanParts.state, 'window.QuikanParts must exist');
    assert.strictEqual(typeof w.Quikan.setContent, 'function');
  });

  await test('renderer.html keeps its Content-Security-Policy exactly as reviewed', async () => {
    // The renderer is the security boundary because the app is not App-Sandboxed. Any change to
    // this policy, looser or tighter, has to update this list on purpose.
    const fs = require('fs');
    const html = fs.readFileSync(path.join(__dirname, '..', 'Web', 'renderer.html'), 'utf8');
    const metas = [...html.matchAll(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]*)"/gi)];
    assert.strictEqual(metas.length, 1, 'renderer.html must declare exactly one CSP meta tag');
    const policy = Object.fromEntries(metas[0][1].split(';').map(d => d.trim()).filter(Boolean)
      .map(d => { const [name, ...values] = d.split(/\s+/); return [name, values]; }));
    assert.deepStrictEqual(policy, {
      'default-src': ["'none'"],
      'script-src': ["'self'"],
      'style-src': ["'self'", "'unsafe-inline'"],
      'font-src': ["'self'", 'data:'],
      'img-src': ["'self'", 'quikan-local:', 'data:', 'blob:', 'http:', 'https:'],
      'media-src': ["'self'", 'quikan-local:', 'http:', 'https:'],
      'connect-src': ["'none'"],
      'object-src': ["'none'"],
      'frame-src': ["'none'"],
      'base-uri': ["'none'"],
      'form-action': ["'none'"],
    });
  });

  await test('a footnote definition with no final newline renders (P1-01)', async () => {
    const { w } = await freshPage();
    for (const source of ['Text[^1]\n\n[^1]:', 'Text[^1]\n\n[^1]: ']) {
      await render(w, source);
      assert.deepStrictEqual([...w.__cap.renderFailed], []);
      assert.ok(w.document.querySelector('#content sup'), 'no footnote reference for ' + JSON.stringify(source));
    }
  });

  await test('a Markdown link with bracketed text is not a wikilink (P3-10)', async () => {
    const { w } = await freshPage();
    await render(w, 'See [[1]](#ref1) and [[note]][r], then [[A]][[B]].\n\n[r]: other.md\n');
    const links = [...w.document.querySelectorAll('#content a')].map(a => [a.textContent, a.getAttribute('href')]);
    assert.deepStrictEqual(links, [['[1]', '#ref1'], ['[note]', 'other.md'], ['A', 'A.md'], ['B', 'B.md']]);
  });

  await test('a picture path that climbs out of the folder is not folded back into it (P3-28)', async () => {
    const { w } = await freshPage();
    w.eval(`Quikan.setBaseURL('quikan-local://localhost/')`);
    await render(w, '![a](../img/a.png)\n\n![b](%2e%2e/b.png)\n\n![c](sub/../c.png)\n\n<img srcset="x/../../d.png 2x">\n');
    const images = [...w.document.querySelectorAll('#content img')];
    // What the host is asked for: the URL as the web view normalizes it, decoded once.
    const asked = url => decodeURIComponent(new URL(url).pathname);
    assert.strictEqual(asked(images[0].getAttribute('src')), '/../img/a.png');
    assert.strictEqual(asked(images[1].getAttribute('src')), '/../b.png');
    assert.strictEqual(asked(images[2].getAttribute('src')), '/c.png');
    assert.strictEqual(asked(images[3].getAttribute('srcset').split(' ')[0]), '/x/../../d.png');
  });

  await test('a wikilink keeps "?" and ":" as part of the file name (P1-38)', async () => {
    const { w } = await freshPage();
    await render(w, '[[What?]] [[A: B]] [[dir/C & D#Intro]]\n');
    const hrefs = [...w.document.querySelectorAll('#content a')].map(a => a.getAttribute('href'));
    assert.deepStrictEqual(hrefs, ['What%3F.md', 'A%3A%20B.md', 'dir/C%20%26%20D.md#intro']);
  });

  await test('a relative video poster is served from the document folder (P1-37)', async () => {
    const { w } = await freshPage();
    w.eval(`Quikan.setBaseURL('quikan-local://localhost/')`);
    await render(w, '<video poster="t.png" src="v.mp4"></video>\n\n<video poster="https://example.com/p.png"></video>\n');
    const posters = [...w.document.querySelectorAll('#content video')].map(v => v.getAttribute('poster'));
    assert.deepStrictEqual(posters, ['quikan-local://localhost/t.png', 'https://example.com/p.png']);
  });

  await test('inline triple backticks at the start of a line leave math working (P3-24)', async () => {
    const { w } = await freshPage();
    await render(w, '```x``` is a span\n\nthen $a^2$\n');
    assert.strictEqual(w.document.querySelectorAll('#content .katex').length, 1);
  });

  await test('a capitalised fence language is coloured like the lowercase one (P2-20)', async () => {
    const { w } = await freshPage({ shiki: true });
    const block = lang => '```' + lang + '\n{"a": 1}\n```\n';
    await render(w, block('json') + '\n' + block('JSON'));
    await waitFor(() => w.document.querySelectorAll('.shiki code').length === 2, 'both blocks to highlight', SHIKI_LOAD);
    const [lower, upper] = [...w.document.querySelectorAll('.shiki code')].map(c => c.querySelectorAll('span[style]').length);
    assert.ok(lower > 1, 'the lowercase block is not coloured');
    assert.strictEqual(upper, lower);
  });

  await test('an editor sync clamped at the end of the page is not reported back (P3-32)', async () => {
    const { w } = await freshPage();
    await render(w, paragraphs(20));
    fakeLayout(w);
    w.eval(`
      // As in a browser: stops at the end of the page, and the scroll event comes later.
      window.scrollTo = a => {
        window.__y = Math.min(a.top, 1000);
        setTimeout(() => window.dispatchEvent(new Event('scroll')), 0);
      };
      window.__lines = [];
      window.webkit = { messageHandlers: { scrollSync: { postMessage: m => window.__lines.push(m) } } };
      Quikan.setScrollSyncEnabled(true);
      Quikan.syncFromEditor(38, 0);
    `);
    assert.strictEqual(w.scrollY, 1000);
    await quietPeriod(100);
    assert.strictEqual(w.__lines.length, 0, 'the clamped position was reported back');
  });

  await test('a saved place in a repeated block is restored to that block, not the first (P3-31)', async () => {
    const { w } = await freshPage();
    await render(w, ['top', 'Same para', ...paragraphs(8).split('\n\n'), 'Same para', paragraphs(10)].join('\n\n'));
    fakeLayout(w);
    const blocks = w.QuikanParts.state.blockCache.blocks;
    const at = blocks.findLastIndex(block => block.nodes[0]?.textContent === 'Same para');
    assert.ok(w.Quikan.restoreReadingPosition({ trusted: true, anchors: [{ key: blocks[at].key, at, nth: 0, ratio: 0 }], ratio: 0 }));
    assert.strictEqual(w.scrollY, 1000);
  });

  await test('an untrusted saved place does not restore to a heading after it (P1-12)', async () => {
    const { w } = await freshPage();
    await render(w, [paragraphs(5), '# Two', paragraphs(5), '# Three', paragraphs(9)].join('\n\n'));
    fakeLayout(w);
    // Saved at 900, between Two (500) and Three (1100), as a share of what can be scrolled.
    const ratio = 900 / (w.document.documentElement.scrollHeight - w.innerHeight);
    assert.ok(w.Quikan.restoreReadingPosition({ trusted: false, anchors: [], ratio }));
    await settlesAt(() => w.scrollY, 500, 'the heading before the saved place', 200);
  });
};
