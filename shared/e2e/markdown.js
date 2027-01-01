const {
  path, WEB_DIR, assert, waitFor, SHIKI_LOAD, quietPeriod, settlesAt, failureOf, freshPage, render, slugReference, test,
} = require('./harness');

module.exports = async function () {
  await test('a page error fails its test, even one that mentions mermaid', async () => {
    const failure = await failureOf(async () => {
      const { w } = await freshPage();
      w.eval("setTimeout(() => { throw new Error('mermaid exploded'); })");
    });
    assert.match(String(failure), /unexpected page errors: .*mermaid exploded/);
  });

  await test('a failed assertion fails its test', async () => {
    assert.match(String(await failureOf(() => assert.fail('wrong'))), /wrong/);
    assert.match(String(await failureOf(() => Promise.reject())), /threw undefined/);
  });

  await test('a test that never finishes fails', async () => {
    assert.match(String(await failureOf(() => new Promise(() => {}), 10)), /still running after 10 ms/);
  });

  await test('the shared preview identifies itself as quikan', async () => {
    const { w } = await freshPage();
    assert.equal(w.document.title, 'quikan');
  });

  await test('current heading follows the viewport, exact jumps and a heading-free replacement', async () => {
    const { w } = await freshPage();
    await render(w, '# First\n\n## Next\n\n## End\n');
    const headings = w.document.querySelectorAll('#content :is(h1,h2)');
    let offset = 0;
    headings.forEach((h, i) => {
      h.getBoundingClientRect = () => ({ top: i * 300 - offset });
      h.scrollIntoView = () => {};
    });
    const changes = w.__cap.currentHeadingChanged;
    const scroll = async y => {
      offset = y;
      w.dispatchEvent(new w.Event('scroll'));
      await new Promise(resolve => w.requestAnimationFrame(resolve));
    };
    await scroll(0);
    assert.equal(changes.at(-1), 'first');
    await scroll(310);
    assert.equal(changes.at(-1), 'next');
    const count = changes.length;
    await scroll(320);
    assert.equal(changes.length, count);
    offset = 200;
    Object.defineProperty(w, 'scrollY', { configurable: true, get: () => offset });
    w.Quikan.scrollToAnchor('next');
    const beforeRedraw = changes.length;
    await render(w, '# First\n\n## Next\n\n## End\n\nNew text');
    // The marker for the rebuilt outline is reported on the next frame.
    await waitFor(() => changes.length > beforeRedraw, 'the rebuilt outline to report a fresh marker');
    // A later report must not replace it.
    await quietPeriod(150);
    assert.equal(changes.at(-1), 'next', 'a redraw at the scroll limit lost the requested heading');
    w.dispatchEvent(new w.Event('wheel'));
    await scroll(205);
    assert.equal(changes.at(-1), 'end');
    await render(w, 'plain text');
    await settlesAt(() => changes.at(-1), '', 'a heading-free page to report no heading', 150);
  });

  await test('fragment clicks select a heading without a scroll, editor sync supersedes the click', async () => {
    const { w } = await freshPage();
    await render(w, '# A\n\n[Jump](#b)\n\n## B\n\n## C');
    const changes = w.__cap.currentHeadingChanged;
    w.document.querySelector('a[href="#b"]').click();
    assert.equal(changes.at(-1), 'b');
    Object.defineProperty(w, 'scrollY', { configurable: true, value: 100 });
    w.scrollTo = () => {}; // Already at the scroll limit, so the browser emits no event.
    w.Quikan.setScrollSyncEnabled(true);
    w.Quikan.syncFromEditor(99, 0);
    await new Promise(resolve => w.requestAnimationFrame(resolve));
    assert.equal(changes.at(-1), 'c');
  });

  await test('another document forgets the heading the reader jumped to', async () => {
    const { w } = await freshPage();
    await render(w, '# A\n\n[Jump](#b)\n\n## B\n\n## C');
    const changes = w.__cap.currentHeadingChanged;
    Object.defineProperty(w, 'scrollY', { configurable: true, value: 100 });
    w.scrollTo = () => {}; // At the scroll limit: only the jump tells B from C.
    w.document.querySelector('a[href="#b"]').click();
    assert.equal(changes.at(-1), 'b');
    w.Quikan.newDocument();
    await new Promise(resolve => w.requestAnimationFrame(resolve));
    assert.equal(changes.at(-1), 'c');
  });

  await test('closed details never supply the current heading at the end of the page', async () => {
    const { w } = await freshPage();
    await render(w, '# Visible\n\n<details>\n<summary>More</summary>\n\n## Hidden\n\n</details>');
    const changes = w.__cap.currentHeadingChanged;
    Object.defineProperty(w, 'scrollY', { configurable: true, value: 100 });
    const details = w.document.querySelector('details');
    for (const open of [false, true, false]) {
      details.open = open;
      details.dispatchEvent(new w.Event('toggle'));
      await new Promise(resolve => w.requestAnimationFrame(resolve));
      assert.equal(changes.at(-1), open ? 'hidden' : 'visible');
    }
  });

  await test('indented code does not become a definition-list term', async () => {
    const { w } = await freshPage();
    await render(w, '    example\n: definition\n\nTerm\n: another definition');
    assert.strictEqual(w.document.querySelector('#content pre')?.textContent.trim(), 'example');
    assert.deepStrictEqual([...w.document.querySelectorAll('#content dt')].map(term => term.textContent), ['Term']);
  });

  await test('wikilinks go to the first matching symbol-only or emoji heading', async () => {
    const { w } = await freshPage();
    const markdown = 'Intro\n\n# !!!\n\n[[#!!!]]\n\n# 😀\n\n[[#😀]]\n\n# !!!';
    await render(w, markdown);
    const hrefs = () => [...w.document.querySelectorAll('#content a')].map(link => link.getAttribute('href'));
    assert.deepStrictEqual(hrefs(), ['#heading-1', '#heading-2']);
    await render(w, 'Intro\n\n# Prefix\n\n' + markdown);
    assert.deepStrictEqual(hrefs(), ['#heading-2', '#heading-3']);
  });

  await test('footnote heading anchor (Results[^1] -> results1)', async () => {
    const { w } = await freshPage();
    await render(w, '## Results[^1]\n\nBody[^1]\n\n[^1]: note\n');
    assert.ok(w.document.querySelector('h2#results1'), 'h2#results1 missing');
    assert.ok(w.document.getElementById('fnref:1:2'), 'fnref:1:2 missing');
    assert.strictEqual(w.document.querySelectorAll('[id="fnref:1:3"]').length, 0, 'fnref:1:3 must not exist');
    const h = w.__cap.headingsExtracted.at(-1);
    assert.strictEqual(h[0].title, 'Results');
    assert.strictEqual(h[0].anchor, 'results1');
  });

  // Each vector pins one anchor rule of the renderer, so a rule change fails
  // here until the fixture is updated.
  const anchorVectors = JSON.parse(require('fs').readFileSync(
    path.join(__dirname, '..', '..', 'macos', 'quikanTests', 'Fixtures', 'heading-anchors.json'), 'utf8')).cases;
  assert.ok(anchorVectors.length, 'no anchor cases');
  for (const vector of anchorVectors) {
    await test(`heading anchors: ${vector.name}`, async () => {
      const { w } = await freshPage();
      await render(w, vector.markdown);
      // Copied into an array of this realm: deepStrictEqual compares prototypes.
      const anchors = Array.from(w.__cap.headingsExtracted.at(-1), h => h.anchor);
      assert.deepStrictEqual(anchors, vector.anchors);
    });
  }

  // The Mac editor's search (EditorSearchControllerTests) runs the shared cases of
  // the same file, so the preview and the editor count the same matches.
  const searchVectors = JSON.parse(require('fs').readFileSync(
    path.join(__dirname, '..', 'fixtures', 'search-matches.json'), 'utf8'));
  await test('search matching agrees with the shared cases', async () => {
    const { w } = await freshPage();
    assert.ok(searchVectors.shared.length && searchVectors.jsOnly.length, 'no search cases');
    for (const vector of [...searchVectors.shared, ...searchVectors.jsOnly]) {
      const ranges = Array.from(w.QuikanParts.findMatches(vector.text, vector.query), m => [m.start, m.end]);
      assert.deepStrictEqual(ranges, vector.ranges, vector.name);
    }
  });

  await test('==highlight== marks text, not comparisons or code', async () => {
    const { w } = await freshPage();
    await render(w, '## A ==key== point\n\n这是==重点 **bold**==内容\n\nx==y || z==w and a == b == c\n\n`==code==`\n');
    const marks = [...w.document.querySelectorAll('mark')].map(e => e.textContent);
    assert.deepStrictEqual(marks, ['key', '重点 bold']);
    assert.ok(w.document.querySelector('mark strong'), 'inline formatting inside a mark');
    assert.ok(w.document.body.textContent.includes('x==y || z==w and a == b == c'));
    const h = w.__cap.headingsExtracted.at(-1);
    assert.strictEqual(h[0].title, 'A key point');
    assert.strictEqual(h[0].anchor, slugReference('A ==key== point'));
  });

  await test('==highlight== in headings and around comparisons', async () => {
    const { w } = await freshPage();
    await render(w, '## ==**Key**==\n\n## ==R&D==\n\n## R&D\n\nf(x)==1 and g(y)==2\n');
    const h = w.__cap.headingsExtracted.at(-1);
    assert.deepStrictEqual([h[0].title, h[0].anchor], ['Key', 'key']);
    assert.strictEqual(h[1].title, h[2].title, 'a highlighted heading reads like a plain one');
    assert.strictEqual(w.document.querySelectorAll('p mark').length, 0);
    assert.ok(w.document.querySelector('h2 mark strong'));
    await render(w, '==a `b==c` d==\n');
    assert.strictEqual(w.document.querySelector('mark code').textContent, 'b==c', 'a code span is not split');
  });

  await test('==highlight== can end with code', async () => {
    const { w } = await freshPage();
    for (const [md, text] of [['==use `foo`==', 'use foo'], ['==`foo`==', 'foo'], ['==`a==b`==', 'a==b'], ['==use `foo` now==', 'use foo now']]) {
      await render(w, md + '\n');
      assert.strictEqual(w.document.querySelector('#content mark')?.textContent, text, md);
      assert.strictEqual(w.document.querySelectorAll('#content mark code').length, 1, md);
    }
  });

  await test('footnote popover survives focus scrolling and nested references', async () => {
    const { w } = await freshPage();
    await render(w, 'Body[^a]\n\n[^a]: <span id="inner">note</span>[^b]\n\n[^b]: deeper\n');
    const ref = w.document.querySelector('a[data-footnote-ref]');
    ref.focus();
    w.dispatchEvent(new w.Event('scroll'));
    const pop = w.document.querySelector('.quikan-footnote-popover');
    assert.ok(pop, 'the focused reference keeps its popover when the page scrolls to it');
    assert.strictEqual(pop.querySelectorAll('[id]').length, 0, 'ids are not duplicated');
    pop.querySelector('a[data-footnote-ref]').dispatchEvent(new w.MouseEvent('mouseover', { bubbles: true }));
    assert.strictEqual(w.document.querySelector('.quikan-footnote-popover'), pop, 'a reference inside keeps it open');
    ref.blur();
    w.dispatchEvent(new w.Event('scroll'));
    assert.ok(!w.document.querySelector('.quikan-footnote-popover'), 'scrolling closes a hover popover');
  });

  await test('every back link of a note leads to a reference on the page', async () => {
    const { w } = await freshPage();
    for (const [body, count] of [['> [!NOTE] Title[^1]\n> b', 1], ['> [!NOTE] Title[^1]\n> b[^1]', 2], ['a[^1] ![pic[^1]](a.png)', 1], ['![pic[^1]](a.png)', 0]]) {
      await render(w, body + '\n\n[^1]: n\n');
      const back = [...w.document.querySelectorAll('#content a[data-footnote-backref]')];
      assert.strictEqual(back.length, count, body);
      for (const a of back) assert.ok(w.document.getElementById(a.getAttribute('href').slice(1)), body);
    }
  });

  await test('footnote popover shows the note without backrefs or ids', async () => {
    const { w } = await freshPage();
    await render(w, 'Body[^a]\n\n[^a]: the **note** text\n');
    const ref = w.document.querySelector('a[data-footnote-ref]');
    ref.dispatchEvent(new w.MouseEvent('mouseover', { bubbles: true }));
    const pop = w.document.querySelector('.quikan-footnote-popover');
    assert.ok(pop, 'popover missing');
    assert.strictEqual(pop.textContent.trim(), 'the note text');
    assert.strictEqual(pop.querySelectorAll('[id], [data-footnote-backref]').length, 0);
    assert.ok(!w.document.getElementById('content').contains(pop), 'popover must sit outside #content');
    w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape' }));
    assert.ok(!w.document.querySelector('.quikan-footnote-popover'), 'Escape closes it');
  });

  await test('line numbers apply only to multi-line highlighted blocks', async () => {
    const { w } = await freshPage({ shiki: true });
    await render(w, '```js\nlet a = 1;\nlet b = 2;\n```\n\n```js\nlet c = 3;\n```\n');
    await waitFor(() => w.document.querySelectorAll('.shiki code').length === 2, 'both blocks to highlight', SHIKI_LOAD);
    const blocks = [...w.document.querySelectorAll('.shiki code')];
    assert.strictEqual(blocks.length, 2);
    assert.deepStrictEqual(blocks.map(c => c.querySelectorAll(':scope > .line ~ .line').length > 0), [true, false]);
    assert.ok(!blocks[0].textContent.startsWith('1'), 'numbers must not be part of the text');
  });

  await test('footnote id does not collide with heading anchor', async () => {
    const { w } = await freshPage();
    await render(w, '# fn 1\n\nText[^1]\n\n[^1]: note\n');
    const ids = [...w.document.querySelectorAll('[id]')].map(e => e.id);
    assert.strictEqual(ids.filter(i => i === 'fn-1').length, 1);
    assert.strictEqual(ids.filter(i => i === 'fn:1').length, 1);
    assert.strictEqual(new Set(ids).size, ids.length, 'duplicate ids');
  });

  await test('emoji heading anchors', async () => {
    const { w } = await freshPage();
    const md = '## :sparkles: Features\n\n### Ship it :rocket: :+1:\n';
    await render(w, md);
    assert.ok(w.document.querySelector('h2#sparkles-features'), 'h2 anchor missing');
    const h3 = w.document.querySelector('h3#ship-it-rocket-1');
    assert.ok(h3, 'h3 anchor missing');
    assert.strictEqual(h3.textContent, 'Ship it 🚀 👍');
    const h = Array.from(w.__cap.headingsExtracted.at(-1));
    assert.deepStrictEqual(h.map(x => String(x.title)), ['✨ Features', 'Ship it 🚀 👍']);
    const jsAnchors = h.map(x => String(x.anchor));
    assert.deepStrictEqual(jsAnchors, ['sparkles-features', 'ship-it-rocket-1']);
    // The same rule applied independently to the raw markdown headings
    const referenceAnchors = [...md.matchAll(/^#{1,6} (.+)$/gm)].map(m => slugReference(m[1]));
    assert.deepStrictEqual(jsAnchors, referenceAnchors, 'anchors vs the independent rule');
  });

  await test('CJK heading keeps a usable id', async () => {
    const { w } = await freshPage();
    await render(w, '## 使用指南\n\n正文\n');
    const h2 = w.document.querySelector('#content h2');
    assert.ok(h2 && h2.id.length > 0 && /[\p{L}]/u.test(h2.id), 'CJK heading id should not be empty, got: ' + (h2 && h2.id));
    assert.strictEqual(h2.id, slugReference('使用指南'));
  });

  await test('links keep the schemes the host opens and lose every other', async () => {
    const { w } = await freshPage();
    const allowed = ['http://a.test/', 'HTTPS://a.test/', 'mailto:a@a.test', 'file:///tmp/a.md',
      'a.md', './a b.md', '../a.md#b', '/a.md', '#head', 'data:image/png;base64,AAAA'];
    const rejected = ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'java&#9;script:alert(1)', 'vbscript:msgbox(1)',
      'data:text/html,<b>x</b>', 'data:image/svg+xml,<svg/>', 'tel:123', 'ftp://a.test/', 'quikan-web:x', 'unknown:x'];
    const all = [...allowed, ...rejected];
    await render(w, all.map((url, i) => `<a id="link${i}" href="${url.replace(/</g, '&lt;')}">x</a>`).join(' ') + '\n');
    const kept = all.filter((url, i) => w.document.getElementById('link' + i).hasAttribute('href'));
    assert.deepStrictEqual(kept, allowed);
  });

  await test('Mermaid draws document diagrams with the strict security level', async () => {
    const { w } = await freshPage({ fakeMermaid: true });
    await render(w, '```mermaid\ngraph LR; A-->B\n```\n');
    await w.Quikan.whenDrawn();
    assert.strictEqual(w.mermaid.options.securityLevel, 'strict');
  });

  await test('XSS: script / onerror / javascript: links are stripped', async () => {
    const { w } = await freshPage();
    await render(w, 'hello <script>window.__xss=1</script>\n\n<img src=x onerror="window.__xss=2">\n\n[click](javascript:alert(1))\n\n<iframe src="https://evil.example"></iframe>\n');
    assert.strictEqual(w.document.querySelectorAll('#content script, #content iframe').length, 0, 'script/iframe survived');
    assert.strictEqual(w.document.querySelectorAll('#content [onerror]').length, 0, 'onerror survived');
    for (const a of w.document.querySelectorAll('#content a')) assert.ok(!/^javascript:/i.test(a.getAttribute('href')), 'javascript: link survived');
    assert.strictEqual(w.window.__xss, undefined, 'inline script executed');
  });

  await test('duplicate headings get deduped ids', async () => {
    const { w } = await freshPage();
    await render(w, '## Same\n\n## Same\n\n## Same\n');
    const ids = [...w.document.querySelectorAll('#content h2')].map(e => e.id);
    assert.deepStrictEqual(ids, ['same', 'same-1', 'same-2']);
  });

  await test('[TOC] line lists the headings, nested, with the same ids', async () => {
    const { w } = await freshPage();
    await render(w, '[TOC]\n\n# One\n\n## Two\n\ntext\n\n# Three\n');
    const nav = w.document.querySelector('#content > nav.quikan-toc');
    assert.ok(nav, 'nav.quikan-toc missing');
    assert.deepStrictEqual(Array.from(nav.querySelectorAll('a'), a => a.getAttribute('href')), ['#one', '#two', '#three']);
    assert.deepStrictEqual(Array.from(nav.querySelectorAll('a'), a => a.textContent), ['One', 'Two', 'Three']);
    const top = nav.firstElementChild;
    assert.strictEqual(top.children.length, 2, 'two top-level entries');
    assert.strictEqual(top.children[0].querySelector('ol').children[0].querySelector('a').textContent, 'Two', 'Two nested under One');
  });

  await test('[TOC] only replaces a paragraph that is exactly [TOC]', async () => {
    const { w } = await freshPage();
    await render(w, '```\n[TOC]\n```\n\nsee [TOC] here\n');
    assert.strictEqual(w.document.querySelectorAll('nav.quikan-toc').length, 0);
  });

  await test('[TOC] is case-insensitive', async () => {
    const { w } = await freshPage();
    await render(w, '[toc]\n\n# Lower\n');
    assert.ok(w.document.querySelector('#content nav.quikan-toc a[href="#lower"]'));
  });

  await test('[TOC] is refilled when its block is reused from the cache', async () => {
    const { w } = await freshPage();
    await render(w, '[TOC]\n\n# Alpha\n\nbody\n');
    const before = w.document.querySelector('#content nav.quikan-toc');
    await render(w, '[TOC]\n\n# Beta\n\nbody\n');
    const navs = w.document.querySelectorAll('#content nav.quikan-toc');
    assert.strictEqual(navs.length, 1, 'exactly one TOC, no stale copy');
    assert.strictEqual(navs[0], before, 'the nav was reused, so the refill path really ran');
    assert.deepStrictEqual(Array.from(navs[0].querySelectorAll('a'), a => a.textContent), ['Beta']);
  });

  await test('[TOC] written as markup stays literal', async () => {
    const { w } = await freshPage();
    await render(w, '`[TOC]`\n\n**[TOC]**\n\n[[TOC]](#h)\n\n# H\n');
    assert.strictEqual(w.document.querySelectorAll('#content nav.quikan-toc').length, 0);
    assert.ok(w.document.querySelector('#content code'), 'the code span is kept');
  });

  await test('a document\'s own nav.quikan-toc is never filled', async () => {
    const { w } = await freshPage();
    await render(w, '<nav class="quikan-toc">keep me</nav>\n\n# H\n');
    const nav = w.document.querySelector('#content nav.quikan-toc');
    assert.strictEqual(nav.textContent, 'keep me');
    assert.strictEqual(nav.querySelectorAll('a').length, 0);
  });

  await test('[TOC] hides with no headings and comes back when a heading appears', async () => {
    const { w } = await freshPage();
    await render(w, '[TOC]\n\nplain text\n');
    const nav = w.document.querySelector('#content nav.quikan-toc');
    assert.strictEqual(nav.hidden, true);
    await render(w, '[TOC]\n\n# Now\n');
    assert.strictEqual(w.document.querySelector('#content nav.quikan-toc'), nav, 'the nav was reused');
    assert.strictEqual(nav.hidden, false);
    assert.strictEqual(nav.querySelector('a').textContent, 'Now');
  });

  await test('every [TOC] placeholder is filled', async () => {
    const { w } = await freshPage();
    await render(w, '[TOC]\n\n# A\n\n[TOC]\n');
    const navs = Array.from(w.document.querySelectorAll('#content nav.quikan-toc'));
    assert.strictEqual(navs.length, 2);
    for (const nav of navs) assert.deepStrictEqual(Array.from(nav.querySelectorAll('a'), a => a.textContent), ['A']);
  });

  await test('a heading title cannot become markup in the TOC', async () => {
    const { w } = await freshPage();
    // As code and as entities the tags are part of the title; as HTML they would be dropped from it.
    await render(w, '## `<img src=x onerror="window.__xss=1">` &lt;b&gt;\n\n[TOC]\n');
    const link = w.document.querySelector('#content nav.quikan-toc a');
    assert.ok(link, 'toc link missing');
    assert.strictEqual(link.textContent, '<img src=x onerror="window.__xss=1"> <b>');
    assert.strictEqual(link.children.length, 0, 'the title became an element');
  });

  await test('mermaid block: lazy container, no eager execution', async () => {
    const { w } = await freshPage();
    await render(w, '```mermaid\ngraph TD; A-->B;\n```\n');
    const div = w.document.querySelector('#content .mermaid');
    assert.ok(div, 'no .mermaid container');
    assert.strictEqual(div.textContent.trim(), 'graph TD; A-->B;', 'diagram source should stay as text until mermaid loads');
    const rc = w.__cap.renderComplete.at(-1);
    assert.ok(rc, 'renderComplete missing');
    assert.strictEqual(rc.hasDiagrams, true, 'hasDiagrams should be true');
  });

  await test('a capitalised Mermaid fence is a diagram, not code', async () => {
    const { w } = await freshPage();
    const langs = ['mermaid', 'Mermaid', 'MERMAID title'];
    await render(w, langs.map(lang => '```' + lang + '\nflowchart LR\n A-->B\n```\n').join('\n'));
    assert.strictEqual(w.document.querySelectorAll('#content .mermaid').length, 3);
    assert.strictEqual(w.document.querySelectorAll('#content pre').length, 0);
    for (const lang of langs) assert.ok(!w.QuikanParts.hasCodeBlock([{ type: 'code', lang }]), 'Shiki is not needed for ' + lang);
  });

  await test('a malformed formula keeps its source text with an accented i', async () => {
    const { w } = await freshPage();
    const formula = 'abîme \\frac';
    await render(w, '$' + formula + '$\n');
    const error = w.document.querySelector('#content .katex-error');
    assert.ok(error, 'the malformed formula should show an error');
    assert.strictEqual(error.textContent, formula);
  });

  await test('a formula cannot add a link that runs a script, or load a picture', async () => {
    const { w } = await freshPage();
    // Formulas go into the page after DOMPurify has run, so KaTeX itself has to refuse these.
    await render(w, '$\\href{javascript:window.__xss=1}{x}$ and $\\includegraphics{https://example.com/a.png}$ and $\\htmlId{evil}{y}$\n');
    const content = w.document.getElementById('content');
    assert.strictEqual(content.querySelectorAll('.katex').length, 3, 'not drawn as formulas');
    assert.strictEqual(content.querySelectorAll('a, img, #evil').length, 0, content.innerHTML);
  });

  await test('without the sanitizer a document is shown as text', async () => {
    const { w } = await freshPage();
    w.eval('window.DOMPurify = undefined;');
    await render(w, 'before <img src=x onerror="window.__xss=1"> after\n');
    const content = w.document.getElementById('content');
    assert.strictEqual(content.querySelector('img'), null, 'unsanitized HTML reached the page');
    assert.ok(content.textContent.includes('<img src=x'), content.textContent);
  });

  await test('mermaid error: the source and the message are text, not markup', async () => {
    const { w } = await freshPage({ fakeMermaid: true });
    await render(w, '```mermaid\nBROKEN <img src=x onerror="window.__xss=1">\n```\n');
    await w.eval('Quikan.whenDrawn()');
    const error = await waitFor(() => w.document.querySelector('#content .mermaid-error'), 'the error');
    for (const part of ['.mermaid-error-source', '.mermaid-error-detail']) {
      const el = error.querySelector(part);
      assert.ok(el.textContent.includes('BROKEN <img src=x'), part + ': ' + el.textContent);
      assert.strictEqual(el.children.length, 0, part + ' holds an element');
    }
  });

  await test('mermaid error: broken diagram shows its error and source, others still draw', async () => {
    const { w } = await freshPage({ fakeMermaid: true });
    await render(w, '```mermaid\ngraph TD; A-->B;\n```\n\n```mermaid\nBROKEN one\n```\n\n```mermaid\nBROKEN two\n```\n');
    await w.eval('Quikan.whenDrawn()');
    await waitFor(() => w.document.querySelectorAll('#content .mermaid-error').length === 2, 'both broken diagrams to show an error');
    const blocks = w.document.querySelectorAll('#content .mermaid');
    assert.strictEqual(blocks.length, 3, 'every diagram block should stay in the page');
    assert.ok(blocks[0].querySelector('svg'), 'the valid diagram should still draw');
    const broken = [...w.document.querySelectorAll('#content .mermaid-error')];
    assert.strictEqual(broken.length, 2, 'both broken diagrams should show an error');
    assert.ok(/BROKEN one/.test(broken[0].textContent), 'the first source missing, got: ' + broken[0].textContent);
    assert.ok(/BROKEN two/.test(broken[1].textContent), 'the second source missing, got: ' + broken[1].textContent);
    for (const el of broken) {
      assert.strictEqual(el.getAttribute('data-processed'), 'true', 'a failed diagram should not be retried');
    }
    assert.strictEqual(w.document.querySelectorAll('#content .mermaid-error-detail').length, 1, 'only the first failure should show a message');
    assert.ok(/Parse error/.test(w.document.querySelector('#content .mermaid-error-detail').textContent), 'error message missing');
    // startHold sets overflow-anchor while diagrams draw; release clears it.
    assert.strictEqual(w.document.getElementById('content').style.overflowAnchor, '', 'the diagram hold should be released');
    // The error text is on screen, so in-page search must find it (jsdom has no
    // layout, so visibility needs the same stub the search tests use).
    w.eval("Element.prototype.getClientRects = () => [1]; window.scrollTo = function () {}; Quikan.search('Parse error', false)");
    await waitFor(() => w.document.querySelector('#content .mermaid-error mark.quikan-search-hit'), 'the error text to be marked');
    assert.ok(w.document.querySelector('#content .mermaid-error mark.quikan-search-hit'), 'the shown error should be searchable');
    await render(w, '```mermaid\ngraph TD; C-->D;\n```\n');
    await w.eval('Quikan.whenDrawn()');
    await waitFor(() => w.document.querySelector('#content .mermaid svg'), 'the later diagram to draw');
    assert.ok(w.document.querySelector('#content .mermaid svg'), 'a later diagram should still draw');
  });

  await test('scrollToLine flashes the block at that source line', async () => {
    const { w } = await freshPage();
    w.eval('Element.prototype.scrollIntoView = function () { window.__scrolledTo = this; };');
    await render(w, 'line one\n\nline three\n\nline five\n');
    w.eval('Quikan.scrollToLine(5)');
    const flashed = w.document.querySelector('#content .quikan-flash');
    assert.ok(flashed, 'no block flashed');
    assert.strictEqual(flashed.textContent.trim(), 'line five');
    assert.strictEqual(w.__scrolledTo, flashed, 'the flashed block should be the scrolled one');
    // Line 1 is the first block, not the second (the 1-based to 0-based step).
    w.eval('Quikan.scrollToLine(1)');
    assert.strictEqual(w.__scrolledTo.textContent.trim(), 'line one');
    assert.ok(w.__scrolledTo.classList.contains('quikan-flash'));
  });

  await test('a second jump to a heading keeps it lit for the full time', async () => {
    const { w } = await freshPage();
    await render(w, '# One\n\n# Two\n');
    w.eval('window.scrollTo = () => {}; Element.prototype.scrollIntoView = () => {}; window.__ends = []; window.setTimeout = (f, ms) => (ms === 2000 ? window.__ends.push(f) : 0); window.clearTimeout = id => { delete window.__ends[id - 1]; };');
    w.Quikan.scrollToAnchor('two');
    w.Quikan.scrollToAnchor('two');
    const ends = w.__ends.filter(Boolean);
    assert.strictEqual(ends.length, 1, 'the first jump would still end the highlight');
    assert.ok(w.document.getElementById('two').classList.contains('quikan-flash'));
    ends[0]();
    assert.ok(!w.document.getElementById('two').classList.contains('quikan-flash'));
  });

  await test('setContent with a line scrolls to it after the render', async () => {
    const { w } = await freshPage();
    w.eval('Element.prototype.scrollIntoView = function () { window.__scrolledTo = this; };');
    await w.eval(`Quikan.setContent('a\\n\\nb\\n\\nc', 5)`);
    await waitFor(() => w.__scrolledTo, 'the scroll to the line');
    assert.strictEqual(w.__scrolledTo.textContent.trim(), 'c');
  });

  await test('scrollToLine: no jump before content, none for a sourceless line', async () => {
    const { w } = await freshPage();
    w.eval('Quikan.scrollToLine(3)'); // empty block map: must not throw
    w.eval('Element.prototype.scrollIntoView = function () { window.__scrolledTo = this; };');
    await render(w, 'para\n\n[^1]: only here\n');
    w.eval('window.__scrolledTo = null; Quikan.scrollToLine(3)');
    assert.ok(w.__scrolledTo, 'the nearest block should still be scrolled to');
    assert.strictEqual(w.document.querySelector('#content .quikan-flash'), null,
      'a line that drew nothing must not flash a block as the hit');
  });

  await test('UI strings: a host map replaces the generated text', async () => {
    const { w } = await freshPage({ fakeMermaid: true });
    const map = {
      mermaidError: 'E1', copy: 'E2', copied: 'E3', copyCode: 'E4', footnotes: 'E5',
      backToReference: 'E6 {0}', close: 'E7', note: 'E8', tip: 'E9', important: 'E10',
      warning: 'E11', caution: 'E12',
    };
    w.eval(`Quikan.setUILanguage(${JSON.stringify(map)})`);
    await render(w, '> [!NOTE]\n> body\n\n> [!WARNING]\n> care\n\ntext [^1]\n\n[^1]: a note\n\n![pic](pic.png)\n\n```js\nlet a = 1;\n```\n\n```mermaid\nBROKEN\n```\n');
    await w.eval('Quikan.whenDrawn()');
    assert.strictEqual(w.document.querySelector('.callout-note .callout-title').textContent.trim(), 'E8');
    assert.strictEqual(w.document.querySelector('.callout-warning .callout-title').textContent.trim(), 'E11');
    assert.strictEqual(w.document.querySelector('.footnotes h2').textContent, 'E5');
    assert.strictEqual(w.document.querySelector('.footnote-backref').getAttribute('aria-label'), 'E6 1');
    assert.strictEqual(w.document.querySelector('.mermaid-error .mermaid-error-title').textContent, 'E1');
    const copy = w.document.querySelector('.code-copy-button');
    assert.ok(copy, 'no copy button');
    assert.strictEqual(copy.getAttribute('aria-label'), 'E4');
    assert.strictEqual(copy.getAttribute('title'), 'E2');
    w.eval('window.scrollTo = function () {};');
    w.document.querySelector('#content img').click();
    assert.strictEqual(w.document.querySelector('.quikan-lightbox-close').getAttribute('aria-label'), 'E7');
    w.eval("Quikan.setUILanguage({ copy: 'only this' })");
    await render(w, '> [!NOTE]\n> body\n');
    assert.strictEqual(w.document.querySelector('.callout-title').textContent.trim(), 'Note');
  });

  await test('UI strings: without a map the English defaults stay', async () => {
    const { w } = await freshPage();
    await render(w, '> [!TIP]\n> body\n');
    assert.strictEqual(w.document.querySelector('.callout-title').textContent.trim(), 'Tip');
  });

  await test('a task shows its checkbox without a bullet', async () => {
    const { w } = await freshPage();
    const style = w.document.createElement('style');
    style.textContent = require('fs').readFileSync(path.join(WEB_DIR, 'quikan-base.css'), 'utf8');
    w.document.head.appendChild(style);
    const markers = async (source) => {
      await render(w, source);
      return [...w.document.querySelectorAll('#content li')].map(li => w.getComputedStyle(li).listStyleType === 'none');
    };
    assert.deepStrictEqual(await markers('- [x] done\n- [ ] open\n- plain\n'), [true, true, false]);
    assert.deepStrictEqual(await markers('- [ ] loose\n\n- [ ] items\n'), [true, true]);
    w.Quikan.setScrollSyncEnabled(true);
    assert.deepStrictEqual(await markers('- [x] done\n- [ ] open\n- plain\n'), [true, true, false], 'clickable');
    assert.deepStrictEqual(await markers('- Press <input type="checkbox"> to agree\n'), [false]);
    // A number says more than a bullet, so it stays.
    assert.deepStrictEqual(await markers('1. [ ] first\n'), [false]);
  });

  await test('a "$" in an HTML comment does not reach past the comment', async () => {
    const { w } = await freshPage();
    const shown = async (source) => {
      await render(w, source);
      return [...w.document.getElementById('content').childNodes].filter(n => n.nodeType !== 8).map(n => n.textContent.trim()).filter(Boolean);
    };
    assert.deepStrictEqual(await shown('intro\n\n<!-- was $5 --> now 6$\n\n## Rest\n\nmore\n'), ['intro', 'now 6$', 'Rest', 'more']);
    assert.deepStrictEqual(await shown('# T\n\n<!-- $$ -->\ncosts $$ here\n\n## Rest\n'), ['T', 'costs $$ here', 'Rest']);
    await render(w, 'www.x.com<!-- c -->$x$\n');
    assert.ok(w.document.querySelector('#content .katex'), 'a comment after an address hides the formula');
    // Without its end it is no comment, and math after it is still drawn.
    await render(w, 'a <!-- b\n\n$x$\n');
    assert.ok(w.document.querySelector('#content .katex'), 'the formula is not drawn');
  });

  await test('math next to what marked reads itself', async () => {
    const { w } = await freshPage();
    const drawn = async (source) => {
      await render(w, source);
      return w.document.querySelectorAll('#content .katex').length;
    };
    await render(w, '$x$:smile:\n');
    assert.ok(!w.document.getElementById('content').textContent.includes(':smile:'), 'an emoji after a formula that starts the text');
    assert.strictEqual(await drawn('**https://a.com/**$x$\n'), 1, 'after an address in bold');
    assert.strictEqual(await drawn('Price: $a=www.x.com$ ok\n'), 1, 'ending in an address');
    assert.strictEqual(await drawn('$https://x.com$\n'), 1, 'only an address');
    assert.strictEqual(await drawn('www.x.com/$a and www.y.com/$b\n'), 0);
    assert.strictEqual(await drawn('Costs $$ a\n# Head\nb $$ c\n'), 0);
    assert.strictEqual(w.document.querySelector('#content h1')?.textContent, 'Head', 'two "$$" took the heading in');
  });

  await test('a stray backtick ends with its block, whatever block that is', async () => {
    const { w } = await freshPage();
    for (const source of [
      '| c | m |\n|---|---|\n| ` | $x$ |\n| ` | $y$ |\n',
      'a ` $x$\n***\nb ` $y$\n',
      'a ` $x$\n===\nb ` $y$\n',
      'a ` $x$\n> b ` $y$\n',
      '> - a ` $x$\n> - b ` $y$\n',
      '> 1. a ` $x$\n> 2. b ` $y$\n',
    ]) {
      await render(w, source);
      assert.strictEqual(w.document.querySelectorAll('#content .katex').length, 2, source);
    }
    for (const source of ['a `b\nc $x$` d\n', '> a `b\n> c $x$` d\n']) {
      await render(w, source);
      assert.strictEqual(w.document.querySelector('#content code')?.textContent, 'b c $x$', source);
    }
  });

  await test('alt text is the same with and without a heading before it', async () => {
    const { w } = await freshPage();
    for (const [source, alt] of [['![`R&D`](a.png)', 'R&D'], ['![a <b>x</b>](a.png)', 'a x']]) {
      for (const before of ['', '# H\n\n']) {
        await render(w, before + source + '\n');
        assert.strictEqual(w.document.querySelector('#content img').alt, alt, JSON.stringify(before + source));
      }
    }
  });

  await test('a wikilink and its heading both omit inline HTML tags from the anchor', async () => {
    const { w } = await freshPage();
    for (const [heading, id] of [['H<em>i</em>', 'hi'], ['**H<em>i</em>**', 'hi'], ['H`<em>`i', 'hemi']]) {
      await render(w, '[[#' + heading + ']]\n\n## ' + heading);
      assert.strictEqual(w.document.querySelector('h2').id, id);
      assert.strictEqual(w.document.querySelector('#content a').getAttribute('href'), '#' + id);
    }
  });

  await test('a wikilink reads entities as the heading it names does', async () => {
    const { w } = await freshPage();
    await render(w, '## C &amp; D\n\n[[#C &amp; D]]\n\n[[a|x &lt;b&gt;]]\n');
    const [first, second] = w.document.querySelectorAll('#content p a');
    assert.strictEqual(first.getAttribute('href'), '#' + w.document.querySelector('#content h2').id);
    assert.strictEqual(first.textContent, 'C & D');
    assert.strictEqual(second.textContent, 'x <b>');
    assert.strictEqual(second.children.length, 0, 'the entity became markup');
  });

  await test('a fenced block that starts on a definition line ends in the definition', async () => {
    const { w } = await freshPage();
    for (const indent of ['  ', '    ']) {
      await render(w, `Term\n: \`\`\`\n${indent}a\n${indent}\`\`\`\n\n**bold**\n`);
      assert.deepStrictEqual([...w.document.querySelectorAll('#content pre code')].map(e => e.textContent.trim()), ['a'], JSON.stringify(indent));
      assert.ok(w.document.querySelector('#content dd pre'), 'the code is not in the definition');
      assert.ok(w.document.querySelector('#content strong'), 'the text after it is code');
    }
  });

  await test('a callout title that runs on or ends in a line break', async () => {
    const { w } = await freshPage();
    await render(w, '> [!NOTE] Use `a\n> b` now\n');
    assert.strictEqual(w.document.querySelector('#content blockquote code')?.textContent, 'a b');
    await render(w, '> [!TIP] Title\\\n> body\n');
    assert.strictEqual(w.document.querySelector('#content .callout-title').textContent.trim(), 'Title');
    assert.ok(w.document.querySelector('#content .callout').textContent.includes('body'));
  });

  await test('an outline entry leads to its own heading, not to one in HTML with the same id', async () => {
    const { w } = await freshPage();
    await render(w, '<h2 id="setup">Raw</h2>\n\n## Setup\n\ntext\n');
    assert.strictEqual(w.QuikanParts.outlineHeading('setup').textContent, 'Setup');
    await render(w, '## Setup\n\n<h2 id="setup">Raw</h2>\n');
    assert.strictEqual(w.QuikanParts.outlineHeading('setup').textContent, 'Setup');
  });

  await test('a tab in fenced code inside a list stays a tab', async () => {
    const { w } = await freshPage();
    const code = '- step\n\n  ```make\n  all:\n  \techo hi\n  ```\n';
    // Each of these adds a block extension of its own.
    for (const more of ['', '\nnote[^1]\n\n[^1]: text\n', '\n*[HTML]: markup\n', '\nTerm\n: meaning\n']) {
      await render(w, code + more);
      assert.strictEqual(w.document.querySelector('#content li pre code').textContent, 'all:\n\techo hi', JSON.stringify(more));
    }
    await render(w, '1. step\n\n   ```go\n   func f() {\n   \treturn\n   }\n   ```\n');
    assert.strictEqual(w.document.querySelector('#content li pre code').textContent, 'func f() {\n\treturn\n}');
  });
};
