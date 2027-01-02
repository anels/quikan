const {
  path, assert, WEB_DIR, waitFor, quietPeriod, freshPage, render, rendersInLinearTime, slugReference, test, fakeLayout, paragraphs, fence,
} = require('./harness');

module.exports = async function () {
  await test('an image keeps its width, and a width wins over a height', async () => {
    const { w } = await freshPage();
    await render(w, '<img src="pic.png" width="120" height="80" alt="x">\n');
    const img = w.document.querySelector('#content img');
    assert.ok(img, 'no image');
    assert.strictEqual(img.getAttribute('width'), '120', 'the width should survive sanitizing');
    assert.strictEqual(img.getAttribute('height'), '80', 'the height should survive sanitizing');
    // jsdom has no layout, so the rule itself is pinned: a width must win over
    // the given height, or a max-width-clamped image squashes.
    const css = require('fs').readFileSync(path.join(WEB_DIR, 'quikan-base.css'), 'utf8');
    assert.match(css, /img:where\(\[width\]\)\s*\{[^}]*height:\s*auto/, 'the width-over-height rule is missing');
  });

  await test('re-render replaces content cleanly (external update path)', async () => {
    const { w } = await freshPage();
    await render(w, '# First\n\npara one [^1]\n\n[^1]: a\n');
    await render(w, '# Second\n\npara two\n');
    assert.ok(w.document.querySelector('h1#second'), 'second content missing');
    assert.strictEqual(w.document.querySelectorAll('h1').length, 1, 'old content leaked');
    assert.strictEqual(w.document.querySelectorAll('.footnote, [id^="fn:"]').length, 0, 'old footnotes leaked');
    const h = Array.from(w.__cap.headingsExtracted.at(-1));
    assert.strictEqual(h.length, 1);
    assert.strictEqual(String(h[0].anchor), 'second');
  });

  await test('tables, code, katex sanity render', async () => {
    const { w } = await freshPage();
    await render(w, '| a | b |\n|---|---|\n| 1 | 2 |\n\n```swift\nlet x = 1\n```\n\nInline $x^2$ math.\n');
    assert.ok(w.document.querySelector('#content table'), 'table missing');
    assert.ok(w.document.querySelector('#content pre code'), 'code block missing');
    assert.ok(w.document.querySelector('#content .katex'), 'inline math missing');
    assert.ok(w.document.querySelector('#content p'), 'paragraph missing');
  });

  await test('escaped backslash before ( [ with bracket delimiters stays text (#31)', async () => {
    const { w } = await freshPage();
    w.eval(`Quikan.setMathOptions({ bracketDelimiters: true });`);
    await render(w, '\\\\(x\\\\) and \\\\[y\\\\]');
    assert.strictEqual(
      w.document.getElementById('content').innerHTML,
      '<p>\\(x\\) and \\[y\\]</p>\n',
    );
  });

  await test('callout: default title, icon, markdown body', async () => {
    const { w } = await freshPage();
    await render(w, '> [!NOTE]\n> Care with **bold**.\n');
    const box = w.document.querySelector('#content .callout.callout-note');
    assert.ok(box, 'callout div missing');
    assert.ok(!box.querySelector('blockquote'), 'should not remain a blockquote');
    const title = box.querySelector('.callout-title');
    assert.ok(title, 'title missing');
    assert.strictEqual(title.textContent, 'Note');
    assert.ok(title.querySelector('svg.callout-icon'), 'icon missing');
    assert.ok(box.querySelector('strong'), 'body markdown not rendered');
    assert.strictEqual(box.querySelector('p:not(.callout-title)').textContent, 'Care with bold.');
  });

  await test('callout: custom title is the whole first line, case-insensitive', async () => {
    const { w } = await freshPage();
    await render(w, '> [!warning] Watch out\n> body line\n');
    const box = w.document.querySelector('#content .callout.callout-warning');
    assert.ok(box, 'callout-warning missing');
    assert.strictEqual(box.querySelector('.callout-title').textContent, 'Watch out');
    const body = [...box.children].filter(e => e.tagName === 'P' && !e.classList.contains('callout-title'));
    assert.deepStrictEqual(body.map(p => p.textContent), ['body line'], 'custom title leaked into the body');
  });

  await test('callout: plain, nested, list-embedded and unknown stay blockquotes', async () => {
    const { w } = await freshPage();
    const md = '> plain quote\n\n> outer\n> > [!NOTE]\n> > inner\n\n- item\n\n  > [!TIP]\n  > in list\n\n> [!CUSTOM]\n> unknown\n';
    await render(w, md);
    assert.ok(w.document.querySelector('#content blockquote'), 'plain quote missing');
    assert.strictEqual(w.document.querySelectorAll('#content .callout').length, 0, 'nested/unknown rendered as callout');
  });

  await test('callout: empty alert, list body, escaped title markup', async () => {
    const { w } = await freshPage();
    await render(w, '> [!CAUTION]\n\n> [!TIP]\n> - one\n> - two\n\n> [!NOTE] <b onmouseover=alert(1)>evil</b>\n> safe\n');
    const caution = w.document.querySelector('#content .callout-caution');
    assert.ok(caution, 'empty callout missing');
    assert.strictEqual([...caution.children].filter(e => e.tagName === 'P').length, 1, 'empty callout should hold only the title');
    const tip = w.document.querySelector('#content .callout-tip');
    assert.ok(tip && tip.querySelectorAll('ul li').length === 2, 'list body missing');
    const note = w.document.querySelector('#content .callout-note');
    assert.ok(note, 'note missing');
    assert.strictEqual(note.querySelectorAll('b').length, 0, 'raw <b> survived in the title');
    assert.ok(note.querySelector('.callout-title').textContent.includes('<b'), 'title should stay escaped text');
  });

  await test('callout: a custom title draws inline Markdown, but HTML as text', async () => {
    const { w } = await freshPage();
    const title = () => w.document.querySelector('#content .callout-title span');
    const body = () => [...w.document.querySelectorAll('#content .callout > p:not(.callout-title)')].map(p => p.textContent);
    await render(w, '> [!NOTE] **Bold** `x` &amp; ==m== $y$ [l](http://e.x/)\n> body **b**\n');
    assert.deepStrictEqual(['strong', 'code', 'mark', '.katex', 'a'].map(sel => title().querySelectorAll(sel).length), [1, 1, 1, 1, 1]);
    assert.ok(title().textContent.startsWith('Bold x & m '), title().textContent);
    assert.deepStrictEqual(body(), ['body b']);
    for (const [line, text] of [
      ['**<i>a</i>** <img src=x onerror=alert(1)> b', '<i>a</i> <img src=x onerror=alert(1)> b'],
      ['<code>a & <img src=x onerror=alert(1) </code> &lt;', '<code>a & <img src=x onerror=alert(1) </code> <'],
    ]) {
      await render(w, `> [!TIP] ${line}\n> body\n`);
      assert.strictEqual(title().textContent, text);
      assert.strictEqual(title().querySelectorAll('i, img, code').length, 0);
      assert.deepStrictEqual(body(), ['body']);
    }
    // The title ends with its line, and markup that does not is no title.
    for (const end of ['', '  ', '   ']) {
      await render(w, `> [!TIP] A *b*${end}\n> *c* d\n`);
      assert.deepStrictEqual([title().textContent, ...body()], ['A b', 'c d']);
    }
    await render(w, '> [!TIP] **a\n> b** c\n');
    assert.strictEqual(w.document.querySelectorAll('#content blockquote strong').length, 1);
  });

  await test('lightbox: open, caption, Esc close, linked image excluded', async () => {
    const { w } = await freshPage();
    const md = '![demo](https://example.com/a.png)\n\n[![alt](https://example.com/img.png)](https://example.com/target)\n';
    await render(w, md);
    const imgs = w.document.querySelectorAll('#content img');
    assert.strictEqual(imgs.length, 2, 'expected two images');

    imgs[0].dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
    const overlay = w.document.querySelector('.quikan-lightbox');
    assert.ok(overlay, 'overlay missing');
    assert.strictEqual(overlay.querySelector('.quikan-lightbox-img').src, 'https://example.com/a.png');
    assert.strictEqual(overlay.querySelector('.quikan-lightbox-caption').textContent, 'demo');
    assert.strictEqual(w.document.documentElement.style.overflow, 'hidden', 'scroll not locked');

    w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.ok(!w.document.querySelector('.quikan-lightbox'), 'Esc did not close');
    assert.strictEqual(w.document.documentElement.style.overflow, '', 'scroll lock not restored');

    await w.eval('window.__cap.linkClicked = []');
    imgs[1].dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
    assert.ok(!w.document.querySelector('.quikan-lightbox'), 'lightbox opened for a linked image');
    assert.strictEqual(w.__cap.linkClicked.at(-1), 'https://example.com/target', 'link click was swallowed');
  });

  await test('lightbox: click outside closes, reopening swaps content', async () => {
    const { w } = await freshPage();
    await render(w, '![one](https://example.com/1.png)\n\n![two](https://example.com/2.png)\n');
    const imgs = w.document.querySelectorAll('#content img');
    imgs[0].dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
    assert.ok(w.document.querySelector('.quikan-lightbox'), 'overlay missing');
    w.document.body.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
    assert.ok(!w.document.querySelector('.quikan-lightbox'), 'click outside did not close');

    imgs[1].dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
    assert.ok(w.document.querySelector('.quikan-lightbox'), 'overlay did not reopen');
    assert.strictEqual(w.document.querySelector('.quikan-lightbox-img').src, 'https://example.com/2.png');
    assert.strictEqual(w.document.querySelectorAll('.quikan-lightbox').length, 1, 'stale overlays remain');
  });

  await test('lightbox: closes when another document opens', async () => {
    const { w } = await freshPage();
    await render(w, '![one](https://example.com/1.png)\n');
    w.document.querySelector('#content img').dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
    assert.ok(w.document.querySelector('.quikan-lightbox'));
    await render(w, '![one](https://example.com/1.png)\n\nedited\n');
    assert.ok(w.document.querySelector('.quikan-lightbox'), 'an edit of the same document closed it');
    w.eval('Quikan.newDocument()');
    await render(w, 'other\n');
    assert.strictEqual(w.document.querySelector('.quikan-lightbox'), null);
    assert.strictEqual(w.document.documentElement.style.overflow, '');
  });

  await test('the address of a hovered link goes away with the link', async () => {
    const { w } = await freshPage();
    w.__cap.linkHovered = w.eval('[]');
    const over = (type, selector) => w.document.querySelector(selector).dispatchEvent(new w.MouseEvent(type, { bubbles: true }));
    const seen = () => [...w.__cap.linkHovered.splice(0)];
    await render(w, '[a](a.md)\n\ntext\n');
    over('mouseover', '#content a');
    over('mouseout', '#content a');
    over('mouseover', '#content p:last-child');
    assert.deepStrictEqual(seen(), ['a.md', '']);
    // The menu can open without the pointer.
    over('contextmenu', '#content a');
    over('mouseover', '#content p:last-child');
    assert.deepStrictEqual(seen(), ['a.md', '']);
    // A link in a diagram has its address in xlink:href.
    await render(w, '<svg><a xlink:href="b.md"><text>b</text></a></svg>\n');
    over('contextmenu', '#content svg text');
    over('mouseout', '#content svg text');
    assert.deepStrictEqual(seen(), ['b.md', '']);
    await render(w, '[a](a.md)\n\ntext\n');
    // Redrawn without the link, which reports no mouseout then.
    over('mouseover', '#content a');
    await render(w, 'text\n');
    over('mouseover', '#content p');
    over('mouseover', '#content');
    assert.deepStrictEqual(seen(), ['a.md', '']);
    // Another document opens under a still pointer; the same link there counts as new.
    await render(w, '[a](a.md)\n');
    over('mouseover', '#content a');
    w.eval('Quikan.newDocument()');
    assert.deepStrictEqual(seen(), ['a.md', '']);
    await render(w, '[a](a.md) again\n');
    over('mouseover', '#content a');
    assert.deepStrictEqual(seen(), ['a.md']);
  });

  await test('scroll sync: block line map maps blocks to source lines', async () => {
    const { w } = await freshPage();
    const md = [
      '# Title',
      '',
      'Intro paragraph.',
      '',
      '```js',
      'let x = 1;',
      '```',
      '',
      '$$',
      'a + b',
      '$$',
      '',
      '> [!NOTE]',
      '> note body',
      '',
      '## Section',
    ].join('\n') + '\n';
    await render(w, md);
    const map = JSON.parse(await w.eval('JSON.stringify(Quikan.__debugLineMap())'));
    assert.deepStrictEqual(map, [
      { start: 0, end: 0, tag: 'H1' },
      { start: 2, end: 2, tag: 'P' },
      { start: 4, end: 6, tag: 'DIV' },
      { start: 8, end: 10, tag: 'P' },
      { start: 12, end: 13, tag: 'DIV' },
      { start: 15, end: 15, tag: 'H2' },
    ]);
  });

  for (const [label, n, source] of [
    ['code spans and escapes', 1500, n => 'Use `f` and \\$ here.\n'.repeat(n)],
    ['a line of dashes that is no table rule', 7500, n => 'a\n|' + '-'.repeat(n) + 'x\n'],
    ['open footnotes', 5000, n => '[^'.repeat(n) + '\n'],
    ['open abbreviations', 5000, n => '*['.repeat(n) + '\n'],
    // Each pair of "*" is a walk of its own, which must not push the paragraph's out of the cache.
    ['emphasis all along a paragraph', 1250, n => Array.from({ length: n }, (_, i) => `k_${i}: v*${i} 12:01:00 :x${i}: `).join('')],
  ]) {
    await test(`${label}: a document four times as long takes about four times as long`, async () => {
      const { w } = await freshPage();
      await rendersInLinearTime(w, source, n, label);
    });
  }

  // Only older WebKit is slow without it, so the time cannot be measured here.
  await test('marked tries its block rules at the start of the text only', async () => {
    const { w } = await freshPage();
    const scanning = w.eval(`Object.values(marked.Lexer.rules.block).flatMap(rules => Object.entries(rules))
      .filter(([, rule]) => rule instanceof RegExp && rule.source[0] === '^' && !rule.sticky).map(([name]) => name).join()`);
    assert.strictEqual(scanning, '');
    assert.ok(w.eval('marked.Lexer.rules.block.gfm.hr.sticky'), 'no rules found');
  });

  await test('many headings of one name are not compared each with each', async () => {
    const { w } = await freshPage();
    // Counted, not timed: jsdom itself takes too long for enough headings to tell.
    w.eval(`window.__steps = 0;
      const has = Set.prototype.has, find = Array.prototype.find;
      Set.prototype.has = function (x) { window.__steps++; return has.call(this, x); };
      Array.prototype.find = function (f, self) { return find.call(this, function (...a) { window.__steps++; return f.apply(self, a); }); };`);
    await render(w, '# A\n'.repeat(500));
    assert.strictEqual(w.document.querySelector('h1:last-child').id, 'a-499');
    assert.ok(w.__steps < 50 * 500, `${w.__steps} steps for 500 headings`);
  });

  await test('scroll sync: escapes and code inside math do not shift the lines after it', async () => {
    const { w } = await freshPage();
    const lines = () => JSON.parse(w.eval('JSON.stringify(Quikan.__debugLineMap())')).map(e => [e.start, e.end]);
    const after = '\n\np0\n\np1\n\np2\n';
    for (const math of ['$a b$', '$a \\\\ b$', '$a \\$ b \\$ c$', '$`a`$', '$a \\$ b$ and $c \\\\ d$']) {
      await render(w, math + after);
      assert.deepStrictEqual(lines(), [[0, 0], [2, 2], [4, 4], [6, 6]], math);
    }
    for (const inside of ['a\nb', 'a \\\\\nb \\\\', '\\$a\n`b`']) {
      await render(w, '$$\n' + inside + '\n$$' + after);
      assert.deepStrictEqual(lines(), [[0, 3], [5, 5], [7, 7], [9, 9]], inside);
    }
    await w.eval('Quikan.setMathOptions({ bracketDelimiters: true })');
    await render(w, '\\[ a `b`\nc \\]' + after);
    assert.deepStrictEqual(lines(), [[0, 1], [3, 3], [5, 5], [7, 7]], 'bracket math');
  });

  await test('scroll sync: a block right after the front matter starts at its own line', async () => {
    const { w } = await freshPage();
    const first = () => w.eval('Quikan.__debugLineMap()[0].start');
    await render(w, '---\ntitle: x\n---\n# Head\n');
    assert.strictEqual(first(), 3);
    await render(w, '---\ntitle: x\n---\n\n# Head\n');
    assert.strictEqual(first(), 4);
    await render(w, '---\ntitle: x\n---\n$x$ first\n');
    assert.strictEqual(first(), 3);
    await render(w, '$x$ first\n');
    assert.strictEqual(first(), 0);
  });

  await test('scroll sync: preview scroll reports its line, syncFromEditor is safe', async () => {
    const { w } = await freshPage();
    await render(w, '# T\n\nfirst\n\nsecond\n');
    // jsdom has no layout engine: give the blocks fake geometry so the
    // top-of-viewport lookup can tell them apart.
    await w.eval(`document.querySelectorAll('#content > *').forEach((el, i) => {
      Object.defineProperty(el, 'offsetTop', { value: i * 200 });
      Object.defineProperty(el, 'offsetHeight', { value: 150 });
    });`);
    // Opening the editor tells it the place, unless that is the top.
    await w.eval('window.__cap.scrollSync = []; Quikan.setScrollSyncEnabled(true);');
    assert.strictEqual(w.eval('window.__cap.scrollSync.length'), 0);
    w.eval('Quikan.setScrollSyncEnabled(false); window.scrollY = 475; Quikan.setScrollSyncEnabled(true); Quikan.setScrollSyncEnabled(true);');
    assert.deepStrictEqual(w.eval('JSON.stringify(window.__cap.scrollSync)'), '[{"line":4.5}]');
    // An editor that was open all along keeps its place.
    w.eval('window.__cap.scrollSync = []; Quikan.setScrollSyncEnabled(false); Quikan.setScrollSyncEnabled(true, true);');
    assert.strictEqual(w.eval('window.__cap.scrollSync.length'), 0);
    w.eval('window.scrollY = 0; window.__cap.scrollSync = [];');
    await w.eval('window.dispatchEvent(new Event("scroll"));');
    await w.eval('new Promise((resolve) => requestAnimationFrame(resolve));');
    assert.strictEqual(await w.eval('window.__cap.scrollSync.length'), 1, 'no scrollSync message posted');
    assert.strictEqual(await w.eval('window.__cap.scrollSync[0].line'), 0, 'wrong line reported at the top');
    // jsdom cannot scroll, so the calls are counted instead.
    w.eval('window.__scrolls = 0; window.scrollTo = function () { window.__scrolls += 1; };');
    w.Quikan.syncFromEditor(2, 0.5);
    assert.strictEqual(w.__scrolls, 1, 'the preview follows the editor');
    w.Quikan.setScrollSyncEnabled(false);
    w.Quikan.syncFromEditor(4);
    assert.strictEqual(w.__scrolls, 1, 'with the sync off it stays');
  });

  await test('scroll sync: a block that is not displayed has no place in either direction', async () => {
    const long = Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n');
    // Without headings a [TOC] is hidden.
    for (const hidden of ['<div hidden>x</div>', '[TOC]']) {
      const { w } = await freshPage();
      await render(w, [hidden, long, hidden, paragraphs(12)].join('\n\n'));
      fakeLayout(w);
      w.eval('window.__cap.scrollSync = []; Quikan.setScrollSyncEnabled(true); window.scrollTo(0, 50);');
      await waitFor(() => w.__cap.scrollSync.length > 0, 'the scroll to be reported');
      assert.strictEqual(w.__cap.scrollSync.at(-1).line, 22, 'halfway through lines 2 to 41');
      w.Quikan.syncFromEditor(43, 0);
      assert.strictEqual(w.scrollY, 100, 'a line of the hidden block is at the end of the block before it');
      w.Quikan.syncFromEditor(45, 0);
      assert.strictEqual(w.scrollY, 100);
      w.Quikan.syncFromEditor(47, 0);
      assert.strictEqual(w.scrollY, 200);
      w.Quikan.scrollToLine(44);
      assert.strictEqual(w.scrollY, 0, 'a search hit in the hidden block goes to the block before it');
      assert.strictEqual(w.document.querySelector('.quikan-flash'), null, 'and that block is not the hit');
    }
    const { w } = await freshPage();
    await render(w, '<div hidden>x</div>');
    fakeLayout(w);
    w.eval('window.__cap.scrollSync = []; Quikan.setScrollSyncEnabled(true); window.scrollTo(0, 50); Quikan.syncFromEditor(0, 0); Quikan.scrollToLine(1);');
    await quietPeriod(50);
    assert.strictEqual(w.__cap.scrollSync.length, 0, 'a page that shows nothing has no line');
  });

  await test('scroll sync: the elements of one HTML block share its lines as one box', async () => {
    const { w } = await freshPage();
    const block = '<h1>Title</h1>\n<p hidden>x</p>\n<p>second</p>\n<p>last</p>';
    await render(w, 'before\n\n' + block + '\n\n' + paragraphs(12));
    fakeLayout(w); // the block is on lines 2 to 5, from 100 to 400
    w.eval('window.__cap.scrollSync = []; Quikan.setScrollSyncEnabled(true);');
    const synced = position => { w.Quikan.syncFromEditor(Math.floor(position), position % 1); return w.scrollY; };
    assert.deepStrictEqual([2, 3, 4, 5.5, 6, 7].map(synced), [100, 175, 250, 362.5, 400, 400]);
    const reported = async y => {
      const count = w.__cap.scrollSync.length;
      w.eval(`window.dispatchEvent(new Event('wheel')); window.scrollTo(0, ${y})`);
      await waitFor(() => w.__cap.scrollSync.length > count, 'the scroll to be reported');
      return w.__cap.scrollSync.at(-1).line;
    };
    const lines = [];
    for (const y of [100, 175, 250, 325, 399]) { lines.push(await reported(y)); }
    assert.deepStrictEqual(lines.slice(0, 4), [2, 3, 4, 5]);
    assert.ok(lines[4] > 5.9 && lines[4] < 6);
    // A search result knows the line, not which of the elements it is in: all of them light up.
    const hit = line => { w.Quikan.scrollToLine(line); return w.scrollY; };
    assert.deepStrictEqual([3, 6].map(hit), [100, 300]);
    const lit = Array.from(w.document.querySelectorAll('.quikan-flash'), el => el.textContent);
    assert.deepStrictEqual(lit, ['Title', 'second', 'last']);
  });

  await test('scroll sync: the first block takes in the space above it, so the tops meet', async () => {
    for (const before of ['', '---\ntitle: x\n---\n', '<div hidden>x</div>\n\n']) {
      const { w } = await freshPage();
      await render(w, before + '# Title\n\n' + paragraphs(20));
      fakeLayout(w);
      w.eval(`const blocksTop = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetTop').get;
        Object.defineProperty(HTMLElement.prototype, 'offsetTop', { configurable: true, get() { return blocksTop.call(this) + 48; } });
        window.__cap.scrollSync = []; Quikan.setScrollSyncEnabled(true);`);
      const line = before.split('\n').length - 1;
      const synced = position => { w.Quikan.syncFromEditor(position, 0); return w.scrollY; };
      assert.deepStrictEqual([line + 6, 0, line, line + 0.5, line + 1, line + 2].map(synced), [348, 0, 0, 74, 148, 148]);
      w.eval(`window.dispatchEvent(new Event('wheel')); window.scrollTo(0, 74)`);
      await waitFor(() => w.__cap.scrollSync.length > 0, 'the scroll to be reported');
      assert.strictEqual(w.__cap.scrollSync.at(-1).line, line + 0.5, 'the same place the other way');
    }
  });

  await test('frontmatter: leading --- block is stripped, unclosed stays a break', async () => {
    const { w } = await freshPage();
    await render(w, '---\ntitle: Test\ntags: [a, b]\n---\n\n# Body\n');
    assert.ok(w.document.querySelector('h1#body'), 'h1 missing');
    assert.strictEqual(w.document.querySelectorAll('hr').length, 0, 'frontmatter drew a thematic break');
    assert.ok(!/\btitle:/.test(w.document.getElementById('content').textContent), 'YAML leaked into content');
    await render(w, '---\nunclosed\n');
    assert.strictEqual(w.document.querySelectorAll('hr').length, 1, 'unclosed --- should stay a break');
  });

  await test('front matter shows as a table once it is turned on', async () => {
    const { w } = await freshPage();
    const table = () => w.document.querySelector('body > .quikan-front-matter');
    const rows = () => [...table().rows].map(row => [...row.cells].map(cell => cell.textContent));
    const page = yaml => render(w, `---\n${yaml}\n---\n\n# Body\n`);
    await page('title: Off');
    assert.strictEqual(table(), null, 'it is off at first');

    w.Quikan.setFrontMatterShown(true);
    await page([
      '# a comment', 'title: "Field: \\"notes\\""', "place: 'the lake''s end' # north", 'time: 12:30 # local', 'url: https://a.b/#c', 'draft:', '',
      'tags: [sky, "a, b", lake]', 'people:', '  - Ada', '# between', '  - Bo # guest', '标题: 值',
      'summary: >', '  One', '  line.', '', '  Two.', 'poem: |', '  a', '    b', 'html: <img src=x onerror=alert(1)>',
    ].join('\n'));
    assert.deepStrictEqual(rows(), [
      ['title', 'Field: "notes"'], ['place', "the lake's end"], ['time', '12:30'], ['url', 'https://a.b/#c'], ['draft', ''],
      ['tags', 'sky, a, b, lake'], ['people', 'Ada, Bo'], ['标题', '值'],
      ['summary', 'One line.\nTwo.'], ['poem', 'a\n  b'], ['html', '<img src=x onerror=alert(1)>'],
    ]);
    assert.strictEqual(table().querySelector('img'), null, 'markup in a value became an element');
    assert.strictEqual(table().nextElementSibling.id, 'content');
    assert.ok(!w.document.getElementById('content').textContent.includes('notes'));

    // What is more than a value or a list of them stays as it was written.
    await page('author:\n  name: Ada\n  langs: [a]\nmap: { a: 1 }\nnested: [[1], 2]\nlist:\n- a: 1\n  b: 2');
    assert.deepStrictEqual(rows(), [
      ['author', 'name: Ada\nlangs: [a]'], ['map', '{ a: 1 }'], ['nested', '[[1], 2]'], ['list', '- a: 1\n  b: 2'],
    ]);
    // Notes, empty items and values that go on in the next lines.
    await page('# made by hand\n\ntags: # mine\n  # inner\n  - "a: b"\n  - c\nflow: ["a, b", \'c\', d, ] # not [e]\nnone: []\nrisky: "\\x41"\n'
      + 'keep: |+\n  one\n\nfold: >-\n  one\n  two\nlong: first\n  second\nlinks:\n  - url: x\nmarks:\n  - &a b\n');
    assert.deepStrictEqual(rows(), [
      ['tags', 'a: b, c'], ['flow', 'a, b, c, d'], ['none', ''], ['risky', '\\x41'], ['keep', 'one'], ['fold', 'one two'],
      ['long', 'first\nsecond'], ['links', '- url: x'], ['marks', '- &a b'],
    ]);
    await page('title: x\n? odd\n: value');
    assert.deepStrictEqual(rows(), [['title: x\n? odd\n: value']], 'what cannot be split is shown whole');

    await render(w, '# None\n');
    assert.strictEqual(table(), null, 'a document without front matter kept the last table');
    await page('title: On');
    w.Quikan.setFrontMatterShown(false);
    await page('title: On');
    assert.strictEqual(table(), null, 'turned off, it stayed');
  });

  await test('front matter of an unusual size or shape does not hold up the page', async () => {
    const { w } = await freshPage();
    w.Quikan.setFrontMatterShown(true);
    const spaced = n => {
      const gap = ' '.repeat(n);
      return `---\ntags: [${gap}{}]\nmore: [x${gap}{}]\nplain: a${gap}b\n---\n\nBody\n`;
    };
    await rendersInLinearTime(w, spaced, 5000, 'long runs of spaces');
    assert.strictEqual(w.document.querySelectorAll('.quikan-front-matter tr').length, 3);
    await render(w, `---\ndata: |\n${'  x\n'.repeat(200000)}---\n\nLong\n`);
    assert.strictEqual(w.document.getElementById('content').textContent.trim(), 'Long');
  });

  await test('front matter goes when it is turned off, with nothing else in the file', async () => {
    const { w } = await freshPage();
    for (const body of ['', '<!-- draft -->\n']) {
      w.Quikan.setFrontMatterShown(true);
      await render(w, `---\ntitle: x\n---\n${body}`);
      assert.ok(w.document.querySelector('.quikan-front-matter'));
      w.Quikan.setFrontMatterShown(false);
      await render(w, `---\ntitle: x\n---\n${body}`);
      assert.strictEqual(w.document.querySelector('.quikan-front-matter'), null);
      assert.deepStrictEqual(JSON.parse(w.eval('JSON.stringify(Quikan.__debugLineMap())')), []);
    }
  });

  await test('front matter alone replaces the page, and an unchanged table is kept', async () => {
    const { w } = await freshPage();
    w.Quikan.setFrontMatterShown(true);
    await render(w, '---\ntitle: x\n---\n\nBody\n');
    const table = w.document.querySelector('.quikan-front-matter');
    await render(w, '---\ntitle: x\n---\n\nBody two\n');
    assert.strictEqual(w.document.querySelector('.quikan-front-matter'), table);
    await render(w, '---\ntitle: y\n---\n');
    assert.strictEqual(w.document.querySelector('.quikan-front-matter td').textContent, 'y');
    assert.strictEqual(w.document.getElementById('content').textContent.trim(), '');
  });

  await test('front matter on show is found by a search and has its source lines', async () => {
    const { w } = await freshPage();
    w.eval('Element.prototype.getClientRects = () => [1]; Element.prototype.scrollIntoView = function () {};');
    w.Quikan.setFrontMatterShown(true);
    await render(w, '---\ntitle: sky\ntags: [sky]\n---\n\nThe sky.\n');
    const marks = () => w.document.querySelectorAll('.quikan-front-matter mark').length;
    assert.strictEqual(w.Quikan.search('sky', false).total, 3);
    assert.strictEqual(marks(), 2);
    assert.strictEqual(w.Quikan.search('skyThe', false).total, 0, 'a match ran from the table into the text');
    w.Quikan.clearSearch();
    assert.strictEqual(marks(), 0);
    assert.deepStrictEqual(JSON.parse(w.eval('JSON.stringify(Quikan.__debugLineMap())')),
      [{ start: 0, end: 3, tag: 'TABLE' }, { start: 5, end: 5, tag: 'P' }]);
  });

  await test('front matter that changes keeps the place being read', async () => {
    const { w } = await freshPage();
    fakeLayout(w, `return el.tagName === 'TABLE' ? el.rows.length * 100 : 100;`);
    const page = yaml => render(w, `---\n${yaml}\n---\n\n${paragraphs(20)}\n`);
    const at = async (y, yaml) => { w.eval(`window.dispatchEvent(new Event('wheel')); window.scrollTo(0, ${y})`); await page(yaml); return w.scrollY; };
    await page('a: 1');
    w.Quikan.setFrontMatterShown(true);
    assert.strictEqual(await at(500, 'a: 1'), 600, 'the text moved when the table came');
    assert.strictEqual(await at(0, 'a: 1\nb: 2'), 0, 'the top is the top');
    assert.strictEqual(await at(50, 'a: 1\nb: 2\nc: 3'), 50, 'the table being read moved');
    assert.strictEqual(await at(700, 'a: 1'), 500, 'the text moved when the table got shorter');
  });

  await test('a place in the front matter is kept by Back, by a reopened file and by a page with diagrams', async () => {
    const { w } = await freshPage({ fakeMermaid: true });
    fakeLayout(w, `return el.tagName === 'TABLE' ? el.rows.length * 100 : 100;`);
    w.Quikan.setFrontMatterShown(true);
    const page = async yaml => { await render(w, `---\n${yaml}\n---\n\n# A\n\n${paragraphs(20)}\n\n# B\n\n${paragraphs(9)}\n\n${fence('graph')}`); await w.Quikan.whenDrawn(); };
    await page('a: 1\nb: 2\nc: 3');
    for (const y of [10, 150, 290]) {
      w.eval(`window.scrollTo(0, ${y})`);
      const place = w.Quikan.leavingPlace();
      w.eval('window.scrollTo(0, 900)');
      // The page is as long as it was only by chance.
      w.document.querySelector('#a > .quikan-fold-button').click();
      w.Quikan.returnToPlace({ trusted: true, ...place });
      assert.strictEqual(Math.round(w.scrollY), y, 'Back');
      w.eval('window.scrollTo(0, 0)');
      assert.strictEqual(w.Quikan.restoreReadingPosition({ trusted: true, ...place }), true);
      assert.strictEqual(Math.round(w.scrollY), y, 'reopened');
    }
    // Of a file that changed since, only the ratio is used.
    w.eval('window.scrollTo(0, 0)');
    w.Quikan.restoreReadingPosition({ trusted: false, anchors: [], ratio: 0.01 });
    assert.ok(w.scrollY > 0 && w.scrollY < 300, 'the table was skipped in a changed file');
    w.eval(`window.dispatchEvent(new Event('wheel')); window.scrollTo(0, 50)`);
    await page('a: 1\nb: 2\nc: 3\nd: 4');
    assert.strictEqual(w.scrollY, 50, 'the table being read moved');
  });

  await test('definition list: term + defs, inline markup, paragraph before stays', async () => {
    const { w } = await freshPage();
    await render(w, '## Def list\n\nIntro paragraph\n\nTerm\n: Definition with **bold**\n: Second\n\nAfter\n');
    assert.strictEqual(w.document.querySelectorAll('dl').length, 1, 'expected one dl');
    const dl = w.document.querySelector('dl');
    assert.strictEqual(dl.querySelector('dt').textContent, 'Term');
    const dds = dl.querySelectorAll('dd');
    assert.strictEqual(dds.length, 2, 'expected two dd');
    assert.ok(dds[0].querySelector('strong'), 'inline markup inside definition not parsed');
    const ps = [...w.document.querySelectorAll('#content > p')];
    assert.ok(ps.some(p => p.textContent === 'Intro paragraph'), 'preceding paragraph was swallowed');
    assert.ok(ps.some(p => p.textContent === 'After'), 'following paragraph was swallowed');
    const map = JSON.parse(await w.eval('JSON.stringify(Quikan.__debugLineMap())'));
    const dlEntry = map.find(e => e.tag === 'DL');
    assert.deepStrictEqual(dlEntry, { start: 4, end: 6, tag: 'DL' }, 'dl line mapping wrong: ' + JSON.stringify(dlEntry));
  });

  await test('definition list: footnotes are numbered, and a blank line of spaces ends it', async () => {
    const { w } = await freshPage();
    await render(w, 'Term[^t]\n: Def[^d]\n: - item[^t]\n\n[^t]: term note\n[^d]: def note\n');
    const refs = [...w.document.querySelectorAll('#content dl a[data-footnote-ref]')];
    assert.deepStrictEqual(refs.map(a => [a.textContent, a.getAttribute('href')]), [['1', '#fn:1'], ['2', '#fn:2'], ['1', '#fn:1']]);
    assert.strictEqual(w.document.querySelectorAll('#content section.footnotes li').length, 2);
    for (const blank of ['  ', '\t', ' \t ']) {
      await render(w, 'Term\n: def\n' + blank + '\nNext paragraph\n');
      assert.strictEqual(w.document.querySelector('#content dd').textContent.trim(), 'def');
      assert.strictEqual(w.document.querySelector('#content > p').textContent, 'Next paragraph');
    }
    await render(w, '  \n: x\n');
    assert.strictEqual(w.document.querySelector('#content dl'), null, 'a blank line became a term');
  });

  await test('definition list: a link in the term can be defined further down', async () => {
    const { w } = await freshPage();
    for (const md of ['Term [docs]\n: def\n\n[docs]: http://example.com\n', '> Term [docs]\n> : def\n\n[docs]: http://example.com\n']) {
      await render(w, md);
      assert.strictEqual(w.document.querySelector('#content dt a')?.getAttribute('href'), 'http://example.com', md);
    }
  });

  await test('definitions work inside quotes, lists and notes without one outside', async () => {
    const { w } = await freshPage();
    const inside = {
      dl: ['> T\n> : d', '> > T\n> > : d', '10. a\n\n    T\n    : d', '- T\n  : d', 'x[^1]\n\n[^1]: n\n\n    T\n    : d'],
      abbr: ['> *[HTML]: Hyper\n>\n> HTML here', '10. a\n\n    *[HTML]: Hyper\n\n    HTML here', '- *[HTML]: Hyper\n\nHTML here'],
    };
    for (const [tag, sources] of Object.entries(inside)) {
      for (const md of sources) {
        await render(w, md + '\n');
        assert.strictEqual(w.document.querySelectorAll('#content ' + tag).length, 1, md);
      }
    }
  });

  await test('definition list: colon-only lines and bare markers stay text', async () => {
    const { w } = await freshPage();
    await render(w, 'A line with : a mid-line colon\n\n## Heading\n\n: not a definition\n');
    const ps = [...w.document.querySelectorAll('#content > p')].map(p => p.textContent);
    assert.ok(ps.includes('A line with : a mid-line colon'), 'mid-line colon was split');
    assert.ok(ps.includes(': not a definition'), 'bare colon line became a definition');
    assert.strictEqual(w.document.querySelectorAll('dl').length, 0, 'dl rendered');
  });

  await test('abbreviations: wrapped in prose, definitions invisible, code untouched', async () => {
    const { w } = await freshPage();
    const md = '## Abbrev\n\nThe HTML spec and the WHATWG spec mention HTML again.\n\n```text\nHTML in code\n```\n\n*[HTML]: HyperText Markup Language\n*[WHATWG]: Web Hypertext Application Technology Working Group\n';
    await render(w, md);
    const abbrs = w.document.querySelectorAll('abbr');
    assert.strictEqual(abbrs.length, 3, 'expected three abbr elements (HTML twice, WHATWG once), got ' + abbrs.length);
    assert.strictEqual(abbrs[1].title, 'Web Hypertext Application Technology Working Group');
    assert.strictEqual(abbrs[0].title, 'HyperText Markup Language');
    assert.strictEqual(abbrs[0].textContent, 'HTML');
    assert.strictEqual(w.document.querySelector('pre').querySelectorAll('abbr').length, 0, 'abbr wrapped inside code');
    assert.ok(!w.document.getElementById('content').textContent.includes('HyperText Markup Language'), 'definition line rendered as text');
  });

  await test('abbreviations: math in the definition shows as written', async () => {
    const { w } = await freshPage();
    await render(w, '*[ENG]: energy $E$ here\n\nThe ENG term\n');
    assert.strictEqual(w.document.querySelector('#content abbr').title, 'energy $E$ here');
  });

  await test('abbreviations: the longest of overlapping ones is wrapped', async () => {
    const { w } = await freshPage();
    for (const [text, labels, expected] of [
      ['In New York and York', ['York', 'New York'], ['New York', 'York']],
      ['W3C HTML', ['HTML', 'W3C HTML'], ['W3C HTML']],
      ['C++ and C', ['C', 'C++'], ['C++', 'C']],
      ['A B C', ['B C', 'A B'], ['A B']],
    ]) {
      for (const order of [labels, [...labels].reverse()]) {
        const md = `${text}\n\n${order.map(l => `*[${l}]: about ${l}`).join('\n')}\n`;
        // Again with the paragraph kept from the render before.
        for (const source of [md, md + '\nmore\n']) {
          await render(w, source);
          const found = [...w.document.querySelectorAll('#content abbr')];
          assert.deepStrictEqual(found.map(a => a.textContent), expected, source);
          assert.deepStrictEqual(found.map(a => a.title), expected.map(l => 'about ' + l), source);
        }
      }
    }
  });

  await test('sup/sub: Pandoc delimiters render, strikethrough and spaces stay', async () => {
    const { w } = await freshPage();
    await render(w, '## H^2^ Heading\n\nx^2^ and H~2~O plus ~~strike~~ and ^ spaced ^ stays literal\n');
    const sup = w.document.querySelectorAll('sup');
    const sub = w.document.querySelectorAll('sub');
    assert.ok(sup.length >= 1 && [...sup].some(s => s.textContent === '2'), 'sup missing');
    assert.ok(sub.length >= 1 && [...sub].some(s => s.textContent === '2'), 'sub missing');
    assert.ok(w.document.querySelector('del') && w.document.querySelector('del').textContent === 'strike', 'strikethrough broken');
    assert.ok(w.document.getElementById('content').textContent.includes('^ spaced ^'), 'spaced sup was converted');
    const h2 = w.document.querySelector('h2');
    assert.strictEqual(h2.textContent, 'H2 Heading', 'heading title should use parsed text');
    assert.strictEqual(h2.id, slugReference('H^2^ Heading'), 'heading anchor should use raw text');
  });

  await test('sup/sub: entities show their character', async () => {
    const { w } = await freshPage();
    await render(w, '10^&minus;3^ and H~&minus;2~ and x^&lt;b&gt;^\n');
    assert.deepStrictEqual([...w.document.querySelectorAll('#content :is(sup, sub)')].map(e => e.textContent), ['−3', '−2', '<b>']);
  });

  await test('image alt text holds no markup', async () => {
    const { w } = await freshPage();
    for (const [source, alt] of [
      ['x^2^', 'x2'], ['H~2~O', 'H2O'], ['a ==**b**== c', 'a b c'], ['[[P|al]] :smile:', 'al 😄'], ['10^&minus;3^', '10−3'], ['x^"onload=1^', 'x"onload=1'],
    ]) {
      for (const [before, after] of [['', ''], ['## ', ''], ['', '\n: d']]) {
        await render(w, `${before}![${source}](https://e.com/a.png) y^2^${after}\n`);
        assert.strictEqual(w.document.querySelector('#content img').alt, alt, source);
        assert.strictEqual(w.document.querySelectorAll('#content sup').length, 1, 'text after the image keeps its markup');
      }
    }
  });

  await test('wikilinks: page, page#heading with alias, and in-document fragment', async () => {
    const { w } = await freshPage();
    await render(w, 'See [[My Note]] and [[My Note#Intro|the intro]] and [[#Details]].\n');
    const links = [...w.document.querySelectorAll('#content a')];
    assert.strictEqual(links.length, 3, 'expected three wikilinks, got ' + links.length);
    assert.strictEqual(links[0].getAttribute('href'), 'My%20Note.md');
    assert.strictEqual(links[0].textContent, 'My Note');
    assert.strictEqual(links[1].getAttribute('href'), 'My%20Note.md#intro');
    assert.strictEqual(links[1].textContent, 'the intro');
    assert.strictEqual(links[2].getAttribute('href'), '#details');
    assert.strictEqual(links[2].textContent, 'Details');
  });

  await test('wikilinks: spaces around the parts belong to none of them', async () => {
    const { w } = await freshPage();
    const link = async source => {
      await render(w, source + '\n');
      const a = w.document.querySelector('#content a');
      return a && [a.getAttribute('href'), a.textContent];
    };
    assert.deepStrictEqual(await link('[[My Note | the note ]]'), ['My%20Note.md', 'the note']);
    assert.deepStrictEqual(await link('[[ My Note ]]'), ['My%20Note.md', 'My Note']);
    assert.deepStrictEqual(await link('[[ My Note # Intro ]]'), ['My%20Note.md#intro', 'My Note']);
    assert.deepStrictEqual(await link('[[ #Details ]]'), ['#details', 'Details']);
    assert.strictEqual(await link('[[ | x ]]'), null);
    // A Markdown extension that is written out is kept.
    assert.deepStrictEqual(await link('[[Note.markdown#A]]'), ['Note.markdown#a', 'Note.markdown']);
    assert.deepStrictEqual(await link('[[Note.v2]]'), ['Note.v2.md', 'Note.v2']);
  });

  await test('wikilinks: a target with math leads to the heading and the file it names', async () => {
    const { w } = await freshPage();
    await render(w, '## Energy $E$\n\n[[#Energy $E$]] [[Note#Energy $E$]] [[Cost $x$|c]]\n');
    const links = [...w.document.querySelectorAll('#content p a')];
    assert.deepStrictEqual(links.map(a => a.getAttribute('href')), ['#energy-e', 'Note.md#energy-e', 'Cost%20%24x%24.md']);
    assert.strictEqual(w.document.querySelector('#content h2').id, 'energy-e');
    assert.ok(links[0].querySelector('.katex'), 'the link text draws the formula');
  });

  await test('emoji, highlights and footnotes work right next to math', async () => {
    const { w } = await freshPage();
    const count = sel => w.document.querySelectorAll('#content ' + sel).length;
    await render(w, 'a $x$:smile: b :smile:$x$ c\n');
    assert.ok(!w.document.getElementById('content').textContent.includes(':smile:'));
    for (const md of ['==foo==$x$', '$x$==foo==', '==重点==$x$', '$x$==foo==$y$']) {
      await render(w, md + '\n');
      assert.strictEqual(count('mark'), 1, md);
    }
    await render(w, 'Text[^$x$]\n\n[^$x$]: note\n');
    assert.strictEqual(count('a[data-footnote-ref]'), 1);
    // Letters still count, also right after a formula's neighbor.
    await render(w, '$x$a==foo== ==foo==b$x$ $x$1:smile:\n');
    assert.strictEqual(count('mark'), 0);
    assert.ok(w.document.getElementById('content').textContent.includes(':smile:'));
  });

  await test('literal placeholder text survives rendering (stash collision)', async () => {
    const { w } = await freshPage();
    const md = 'A MDCODE_0_END and MDESC_3_END and MATHBLOCK_0_END literal.\n\n`code` and $$x+y$$.\n';
    await render(w, md);
    const text = w.document.getElementById('content').textContent;
    assert.ok(text.includes('MDCODE_0_END'), 'MDCODE_0_END literal lost');
    assert.ok(text.includes('MDESC_3_END'), 'MDESC_3_END literal lost');
    assert.ok(text.includes('MATHBLOCK_0_END'), 'MATHBLOCK_0_END literal lost');
    assert.strictEqual(w.__cap.renderFailed.length, 0, 'render failed');
  });

  await test('punctuation-only heading gets a generated anchor', async () => {
    const { w } = await freshPage();
    await render(w, '## !!!\n\nbody\n');
    const h = w.document.querySelector('#content h2');
    assert.ok(h, 'h2 missing');
    assert.strictEqual(h.id, 'heading-1', 'got: ' + h.id);
    const toc = Array.from(w.__cap.headingsExtracted.at(-1));
    assert.strictEqual(toc[0].anchor, 'heading-1');
  });

  await test('control characters inside a scheme do not bypass the URL check', async () => {
    const { w } = await freshPage();
    await render(w, '<a href="java&#9;script:alert(1)">x</a> and [y](java\tscript:alert(1))\n');
    for (const a of w.document.querySelectorAll('#content a')) {
      const href = (a.getAttribute('href') || '').replace(/[\x00-\x1f\x7f]/g, '');
      assert.ok(!/^javascript:/i.test(href), 'javascript: link survived: ' + a.getAttribute('href'));
    }
  });

  await test('srcset keeps a tab or line break as the end of an address', async () => {
    const { w } = await freshPage();
    const srcset = async html => {
      await render(w, html + '\n');
      return w.document.querySelector('#content img').getAttribute('srcset');
    };
    assert.strictEqual(await srcset('<img srcset="a.png\t1x, b.png\n2x">'), 'a.png 1x, b.png 2x');
    assert.strictEqual(await srcset('<img srcset="a.png&#13;&#10;1x,&#12;b&#1;.png 2x">'), 'a.png  1x, b.png 2x');
    assert.strictEqual(await srcset('<img src="a.png" srcset="java&#9;script:alert(1) 1x">'), null);
  });

  await test('local rewrite covers video/audio/source and srcset', async () => {
    const { w } = await freshPage();
    w.eval(`Quikan.setBaseURL('quikan-local://localhost/')`);
    await render(w, '![](pic.png)\n\n<video src="clip.mp4" controls></video>\n\n<audio src="a.mp3"></audio>\n\n<video controls><source src="v2.mp4" type="video/mp4"></video>\n\n<img srcset="s.png 1x, b.png 2x" src="s.png">\n');
    const c = w.document.getElementById('content');
    for (const sel of ['img[src="pic.png"]', 'video[src="clip.mp4"]', 'audio[src="a.mp3"]']) {
      assert.strictEqual(c.querySelector(sel), null, sel + ' not rewritten');
    }
    assert.strictEqual(c.querySelector('img[srcset]').getAttribute('src'), 'quikan-local://localhost/s.png');
    assert.strictEqual(c.querySelector('img[srcset]').getAttribute('srcset'), 'quikan-local://localhost/s.png 1x, quikan-local://localhost/b.png 2x');
    assert.strictEqual(c.querySelector('video').getAttribute('src'), 'quikan-local://localhost/clip.mp4');
    assert.strictEqual(c.querySelector('audio').getAttribute('src'), 'quikan-local://localhost/a.mp3');
    assert.strictEqual(c.querySelector('source').getAttribute('src'), 'quikan-local://localhost/v2.mp4');
    await render(w, '<img srcset="data:image/png;base64,AAAA 2x, c.png 3x">\n');
    assert.strictEqual(c.querySelector('img').getAttribute('srcset'), 'data:image/png;base64,AAAA 2x, quikan-local://localhost/c.png 3x');
  });

  await test('the help pages show the Mac wording where a Windows one is marked', async () => {
    // Windows swaps each "<mac>Mac</mac><!--win:Windows-->" for its second half; here
    // the marks must simply not show, so the Mac page reads as if they were absent. A line
    // may not start with a comment, which Markdown takes for a block of HTML: hence <mac>.
    const fs = require('fs');
    const labels = {
      'help.en.md': ['Keep My Version', 'Discard and Reload', 'Adjust Beside Document', 'Revert Appearance'],
      'help.zh.md': ['保留我的版本', '放弃并重新载入', '在文档旁调整外观', '恢复调整前的外观'],
    };
    for (const [name, localized] of Object.entries(labels)) {
      const marked = fs.readFileSync(path.join(WEB_DIR, 'help', name), 'utf8');
      assert.ok(marked.includes('<mac>'), name + ' has no marked passage');
      const plain = marked.replace(/<\/?mac>|<!--win:[\s\S]*?-->/g, '');
      const page = async (text) => {
        const { w } = await freshPage();
        await render(w, text);
        return w.document.getElementById('content').textContent;
      };
      const shown = await page(marked);
      assert.strictEqual(shown, await page(plain), name);
      assert.ok(!/win:|Ctrl\+/.test(shown), name + ' shows Windows wording');
      for (const text of ['⌘[', '⌘]', '⌘Z', '⌥⇧⌘S', ...localized]) {
        assert.ok(shown.includes(text), name + ' omits ' + text);
      }
      // A passage for Windows may not name a Mac key, or Windows would show it.
      const windows = marked.replace(/<mac>[\s\S]*?<\/mac><!--win:([\s\S]*?)-->/g, '$1');
      assert.deepStrictEqual(windows.match(/[⌘⌥⇧⌃]|<!--|<\/?mac>|\bMac\b/g), null, name);
    }
  });

  await test('the export cleanup takes out what is only for the screen', async () => {
    const { w } = await freshPage();
    const root = w.document.createElement('div');
    root.innerHTML = '<script>bad()</script><button class="code-copy-button">c</button><button class="quikan-fold-button">f</button>'
      + '<div class="quikan-footnote-popover">p</div><div class="quikan-lightbox">l</div>'
      + '<p class="quikan-folded">a <mark class="quikan-search-hit"><b>hit</b></mark></p>'
      + '<p class="note quikan-folded"><mark>kept</mark></p>';
    w.Quikan.cleanExport(root);
    assert.strictEqual(root.innerHTML, '<p>a <b>hit</b></p><p class="note"><mark>kept</mark></p>');

  await test('scroll sync: a jump to a heading brings the editor along', async () => {
    const { w } = await freshPage();
    await render(w, '# One\n\ntext\n\n## Two\n\ntext\n');
    fakeLayout(w);
    w.eval('window.__cap.scrollSync = []; Quikan.scrollToAnchor("two", true);');
    assert.strictEqual(w.__cap.scrollSync.length, 0, 'no editor is open');
    w.eval('Quikan.setScrollSyncEnabled(true); Quikan.scrollToAnchor("two");');
    assert.strictEqual(w.__cap.scrollSync.length, 0, 'nobody asked for that jump');
    w.eval('Quikan.scrollToAnchor("two", true);');
    assert.deepStrictEqual(w.eval('JSON.stringify(window.__cap.scrollSync)'), '[{"line":4}]');
  });

  await test('tasks: a checkbox can be clicked while the editor is open, and says which line it is', async () => {
    const { w } = await freshPage();
    const source = '# T\n\n- [ ] one\n- [x] two\n  1. [ ] three\n\n> - [ ] four\n\n- Press <input type="checkbox"> now\n';
    await render(w, source);
    const boxes = () => [...w.document.querySelectorAll('#content input[type="checkbox"]')];
    const enabled = () => boxes().map((box) => !box.disabled);
    assert.deepStrictEqual(enabled(), [false, false, false, false, true]);
    w.Quikan.setScrollSyncEnabled(true);
    assert.deepStrictEqual(enabled(), [true, true, true, true, true]);
    boxes().forEach((box) => box.click());
    assert.deepStrictEqual(JSON.parse(w.eval('JSON.stringify(window.__cap.taskToggled)')), [
      { line: 2, text: '- [ ] one', checked: true },
      { line: 3, text: '- [x] two', checked: false },
      { line: 4, text: '  1. [ ] three', checked: true },
      { line: 6, text: '> - [ ] four', checked: true },
    ]);
    // The page shows the source, so the box waits for the new text.
    assert.deepStrictEqual(boxes().slice(0, 4).map((box) => box.checked), [false, true, false, false]);
    // A redraw that moves the list and reuses its blocks still knows the lines.
    await render(w, source.replace('# T', '# T\n\nmore'));
    w.eval('window.__cap.taskToggled = [];');
    boxes()[3].click();
    assert.strictEqual(w.__cap.taskToggled[0].line, 8);
    // The export has no editor.
    const copy = w.document.getElementById('content').cloneNode(true);
    w.Quikan.cleanExport(copy);
    assert.deepStrictEqual([...copy.querySelectorAll('input')].map((box) => box.disabled), [true, true, true, true, false]);
    w.Quikan.setScrollSyncEnabled(false);
    assert.deepStrictEqual(enabled(), [false, false, false, false, true]);
  });

  await test('tasks stay editable with scroll sync off, until the editor closes', async () => {
    const { w } = await freshPage();
    await render(w, '- [ ] one\n\n' + paragraphs(20));
    fakeLayout(w);
    w.Quikan.setScrollSyncEnabled(false, false, true);
    w.Quikan.syncFromEditor(16, 0);
    assert.strictEqual(w.scrollY, 0);
    const box = w.document.querySelector('input');
    box.click();
    assert.strictEqual(w.__cap.taskToggled[0].checked, true);
    w.Quikan.setScrollSyncEnabled(false);
    assert.ok(box.disabled);
  });

  await test('tasks: unfinished markers and links leave neighboring tasks clickable', async () => {
    const { w } = await freshPage();
    w.Quikan.setScrollSyncEnabled(true);
    await render(w, '- [ ]\n- [x](link)\n- [ ] real');
    const boxes = w.document.querySelectorAll('#content input');
    assert.strictEqual(boxes.length, 1);
    boxes[0].click();
    assert.strictEqual(w.__cap.taskToggled[0].line, 2);
  });

  await test('tasks: a formula spanning lines maps to the first source line', async () => {
    const { w } = await freshPage();
    w.Quikan.setScrollSyncEnabled(true);
    await render(w, '- [ ] start $$a\n  b$$');
    w.document.querySelector('#content input').click();
    const [toggle] = w.__cap.taskToggled;
    assert.strictEqual(toggle.line, 0);
    assert.strictEqual(toggle.text, '- [ ] start $$a');
  });

  await test('tasks: a nested quote and a fenced example cannot trade places', async () => {
    const { w } = await freshPage();
    w.Quikan.setScrollSyncEnabled(true);
    const task = '- > - [ ] real\n';
    await render(w, task + '\n  ~~~\n  - [ ] example\n  ~~~');
    const box = () => w.document.querySelector('#content input');
    box().click();
    assert.strictEqual(w.__cap.taskToggled.length, 0);
    await render(w, task);
    box().click();
    assert.strictEqual(w.__cap.taskToggled[0].line, 0);
  });

  await test('tasks: a literal checkbox cannot claim a matching example as its source', async () => {
    const { w } = await freshPage();
    w.Quikan.setScrollSyncEnabled(true);
    await render(w, '- <input type="checkbox" disabled> sample\n\n  ~~~\n  - [ ] sample\n  ~~~\n\n# Next\n\n- [ ] real');
    const [box, real] = w.document.querySelectorAll('#content input');
    box.click();
    assert.ok(box.disabled);
    assert.strictEqual(w.__cap.taskToggled.length, 0);
    real.click();
    assert.strictEqual(w.__cap.taskToggled[0].line, 8);
  });

  await test('tasks: a checkbox whose line is not certain stays off', async () => {
    const { w } = await freshPage();
    w.Quikan.setScrollSyncEnabled(true);
    await render(w, '- [ ] one\n\n  ```\n  - [ ] sample\n  ```\n');
    assert.strictEqual(w.document.querySelector('#content input').disabled, true);
  });
});
};
