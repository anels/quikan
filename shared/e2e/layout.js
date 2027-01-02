const {
  assert, settle, waitFor, quietPeriod, settlesAt, freshPage, render, test, fakeLayout, top, paragraphs, fence,
} = require('./harness');

module.exports = async function () {
  await test('source replacement keeps preview matches neutral across edits until preview navigation', async () => {
    const { w } = await freshPage();
    await render(w, 'Tripod Tripod Tripod');
    fakeLayout(w);
    const active = () => w.document.querySelectorAll('mark.quikan-search-current').length;
    const hits = () => w.document.querySelectorAll('mark.quikan-search-hit').length;
    w.Quikan.search('Tripod');
    assert.strictEqual(active(), 1);
    w.Quikan.search('Tripod', false, { highlightCurrent: false });
    assert.strictEqual(hits(), 3);
    assert.strictEqual(active(), 0);
    await render(w, 'Tripod Lens Tripod');
    await waitFor(() => hits() === 2, 'the new matches');
    assert.strictEqual(active(), 0);
    w.Quikan.searchNext();
    assert.strictEqual(active(), 1);
    w.Quikan.search('Tripod', false);
    assert.strictEqual(active(), 1, 'existing two-argument callers keep their selection');
  });

  await test('the current hit reports its own outline heading, including hits in a heading', async () => {
    const { w } = await freshPage();
    await render(w, 'Tripod\n\n# Star trails\n\n**Tripod**\n\n## Packing list\n\nTripod');
    fakeLayout(w);
    const heading = () => w.__cap.searchResultsChanged.at(-1).heading;
    w.Quikan.search('tripod', false);
    assert.strictEqual(heading(), undefined);
    w.Quikan.searchNext();
    assert.strictEqual(heading(), 'star-trails');
    w.Quikan.searchNext();
    assert.strictEqual(heading(), 'packing-list');
    w.Quikan.searchPrevious();
    assert.strictEqual(heading(), 'star-trails');
    w.Quikan.search('packing', false);
    assert.strictEqual(heading(), 'packing-list');
    w.Quikan.search('missing');
    assert.strictEqual(heading(), undefined);
  });

  await test('a "Mermaid" heading does not stand in for the Mermaid library', async () => {
    const { w } = await freshPage({ fakeMermaid: true });
    await render(w, '## Mermaid\n\n' + fence('graph LR; A-->B'));
    await w.eval('Quikan.whenDrawn()');
    assert.ok(w.document.querySelector('.mermaid svg'), 'diagram left as source');
    w.eval(`Quikan.setTheme('github-dark', true)`);
  });

  await test('reading style keeps the same paragraph in view and stays out of HTML exports', async () => {
    const { w } = await freshPage();
    await render(w, paragraphs(20) + '\n\n```\nlong unbroken code\n```');
    fakeLayout(w, 'return document.documentElement.hasAttribute("data-wrap-code") ? 140 : 100;');
    w.scrollTo(0, 310);
    const root = w.document.documentElement;
    const code = root.querySelector('pre code');
    w.Quikan.setReadingStyle({ lineHeight: 1.9, paragraphSpacing: 'compact', wrapCodeBlocks: true });
    assert.strictEqual(w.scrollY, 434);
    assert.strictEqual(root.style.getPropertyValue('--reading-line-height'), '1.9');
    assert.strictEqual(root.dataset.paragraphSpacing, 'compact');
    assert.strictEqual(code.textContent.trim(), 'long unbroken code');
    const copy = root.cloneNode(true);
    w.Quikan.cleanExport(copy);
    assert.strictEqual(copy.style.getPropertyValue('--reading-line-height'), '');
    assert.ok(!copy.hasAttribute('data-paragraph-spacing') && !copy.hasAttribute('data-wrap-code'));
    w.Quikan.setReadingStyle({ lineHeight: 1.6, paragraphSpacing: 'normal', wrapCodeBlocks: false });
    assert.strictEqual(w.scrollY, 310);
    assert.strictEqual(root.querySelector('pre code'), code);
  });

  await test('unwrapping a tall code block keeps the reader in it without reviving a cleared place', async () => {
    const { w } = await freshPage();
    await render(w, '```\ncode\n```\n\n' + paragraphs(30));
    fakeLayout(w, 'return el.querySelector("pre") && document.documentElement.hasAttribute("data-wrap-code") ? 2000 : 100;');
    const style = { lineHeight: 1.6, paragraphSpacing: 'normal' };
    w.Quikan.setReadingStyle({ ...style, wrapCodeBlocks: true });
    w.scrollTo(0, 1200);
    w.Quikan.cancelReadingSave();
    w.Quikan.setReadingStyle({ ...style, wrapCodeBlocks: false });
    assert.strictEqual(w.scrollY, 60);
    w.dispatchEvent(new w.Event('pagehide'));
    assert.strictEqual(w.__cap.readingPositionSaved.length, 0);
    assert.strictEqual(w.Quikan.newDocument(true), null);
  });

  await test('setPageWidth sets the reading column and null restores the full width', async () => {
    const { w } = await freshPage();
    const width = () => w.document.documentElement.style.getPropertyValue('--content-max-width');
    w.eval('Quikan.setPageWidth(760)');
    assert.strictEqual(width(), '760px');
    w.eval('Quikan.setPageWidth(null)');
    assert.strictEqual(width(), 'none');
    w.eval('Quikan.setPageWidth(0)');
    assert.strictEqual(width(), 'none', 'a non-positive width means unlimited');
  });

  await test('document ids cannot replace the page\'s own lookups', async () => {
    const { w } = await freshPage();
    await render(w, '<img name="x" id="getElementById" src="a.png">\n\n<span id="title">t</span>\n');
    assert.strictEqual(w.document.querySelector('#content img').id, '', 'an image id that shadows a document method survived');
    assert.ok(w.document.querySelector('span#title'), 'ordinary ids must stay');
  });

  await test('a "Content" heading is reachable from the TOC and in-page links', async () => {
    const { w } = await freshPage();
    w.__scrolled = [];
    w.eval('Element.prototype.scrollIntoView = function () { window.__scrolled.push(this.tagName); };');
    await render(w, '## Content\n\n[go](#content)\n');
    w.eval(`Quikan.scrollToAnchor('content')`);
    const click = new w.MouseEvent('click', { bubbles: true, cancelable: true });
    w.document.querySelector('#content a').dispatchEvent(click);
    assert.deepStrictEqual([...w.__scrolled], ['H2', 'H2']);
    assert.ok(click.defaultPrevented, 'the native jump would go to the page container');
  });

  await test('a TOC jump is corrected once the blocks it passes get their real heights', async () => {
    const { w } = await freshPage();
    await render(w, paragraphs(20) + '\n\n## Far\n\n' + paragraphs(20));
    fakeLayout(w, 'return window.__real && /^p[0-9]$/.test(el.textContent) ? 150 : 100;');
    // Real heights arrive as the first scroll gets there.
    w.eval(`const go = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = function () { go.call(this); window.__real = true; };
      Quikan.scrollToAnchor('far');`);
    await settlesAt(() => top(w, '#far'), 0, 'the anchor to settle at the top', 500);
    // The reader's own scroll ends the correcting.
    w.eval(`window.__real = false; Quikan.scrollToAnchor('far'); window.dispatchEvent(new Event('wheel')); window.scrollTo(0, 5);`);
    await quietPeriod(500);
    assert.strictEqual(w.scrollY, 5);
  });

  await test('scrollHeading steps to the next and previous heading', async () => {
    const { w } = await freshPage();
    await render(w, '# A\n\n' + paragraphs(10) + '\n\n## B\n\n' + paragraphs(10) + '\n\n## C\n\n' + paragraphs(10));
    fakeLayout(w);
    w.eval(`window.__cap.scrollSync = []; window.__calls = [];
      const go = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = function (options) { window.__calls.push([this.id, options]); go.call(this); };
      Quikan.setScrollSyncEnabled(true);`);
    const step = async (dir, id, y) => {
      const calls = w.__calls.length;
      w.eval(`Quikan.scrollHeading(${dir})`);
      if (id === null) {
        assert.strictEqual(w.__calls.length, calls, `scrollHeading(${dir}) scrolled with no heading to go to`);
      } else {
        assert.deepStrictEqual(JSON.parse(JSON.stringify(w.__calls.slice(calls))),
          [[id, { behavior: 'smooth', block: 'start' }]], `scrollHeading(${dir}) towards ${id}`);
        assert.strictEqual(w.__cap.currentHeadingChanged.at(-1), id, 'the heading jumped to is reported at once');
      }
      await settlesAt(() => w.scrollY, y, `scrollHeading(${dir}) to end at ${y}`, 150);
    };
    await step(1, 'b', 1100);
    await step(1, 'c', 2200);
    await step(1, null, 2200);
    await step(-1, 'b', 1100);
    await step(-1, 'a', 0);
    await step(-1, null, 0);
    assert.strictEqual(w.__cap.scrollSync.length, 0, 'a heading jump dragged the editor along');
  });

  await test('scrollHeading goes on past headings the page cannot bring to the top', async () => {
    const { w } = await freshPage();
    await render(w, paragraphs(20) + '\n\n## A\n\nx\n\n## B\n\nx\n\n## C\n\nx\n');
    fakeLayout(w);
    // The page ends 600px above its last line.
    w.eval(`const move = window.scrollTo; const end = document.documentElement.scrollHeight - 600;
      window.scrollTo = (a, b) => move(0, Math.min(end, typeof a === 'object' ? a.top : b));
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 600 });`);
    // The heading report a scroll asks for runs on the next frame, queued before this one.
    const frame = () => new Promise(done => w.requestAnimationFrame(done));
    const step = async dir => { w.eval(`Quikan.scrollHeading(${dir})`); await frame(); return w.__cap.currentHeadingChanged.at(-1); };
    assert.deepStrictEqual([await step(1), await step(1), await step(1), await step(1)], ['a', 'b', 'c', 'c']);
    assert.deepStrictEqual([await step(-1), await step(-1)], ['b', 'a']);
    // The keys that ask for it are no scroll of the reader's own.
    w.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true }))`);
    assert.strictEqual(await step(1), 'b');
    // Once the reader scrolls, or tabs to a link that scrolls the page, the view decides again.
    for (const move of [`new Event('wheel')`, `new KeyboardEvent('keydown', { key: 'Tab' })`]) {
      w.eval(`window.dispatchEvent(${move}); window.scrollTo(0, 0)`);
      assert.strictEqual(await step(1), 'a');
    }
  });

  await test('scrollHeading stops at a heading in a summary, not at one inside a closed <details>', async () => {
    const { w } = await freshPage();
    await render(w, '# A\n\n' + paragraphs(3) + '\n\n<details><summary>\n\n## Sum\n\n</summary>\n\n## Inside\n\n</details>\n\n## B\n\n' + paragraphs(9));
    fakeLayout(w);
    w.eval(`Quikan.scrollToAnchor('a')`);
    const step = () => { w.eval('Quikan.scrollHeading(1)'); return w.__cap.currentHeadingChanged.at(-1); };
    assert.deepStrictEqual([step(), step()], ['sum', 'b']);
    w.eval(`Quikan.scrollToAnchor('sum')`);
    assert.strictEqual(w.document.querySelector('#content details').open, false, 'its heading was in view already');
    // Opened by the jump, its headings count at once.
    w.eval(`Quikan.scrollToAnchor('inside')`);
    assert.strictEqual(w.__cap.currentHeadingChanged.at(-1), 'inside');
    assert.strictEqual(step(), 'b');
  });

  await test('scrollHeading passes over hidden headings when nothing was jumped to before', async () => {
    const wrappers = [['<div hidden>', '</div>'], ['<details>\n<summary>S</summary>', '</details>']];
    for (const [open, close] of wrappers) {
      for (const boxlessDetails of [false, true]) {
        const { w } = await freshPage();
        await render(w, ['## Before', paragraphs(3), open, '## Inside', close, paragraphs(4), '## Visible', paragraphs(12)].join('\n\n'));
        fakeLayout(w, '', { boxlessDetails });
        const jump = (from, dir) => {
          w.eval(`window.dispatchEvent(new Event('wheel')); window.scrollTo(0, ${from}); Quikan.scrollHeading(${dir})`);
          return w.__cap.currentHeadingChanged.at(-1);
        };
        assert.strictEqual(jump(50, 1), 'visible');
        assert.strictEqual(w.eval('Quikan.scrollHeading(-1), window.scrollY'), 0, 'from the heading just jumped to');
        assert.strictEqual(jump(top(w, '#visible') + w.scrollY - 50, -1), 'before');
        assert.strictEqual(w.document.querySelectorAll('#content details[open]').length, 0);
      }
    }
  });

  await test('scrollHeading steps on from a heading written as HTML', async () => {
    const { w } = await freshPage();
    const html = ['x1', 'x2', 'x3'].map(id => `<h2 id="${id}">${id}</h2>`);
    const doc = title => paragraphs(12) + `\n\n# ${title}\n\n` + html.join('\n\nx\n\n') + '\n\nx\n';
    await render(w, doc('Last'));
    fakeLayout(w);
    // 1900px of page in a window of 700px: at 1200 it cannot scroll any further.
    w.eval(`Object.defineProperty(window, 'innerHeight', { configurable: true, value: 700 });
      window.scrollTo(0, 1200); window.scrollTo = () => {}; window.__to = [];
      Element.prototype.scrollIntoView = function () { window.__to.push(this.id); };`);
    const steps = dirs => { w.__to.length = 0; dirs.forEach(dir => w.Quikan.scrollHeading(dir)); return [...w.__to]; };
    assert.deepStrictEqual(steps([1, 1, 1, 1]), ['x1', 'x2', 'x3']);
    assert.deepStrictEqual(steps([-1]), ['x2']);
    // A redraw makes new elements of them.
    await render(w, doc('Title'));
    assert.deepStrictEqual(steps([1]), ['x3']);
    // The outline names only its own headings, also at the end of the page.
    assert.ok(w.__cap.currentHeadingChanged.every(id => !id.startsWith('x')), String(w.__cap.currentHeadingChanged));
  });

  await test('an outline or [TOC] entry goes to its heading, not to another element with that id', async () => {
    const { w } = await freshPage();
    await render(w, [paragraphs(3), '<div id="usage">a box</div>', paragraphs(6), '## Usage', '[own link](#usage)', '[TOC]', paragraphs(20)].join('\n\n'));
    fakeLayout(w);
    const click = selector => {
      const event = new w.MouseEvent('click', { bubbles: true, cancelable: true });
      w.eval('window.scrollTo(0, 0)');
      w.document.querySelector(selector).dispatchEvent(event);
      return event.defaultPrevented;
    };
    w.Quikan.scrollToAnchor('usage');
    await settlesAt(() => top(w, 'h2'), 0, 'the heading from the outline', 200);
    assert.strictEqual(click('#content nav a'), true, 'the native jump would go to the box');
    await settlesAt(() => top(w, 'h2'), 0, 'the heading from the [TOC]', 200);
    // A link the author wrote goes where the browser takes it: to the first element.
    assert.strictEqual(click('#content p a'), false);
    await settlesAt(() => top(w, 'div#usage'), 0, 'the box from an ordinary link', 200);
  });

  await test('a [TOC] entry followed during a redraw ends on its heading', async () => {
    const { w } = await freshPage({ fakeMermaid: true });
    const doc = v => ['[TOC]', fence('graph LR; A-->' + v), '<div id="usage">a box</div>', paragraphs(6), '## Usage', paragraphs(20)].join('\n\n');
    await render(w, doc('B'));
    await w.eval('Quikan.whenDrawn()');
    fakeLayout(w);
    await render(w, doc('C'));
    w.document.querySelector('#content nav a').dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
    await w.eval('Quikan.whenDrawn()');
    await settlesAt(() => top(w, 'h2'), 0, 'the heading', 300);
  });

  await test('a heading inside a closed <details> opens it', async () => {
    const { w } = await freshPage();
    const inside = '<details><summary>S</summary>\n\n<details><summary>T</summary>\n\n## Inside\n\n</details>\n\n</details>\n\n';
    const isOpen = () => [...w.document.querySelectorAll('#content details')].map(d => d.open);
    await render(w, paragraphs(5) + '\n\n' + inside + '[go](#inside)\n\n' + paragraphs(10));
    fakeLayout(w);
    w.eval(`Quikan.scrollToAnchor('inside')`);
    assert.deepStrictEqual(isOpen(), [true, true]);
    assert.strictEqual(w.scrollY, 500);
    w.eval(`document.querySelectorAll('#content details').forEach(d => { d.open = false; })`);
    w.document.querySelector('#content a').dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
    assert.deepStrictEqual(isOpen(), [true, true]);
  });

  await test('a link to a named anchor goes where one to an id does', async () => {
    for (const anchor of ['<a id="café"></a>', '<a name="café"></a>']) {
      const { w } = await freshPage();
      await render(w, ['[go](#caf%C3%A9)', '## Section', paragraphs(10), anchor, paragraphs(5), '<details><summary>S</summary>', anchor.replace('café', 'inside'), '</details>', '[in](#inside)', paragraphs(20)].join('\n\n'));
      fakeLayout(w);
      const click = selector => w.document.querySelector(selector).dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
      const fold = () => { click('.quikan-fold-button'); assert.ok(w.document.querySelector('.quikan-folded')); w.eval('window.scrollTo(0, 0)'); };
      const arrives = async (y, label) => {
        await settlesAt(() => w.scrollY, y, `${anchor} ${label}`, 150);
        assert.strictEqual(w.document.querySelector('.quikan-folded'), null, `${anchor} ${label}: still folded`);
      };
      w.Quikan.scrollToAnchor('café', true);
      await arrives(1200, 'from another document');
      assert.strictEqual(w.__cap.jumped.length, 1);
      fold();
      w.Quikan.scrollToAnchor('café');
      await arrives(1200, 'in a folded section');
      fold();
      click('#content p a');
      await arrives(1200, 'by a link');
      assert.strictEqual(w.__cap.jumped.length, 2, 'the place left was not kept for Back');
      w.eval('window.scrollTo(0, 0)');
      click('a[href="#inside"]');
      await arrives(1800, 'in a closed <details>');
      assert.strictEqual(w.document.querySelector('#content details').open, true);
    }
    const { w } = await freshPage();
    await render(w, [paragraphs(3), '<a name="x"></a>', paragraphs(3), '<a id="x"></a>', paragraphs(20)].join('\n\n'));
    fakeLayout(w);
    w.Quikan.scrollToAnchor('x');
    assert.strictEqual(w.scrollY, 700, 'an id wins over a name before it');
  });

  await test('a sync from the editor is followed to its line, unless the reader or a newer one takes over', async () => {
    const { w } = await freshPage();
    await render(w, paragraphs(60));
    fakeLayout(w, 'return window.__real && /^p[0-9]$/.test(el.textContent) ? 150 : 100;');
    // Real heights arrive as the first scroll gets there.
    w.eval(`const move = window.scrollTo;
      window.scrollTo = (...to) => { move(...to); window.__real = true; };
      Quikan.setScrollSyncEnabled(true);`);
    const sync = (...lines) => { w.__real = false; lines.forEach(line => w.Quikan.syncFromEditor(line, 0.5)); };
    sync(40);
    await settlesAt(() => w.scrollY, 2550, 'halfway into p20', 300);
    sync(40, 60);
    await settlesAt(() => w.scrollY, 3550, 'halfway into p30', 300);
    assert.deepStrictEqual([...w.__cap.scrollSync], [], 'the editor was sent its own place');
    sync(40);
    w.eval(`window.dispatchEvent(new Event('wheel')); window.scrollTo(0, 1500)`);
    await settlesAt(() => w.scrollY, 1500, 'the reader\'s own place', 300);
    assert.deepStrictEqual(Array.from(w.__cap.scrollSync, m => m.line), [20]);
  });

  await test('a layout that moves the view is no scroll of the reader, but corrects the line of one', async () => {
    const { w } = await freshPage();
    await render(w, paragraphs(60));
    fakeLayout(w, 'return window.__real && /^p[0-9]$/.test(el.textContent) ? 150 : 100;');
    w.Quikan.setScrollSyncEnabled(true);
    const lines = () => Array.from(w.__cap.scrollSync, m => m.line);
    w.scrollTo(0, 2000);
    await waitFor(() => lines().length === 1, 'the first scroll to be reported');
    await quietPeriod(100);
    // A picture above the view grows, and the browser keeps the text in place.
    w.eval('window.__y = 2200; window.__resized(); window.dispatchEvent(new Event("scroll"));');
    await quietPeriod(100);
    assert.deepStrictEqual(lines(), [40]);
    // The reader gets to blocks with estimated heights. The layout of that frame corrects them.
    w.eval(`window.scrollTo(0, 3000);
      requestAnimationFrame(() => { window.__real = true; window.__resized(); });`);
    await waitFor(() => lines().length === 3, 'the corrected line');
    assert.deepStrictEqual(lines(), [40, 60, 50]);
    await quietPeriod(100);
    w.eval('window.__y = 3100; window.__resized(); window.dispatchEvent(new Event("scroll"));');
    await quietPeriod(100);
    assert.strictEqual(lines().length, 3, 'a later layout is not the reader\'s');
  });

  await test('a heading asked for in one document does not scroll the next', async () => {
    const { w } = await freshPage({ fakeMermaid: true });
    fakeLayout(w);
    await render(w, fence('graph LR; A-->B') + '\n' + paragraphs(10) + '\n\n## Introduction\n');
    w.eval(`Quikan.scrollToAnchor('introduction'); Quikan.newDocument(); window.scrollTo(0, 0);`);
    await render(w, paragraphs(20) + '\n\n## Introduction\n\n' + paragraphs(20));
    await w.eval('Quikan.whenDrawn()');
    await quietPeriod(300);
    assert.strictEqual(w.scrollY, 0);
  });

  await test('a change of folder keeps the block being read where it was', async () => {
    const { w } = await freshPage();
    const doc = title => `# ${title}\n\n` + paragraphs(20);
    w.eval(`Quikan.setBaseURL('quikan-local://a/')`);
    await render(w, doc('One'));
    fakeLayout(w, 'return el.textContent === "Two" ? 340 : 100;');
    w.eval('window.scrollTo(0, 730)');
    const at = () => w.eval(`[...document.querySelectorAll('p')].find(e => e.textContent === 'p8').getBoundingClientRect().top`);
    const before = at();
    const node = w.document.querySelector('p');
    w.eval(`Quikan.setBaseURL('quikan-local://b/')`);
    await render(w, doc('Two'));
    await quietPeriod(300);
    assert.strictEqual(at(), before);
    assert.ok(!node.isConnected, 'a block with the old folder\'s pictures was reused');
    // Another document starts at its own top, whatever it shares with this one.
    w.eval(`Quikan.newDocument(); Quikan.setBaseURL('quikan-local://c/')`);
    const y = w.scrollY;
    await render(w, doc('One'));
    await quietPeriod(300);
    assert.strictEqual(w.scrollY, y, 'the page went after a block of the last document');
  });

  await test('no part of a long smooth scroll moves the editor', async () => {
    const { w } = await freshPage();
    await render(w, paragraphs(30) + '\n\n## Far\n\n' + paragraphs(30));
    fakeLayout(w);
    w.eval(`Element.prototype.scrollIntoView = function () {
        const to = window.__y + this.getBoundingClientRect().top;
        // By the clock, as a browser does, so a busy machine takes no longer.
        const from = window.__y;
        const start = Date.now();
        const step = () => { if (window.__y < to) { window.scrollTo(0, Math.min(to, from + (Date.now() - start) * 4)); setTimeout(step, 16); } };
        setTimeout(step, 16);
      };
      Quikan.setScrollSyncEnabled(true); Quikan.scrollToAnchor('far');`);
    await settlesAt(() => w.scrollY, 3000, 'the heading', 500);
    assert.strictEqual(w.__cap.scrollSync.length, 0);
    // The reader's own scroll counts at once.
    w.eval(`window.dispatchEvent(new Event('wheel')); window.scrollTo(0, 100)`);
    await waitFor(() => w.__cap.scrollSync.length > 0, 'the scroll to be reported');
  });

  await test('following an in-page link does not move the editor', async () => {
    const { w } = await freshPage();
    await render(w, '[go](#far)\n\n' + paragraphs(10) + '\n\n## Far\n\n' + paragraphs(10));
    fakeLayout(w);
    w.Quikan.setScrollSyncEnabled(true);
    w.document.querySelector('#content a').dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
    w.eval('window.scrollTo(0, 1100)'); // the browser follows the link
    await quietPeriod(100);
    assert.strictEqual(w.__cap.scrollSync.length, 0);
  });

  await test('printing waits for a render that is still under way', async () => {
    const { w } = await freshPage({ shiki: true });
    w.eval(`Quikan.setContent('# Title\\n\\n\`\`\`js\\nlet a = 1;\\n\`\`\`\\n');`);
    await w.eval('Quikan.whenDrawn()');
    assert.ok(w.document.querySelector('#content h1'), 'the page was printed empty');
  });

  await test('a hard line break separates words for the search', async () => {
    const { w } = await freshPage();
    w.eval('Element.prototype.getClientRects = () => [1]; Element.prototype.scrollIntoView = function () {};');
    await render(w, 'foo  \nbar\n\nx<br>\ny<br>z\n');
    const total = query => w.eval(`Quikan.search(${JSON.stringify(query)}, false).total`);
    assert.deepStrictEqual(['foo bar', 'foobar', 'x y', 'y z', 'yz'].map(total), [1, 0, 1, 1, 0]);
  });

  await test('a summary and the text after it are separate for the search', async () => {
    const { w } = await freshPage();
    await render(w, '<details open><summary>Foo</summary>bar</details>\n\nfoo\n\nbar\n');
    fakeLayout(w);
    const total = query => w.eval(`Quikan.search(${JSON.stringify(query)}, false).total`);
    assert.deepStrictEqual(['foobar', 'foo bar', 'foo', 'bar'].map(total), [0, 0, 2, 2]);
  });

  await test('the search counts what a <details> holds only while it is open', async () => {
    for (const boxlessDetails of [false, true]) {
      const { w } = await freshPage();
      await render(w, ['first needle', '<details>\n<summary>needle title</summary>\nloose needle', 'needle inside', '</details>', 'needle outside', 'last needle'].join('\n\n'));
      fakeLayout(w, '', { boxlessDetails });
      const details = w.document.querySelector('#content details');
      const current = () => w.document.querySelector('mark.quikan-search-current').parentElement.textContent;
      const status = () => { const { current, total } = w.__cap.searchResultsChanged.at(-1); return `${current}/${total}`; };
      const toggle = async open => {
        const y = w.scrollY;
        details.open = open; // jsdom sends the toggle event, as a browser does
        await waitFor(() => w.document.querySelectorAll('#content mark').length === (open ? 6 : 4), 'the matches to be counted again');
        assert.strictEqual(w.scrollY, y, 'the page moved');
      };
      w.eval(`Quikan.search('needle', false)`);
      assert.strictEqual(status(), '1/4');
      w.eval('Quikan.searchNext(); Quikan.searchNext();');
      assert.deepStrictEqual([status(), current()], ['3/4', 'needle outside']);
      // The match being read stays the current one when others appear or go above it.
      await toggle(true);
      assert.deepStrictEqual([status(), current()], ['5/6', 'needle outside']);
      await toggle(false);
      assert.deepStrictEqual([status(), current()], ['3/4', 'needle outside']);
      await toggle(true);
      w.eval('Quikan.searchPrevious()');
      assert.deepStrictEqual([status(), current()], ['4/6', 'needle inside']);
      // Its section closes: the next match on the page takes over.
      await toggle(false);
      assert.deepStrictEqual([status(), current()], ['3/4', 'needle outside']);
      assert.strictEqual(w.eval('Quikan.searchNext().current'), 4);
    }
  });

  await test('a closed section with the only matches is counted once it opens', async () => {
    const { w } = await freshPage();
    await render(w, 'first\n\n<details>\n<summary>S</summary>\n\nneedle\n\n</details>\n');
    fakeLayout(w);
    assert.strictEqual(w.eval(`Quikan.search('needle').total`), 0);
    const details = w.document.querySelector('#content details');
    details.open = true;
    await waitFor(() => w.__cap.searchResultsChanged.at(-1).total === 1, 'the match to be counted');
    assert.strictEqual(w.__cap.searchResultsChanged.at(-1).current, 1);
    details.open = false;
    await waitFor(() => w.__cap.searchResultsChanged.at(-1).total === 0, 'the match to go');
    const messages = w.__cap.searchResultsChanged.length;
    w.eval('Quikan.clearSearch()');
    details.open = true;
    await quietPeriod(120);
    assert.strictEqual(w.__cap.searchResultsChanged.length, messages, 'counted without a search');
  });

  await test('a heading asked for while diagrams draw ends exactly on it', async () => {
    const { w } = await freshPage({ fakeMermaid: true });
    await render(w, fence('graph LR; A-->B') + '\n' + paragraphs(10) + '\n\n## Below\n\n' + paragraphs(20));
    fakeLayout(w, 'return window.__real && /^p[0-9]$/.test(el.textContent) ? 150 : 100;');
    w.eval(`const go = Element.prototype.scrollIntoView;
      let calls = 0;
      Element.prototype.scrollIntoView = function () { go.call(this); if (++calls === 2) window.__real = true; };
      Quikan.scrollToAnchor('below');`);
    await w.eval('Quikan.whenDrawn()');
    await settlesAt(() => top(w, '#below'), 0, 'the anchor to settle at the top', 500);
  });

  await test('a reload keeps the block being read where it was', async () => {
    for (const diagram of [false, true]) {
      const { w } = await freshPage({ fakeMermaid: true });
      const doc = title => `# ${title}\n\n` + (diagram ? fence('graph LR; A-->B') + '\n' : '') + paragraphs(20);
      await render(w, doc('One'));
      await w.eval('Quikan.whenDrawn()');
      fakeLayout(w, 'return el.textContent === "Two" ? 340 : 100;');
      w.eval('window.scrollTo(0, 730)');
      const paragraph = `[...document.querySelectorAll('p')].find(e => e.textContent === 'p8').getBoundingClientRect().top`;
      const before = w.eval(paragraph);
      await render(w, doc('Two'));
      await w.eval('Quikan.whenDrawn()');
      await quietPeriod(300);
      assert.strictEqual(w.eval(paragraph), before, diagram ? 'with diagrams' : 'without diagrams');
    }
  });

  await test('the reader\'s scroll and editor sync during a redraw are not undone', async () => {
    for (const move of ['window.scrollTo(0, 900)', 'Quikan.syncFromEditor(20, 0)']) {
      const { w } = await freshPage({ fakeMermaid: true });
      const doc = v => fence('graph LR; A-->' + v) + '\n' + paragraphs(30);
      await render(w, doc('B'));
      await w.eval('Quikan.whenDrawn()');
      fakeLayout(w);
      w.eval('window.scrollTo(0, 100); Quikan.setScrollSyncEnabled(true);');
      await render(w, doc('C'));
      w.eval(move);
      const moved = w.scrollY;
      assert.notStrictEqual(moved, 100);
      await w.eval('Quikan.whenDrawn()');
      await quietPeriod(300);
      assert.strictEqual(w.scrollY, moved, move);
    }
  });

  await test('a render that draws nothing leaves no held position behind', async () => {
    const { w } = await freshPage({ shiki: true });
    w.__scrolled = 0;
    w.eval(`Element.prototype.scrollIntoView = function () { window.__scrolled++; }; window.scrollTo = function () {};
      window.mermaid = { initialize() {}, run(o) { o.nodes.forEach(n => { n.setAttribute('data-processed', 'true'); n.innerHTML = '<svg></svg>'; }); return Promise.resolve(); } };`);
    const base = '## Target\n\n';
    await render(w, base + fence('graph LR; A-->B'));
    await w.eval('Quikan.whenDrawn()');
    await w.eval(`Promise.all([Quikan.setContent(${JSON.stringify(base + '```js\nlet a\n```\n\n' + fence('graph LR; A-->C'))}), Quikan.setContent('<!-- blank -->')])`);
    await w.eval('Quikan.whenDrawn()');
    w.eval(`Quikan.scrollToAnchor('target')`);
    await render(w, base + 'edited\n\n' + fence('graph LR; A-->C'));
    await w.eval('Quikan.whenDrawn()');
    await quietPeriod(100);
    assert.strictEqual(w.__scrolled, 1, 'a later edit repeated an old navigation');
  });

  await test('waiting for diagrams to print ends when a diagram never finishes', async () => {
    const { w } = await freshPage();
    w.eval(`window.mermaid = { initialize() {}, run() { return new Promise(() => {}); } };
      const later = window.setTimeout.bind(window); window.setTimeout = (f, ms) => later(f, ms / 100);`);
    await render(w, fence('graph LR; A-->B'));
    const ended = await Promise.race([w.eval('Quikan.whenDrawn()').then(() => true), settle(2000).then(() => false)]);
    assert.ok(ended, 'whenDrawn never resolved');
  });

  async function searchDuringRedraw() {
    const { w } = await freshPage({ fakeMermaid: true });
    const doc = v => fence('graph LR; A-->' + v) + '\n' + paragraphs(30);
    await render(w, doc('B'));
    await w.eval('Quikan.whenDrawn()');
    fakeLayout(w);
    w.eval('Element.prototype.getClientRects = () => [1]; window.scrollTo(0, 100)');
    await render(w, doc('C'));
    const hits = w.eval("Quikan.search('p25')");
    assert.strictEqual(hits.total, 1);
    return { w };
  }

  await test('clearing a search during a diagram redraw preserves the reading position', async () => {
    const { w } = await searchDuringRedraw();
    w.eval('Quikan.clearSearch()');
    await w.eval('Quikan.whenDrawn()');
    assert.strictEqual(w.scrollY, 100);
  });

  await test('removing the diagram during a search keeps the active hit in view', async () => {
    const { w } = await searchDuringRedraw();
    await render(w, paragraphs(30));
    await w.eval('Quikan.whenDrawn()');
    const hit = w.document.querySelector('.quikan-search-current');
    assert.strictEqual(hit?.textContent, 'p25');
    assert.ok(hit.getBoundingClientRect().top >= 0 && hit.getBoundingClientRect().bottom <= w.innerHeight);
  });

  await test('the current search hit survives a diagram redraw', async () => {
    const { w } = await freshPage();
    w.eval(`Element.prototype.getClientRects = () => [1]; Element.prototype.scrollIntoView = function () {}; window.scrollTo = function () {};
      window.mermaid = { initialize() {}, run(o) { o.nodes.forEach(n => n.setAttribute('data-processed', 'true'));
        return new Promise(done => setTimeout(() => { o.nodes.forEach(n => { n.innerHTML = '<svg><foreignObject><div>needle</div></foreignObject></svg>'; }); done(); }, 200)); } };`);
    const doc = v => 'needle\n\n' + fence('graph LR; A-->' + v) + '\nneedle end\n';
    await render(w, doc('B'));
    await w.eval('Quikan.whenDrawn()');
    w.eval(`Quikan.search('needle'); Quikan.searchNext(); Quikan.searchNext();`);
    const current = () => w.eval(`[...document.querySelectorAll('mark.quikan-search-hit')].findIndex(m => m.classList.contains('quikan-search-current')) + 1`);
    assert.strictEqual(current(), 3);
    await render(w, doc('C'));
    await w.eval('Quikan.whenDrawn()');
    // The marks are rebuilt by a debounced refresh after the redraw.
    await settlesAt(current, 3, 'the current hit after the redraw', 200);
  });

  await test('a search starts at the first match of a new document, and stays on its match in a changed one', async () => {
    const { w } = await freshPage();
    const words = n => Array.from({ length: n }, (_, i) => `the p${i}`).join('\n\n');
    await render(w, words(9));
    w.eval('Element.prototype.getClientRects = () => [1]; Element.prototype.scrollIntoView = function () {};');
    w.eval(`Quikan.search('the'); Quikan.searchNext(); Quikan.searchNext();`);
    const last = () => ({ ...w.__cap.searchResultsChanged.at(-1) });
    const refreshed = async (markdown) => {
      const before = w.__cap.searchResultsChanged.length;
      await render(w, markdown);
      await waitFor(() => w.__cap.searchResultsChanged.length > before, 'the matches to be counted again');
      return last();
    };
    assert.deepStrictEqual(await refreshed(words(12)), { current: 3, total: 12 });
    w.eval('Quikan.newDocument()');
    assert.deepStrictEqual(await refreshed(words(7)), { current: 1, total: 7 });
    w.eval('Quikan.searchNext()');
    assert.deepStrictEqual(last(), { current: 2, total: 7 });
  });

  await test('search navigation uses the new hits before a delayed recount', async () => {
    const { w } = await freshPage();
    w.eval(`Element.prototype.getClientRects = () => [1];
      Element.prototype.scrollIntoView = function () {
        window.scrolled = this.isConnected ? this.closest('p').textContent : null;
      };`);
    await render(w, 'needle 1\n\nneedle 2');
    w.eval("Quikan.search('needle', false); Quikan.searchNext();");

    await render(w, 'needle A\n\nneedle B\n\nneedle C');
    assert.deepStrictEqual({ ...w.eval('Quikan.searchNext()') }, { current: 3, total: 3 });
    assert.strictEqual(w.scrolled, 'needle C');
  });

  await test('lazy highlighting keeps the search highlight', async () => {
    const { w } = await freshPage({ shiki: true });
    w.eval(`Element.prototype.getClientRects = () => [1]; Element.prototype.scrollIntoView = function () {};`);
    const md = Array.from({ length: 20 }, (_, i) => '```js\nlet needle' + i + ' = 1;\n```\n').join('\n');
    await render(w, md);
    w.eval(`Quikan.search('needle', false)`);
    await waitFor(() => w.document.querySelectorAll('[data-quikan-lazy]').length === 0 && w.document.querySelectorAll('mark.quikan-search-hit').length === 20, 'search to highlight every queued block');
    assert.strictEqual(w.document.querySelectorAll('[data-quikan-lazy]').length, 0, 'still queued');
    assert.strictEqual(w.document.querySelectorAll('mark.quikan-search-hit').length, 20);
  });

  await test('footnotes: one list after edits, and late definitions apply', async () => {
    const { w } = await freshPage();
    await render(w, 'a[^1] b[^2]\n\n[^1]: A\n');
    await render(w, 'a[^1] b[^2]\n\n[^1]: A\n[^2]: B\n');
    const content = w.document.getElementById('content');
    assert.ok(!content.textContent.includes('[^2]'), 'reference in an unchanged block stayed literal');
    assert.strictEqual(content.querySelectorAll('section.footnotes').length, 1);
    await render(w, 'a[^1] b[^2]\n\n[^1]: A\n[^2]: B\n\nmore\n');
    await render(w, 'a[^1] b[^2]\n\n[^1]: A\n[^2]: B\n\nmore\n\nagain\n');
    assert.strictEqual(content.querySelectorAll('section.footnotes').length, 1, 'footnote list duplicated');
    assert.strictEqual(content.lastElementChild.tagName, 'SECTION', 'the list stays at the end');
  });

  await test('incremental render updates formulas and reference links', async () => {
    const { w } = await freshPage();
    await render(w, 'value $a$\n\n[x][r]\n\n[r]: /one\n');
    await render(w, 'value $b$\n\n[x][r]\n\n[r]: /two\n');
    assert.strictEqual(w.document.querySelector('#content annotation').textContent, 'b');
    assert.strictEqual(w.document.querySelector('#content a').getAttribute('href'), '/two');
    w.eval('Quikan.setMathOptions({ bracketDelimiters: true })');
    await render(w, '\\(c\\)\n');
    w.eval('Quikan.setMathOptions({ bracketDelimiters: false })');
    await render(w, '\\(c\\)\n');
    assert.strictEqual(w.document.querySelector('#content .katex'), null);
  });
};
