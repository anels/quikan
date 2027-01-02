const {
  assert, settle, waitFor, SHIKI_LOAD, quietPeriod, freshPage, render, test, fakeLayout, paragraphs, fence,
} = require('./harness');

const codeBlocks = n => Array.from({ length: n }, (_, i) => `\`\`\`js\nlet v${i} = ${i};\n\`\`\`\n`).join('\n');

module.exports = async function () {
  await test('the same text in another folder shows that folder\'s picture', async () => {
    const { w } = await freshPage();
    for (const folder of ['quikan-local://localhost/1/', 'quikan-local://localhost/2/']) {
      w.Quikan.setBaseURL(folder);
      await render(w, 'Text\n\n![pic](pic.png)\n');
      assert.strictEqual(w.document.querySelector('#content img').getAttribute('src'), folder + 'pic.png');
    }
  });

  await test('a switch to a dark theme redraws the diagrams and keeps the text blocks', async () => {
    const { w } = await freshPage({ fakeMermaid: true });
    w.scrollTo = () => {}; // jsdom has none; the redraw puts the page back in place.
    const md = 'Text\n\n```mermaid\ngraph LR; A-->B\n```\n';
    await render(w, md);
    await w.Quikan.whenDrawn();
    assert.strictEqual(w.mermaid.options.theme, 'default');
    const [text, diagram] = w.document.getElementById('content').children;
    assert.ok(diagram.querySelector('svg'), 'the diagram is drawn');
    w.Quikan.setTheme('github-dark', true);
    await render(w, md);
    await w.Quikan.whenDrawn();
    const now = w.document.getElementById('content').children;
    assert.strictEqual(now[0], text, 'the text block was rebuilt');
    assert.notStrictEqual(now[1], diagram, 'the diagram kept its light colours');
    assert.ok(now[1].querySelector('svg'), 'the diagram is drawn again');
    assert.strictEqual(w.mermaid.options.theme, 'dark');
  });

  await test('code drawn before Shiki was ready is highlighted once it is', async () => {
    const { w } = await freshPage({ shiki: true });
    // The wait for Shiki gives up at once.
    w.eval('{ const wait = window.setTimeout; window.setTimeout = (run, ms) => ms === 8000 ? run() : wait(run, ms); }');
    await render(w, '```js\nlet a = 1;\n```\n');
    assert.strictEqual(w.document.querySelector('pre.shiki'), null, 'Shiki was already in');
    await waitFor(() => w.document.querySelector('#content pre.shiki'), 'the highlighted code', SHIKI_LOAD);
  });

  await test('incremental render reuses unchanged blocks', async () => {
    const { w } = await freshPage();
    const md1 = '# Title\n\nFirst paragraph.\n\n```js\nlet a = 1;\n```\n\nSecond paragraph.\n';
    const md2 = '# Title\n\nFirst paragraph.\n\n```js\nlet a = 1;\n```\n\nSecond paragraph edited.\n';
    await render(w, md1);
    w.eval(`window.__kept = document.querySelectorAll('#content > p')[0]`);
    await render(w, md2);
    assert.ok(w.eval(`document.querySelectorAll('#content > p')[0] === window.__kept`),
      'unchanged prefix block was rebuilt');
    assert.ok(w.document.getElementById('content').textContent.includes('Second paragraph edited.'),
      'tail not updated');
    assert.strictEqual(w.document.querySelectorAll('[data-quikan-b]').length, 0, 'boundary marker leaked');
    assert.ok(w.eval('Quikan.__debugLineMap()').length >= 3, 'line map lost entries');
  });

  await test('text added below a table left open gives the page a fresh render gives', async () => {
    // The parser moves what follows an open <table> in front of it, so a block
    // can render differently while its own source stays the same.
    const edits = [
      ['intro\n\n<table>\n\n', 'intro\n\n<table>\n\n| a |\n|---|\n| 1 |\n'],
      ['<table>\n\ntext\n', '<table>\n\ntext\n\nmore\n'],
      ['<table>\n\n```js\nlet a = 1;\n```\n', '<table>\n\n```js\nlet a = 1;\n```\n\nmore\n'],
      ['text <table>\n\nnext\n', 'text <table>\n\nnext\n\nmore\n'],
    ];
    for (const [before, after] of edits) {
      const edited = await freshPage();
      await render(edited.w, before);
      await render(edited.w, after);
      const fresh = await freshPage();
      await render(fresh.w, after);
      // Each page marks its copy buttons with a token of its own.
      const page = (w) => w.document.getElementById('content').innerHTML.replace(/data-quikan-copy="[^"]*"/g, '');
      assert.strictEqual(page(edited.w), page(fresh.w), JSON.stringify(after));
    }
  });

  await test('a closed HTML table does not stop blocks from being reused', async () => {
    const { w } = await freshPage();
    const table = '<table><tr><td>cell</td></tr></table>\n\n';
    await render(w, table + 'First.\n\nSecond.\n');
    const kept = Array.from(w.document.getElementById('content').children).slice(0, 2);
    await render(w, table + 'First.\n\nSecond edited.\n');
    const now = w.document.getElementById('content').children;
    assert.strictEqual(now[0], kept[0], 'the table was rebuilt');
    assert.strictEqual(now[1], kept[1], 'the paragraph after it was rebuilt');
  });

  await test('math in definitions does not stop blocks from being reused', async () => {
    const { w } = await freshPage();
    const first = () => w.document.querySelector('#content > p');
    for (const definition of ['[l $x$]: http://e.x/', '[^$x$]: note', '*[ENG]: energy $E$']) {
      const md = 'See [l $x$] and a[^$x$] ENG.\n\n' + definition + '\n\nEnd';
      await render(w, md);
      const kept = first();
      await render(w, md + ' more');
      assert.strictEqual(first(), kept, definition);
    }
    await render(w, 'See [l $x$].\n\n[l $x$]: http://e.x/\n');
    assert.ok(first().querySelector('a'));
    await render(w, 'See [l $x$].\n\n[l $y$]: http://e.x/\n');
    assert.strictEqual(first().querySelector('a'), null, 'a changed label rebuilds the block');
  });

  await test('a search leaves no removed text behind after the next edit', async () => {
    const text = w => w.document.getElementById('content').textContent.split(/\s+/).filter(Boolean).join(' ');
    // Loose text after an HTML element is a node of the page itself.
    for (const query of ['alpha', 'alpha tail', 'tail', 'lph', 'a']) {
      for (const cleared of [true, false]) {
        const { w } = await freshPage();
        w.eval('Element.prototype.getClientRects = () => [1]; Element.prototype.scrollIntoView = function () {};');
        await render(w, 'p\n\n<div>raw</div>alpha tail\n');
        const nodes = [...w.document.getElementById('content').childNodes];
        assert.ok(w.eval(`Quikan.search(${JSON.stringify(query)}).total`) > 0);
        if (cleared) {
          w.eval('Quikan.clearSearch()');
          const now = [...w.document.getElementById('content').childNodes];
          assert.ok(now.length === nodes.length && now.every((node, i) => node === nodes[i]), 'the search replaced a node of the page');
        }
        await render(w, 'p\n\nend\n');
        assert.strictEqual(text(w), 'p end', `${query}, ${cleared ? 'cleared' : 'still searching'}`);
      }
    }
  });

  await test('moving a footnote definition into a code block removes its old link', async () => {
    const { w } = await freshPage();
    await render(w, 'Text[^note].\n\n[^note]: definition');
    assert.strictEqual(w.document.querySelectorAll('#content [data-footnote-ref]').length, 1);
    const changed = 'Text[^note].\n\n```\n[^note]: definition\n```';
    await render(w, changed);
    assert.strictEqual(w.document.querySelectorAll('#content [data-footnote-ref]').length, 0);
    const { w: fresh } = await freshPage();
    await render(fresh, changed);
    assert.strictEqual(w.document.querySelector('#content').textContent, fresh.document.querySelector('#content').textContent);
  });

  await test('incremental render renumbers footnotes when an earlier reference appears', async () => {
    const { w } = await freshPage();
    await render(w, '# T\n\nAlpha[^1]\n\nBeta\n\n[^1]: one\n');
    assert.strictEqual(w.document.querySelector('.footnote-ref a').textContent, '1');
    await render(w, '# T\n\nAlpha[^1] and [^2]\n\nBeta\n\n[^1]: one\n\n[^2]: two\n');
    const refs = [...w.document.querySelectorAll('.footnote-ref a')].map(a => a.textContent);
    assert.deepStrictEqual(refs, ['1', '2'], 'refs: ' + refs.join(','));
    assert.strictEqual(w.document.querySelectorAll('section.footnotes li').length, 2, 'footnote list');
    assert.strictEqual(w.document.querySelectorAll('[data-quikan-b]').length, 0, 'boundary marker leaked');
  });

  await test('abbreviation definition change rebuilds earlier blocks', async () => {
    const { w } = await freshPage();
    await render(w, 'The HTML spec.\n\n*[HTML]: HyperText Markup Language\n');
    assert.strictEqual(w.document.querySelector('abbr').getAttribute('title'), 'HyperText Markup Language');
    await render(w, 'The HTML spec.\n\n*[HTML]: HyperText\n');
    assert.strictEqual(w.document.querySelector('abbr').getAttribute('title'), 'HyperText');
  });

  await test('small documents highlight every code block synchronously', async () => {
    const { w } = await freshPage();
    await render(w, '# T\n\n' + codeBlocks(3));
    assert.strictEqual(w.document.querySelectorAll('.code-block-wrapper[data-quikan-lazy]').length, 0,
      'small doc should not queue blocks');
  });

  await test('lazy highlighting queues past the sync limit and flushes on beforeprint', async () => {
    const { w } = await freshPage({ shiki: true });
    await render(w, '# Big\n\n' + codeBlocks(20));
    assert.strictEqual(w.document.querySelectorAll('.code-block-wrapper[data-quikan-lazy]').length, 12,
      'expected 12 queued blocks');
    assert.strictEqual(w.document.querySelectorAll('.code-block-wrapper pre.shiki').length, 8,
      'expected the first 8 highlighted synchronously');
    w.dispatchEvent(new w.Event('beforeprint'));
    assert.strictEqual(w.document.querySelectorAll('.code-block-wrapper[data-quikan-lazy]').length, 0,
      'beforeprint did not flush the queue');
    assert.strictEqual(w.document.querySelectorAll('.code-block-wrapper pre.shiki').length, 20,
      'not every block highlighted after the flush');
    assert.ok(w.document.getElementById('content').textContent.includes('let v19 = 19;'),
      'code text lost while highlighting');
  });

  await test('an export right after a render has every code block coloured', async () => {
    const blocks = codeBlocks(20);
    const { w } = await freshPage({ shiki: true });
    for (const md of [blocks, blocks + '\n```js\nlet last;\n```\n']) {
      w.eval(`Quikan.setContent(${JSON.stringify(md)})`);
      await w.eval('Quikan.whenDrawn()');
      assert.strictEqual(w.document.querySelectorAll('[data-quikan-lazy]').length, 0, 'plain code left');
      assert.strictEqual(w.document.querySelectorAll('pre.shiki').length, md.split('```js').length - 1);
    }
  });

  await test('an export does not wait for colours that never come', async () => {
    const { w } = await freshPage();
    await render(w, '```js\nlet a;\n```\n\n'.repeat(20));
    const ended = await Promise.race([w.eval('Quikan.whenDrawn()').then(() => true), settle(2000).then(() => false)]);
    assert.ok(ended, 'whenDrawn never resolved');
    assert.strictEqual(w.document.querySelectorAll('#content pre code').length, 20);
  });

  await test('lazily highlighted code passes through the sanitizer', async () => {
    const { w } = await freshPage({ shiki: true });
    await render(w, '# Big\n\n' + codeBlocks(20));
    assert.strictEqual(w.document.querySelectorAll('.code-block-wrapper[data-quikan-lazy]').length, 12,
      'expected 12 queued blocks');
    // A highlighter that returns markup with handlers stands in for a hostile or buggy one.
    w.QuikanParts.state.shikiHighlighter.codeToHtml = () =>
      '<pre class="shiki stub" style="color:#123456" tabindex="0"><code>' +
      '<span class="line"><span style="color:#ff0000" onclick="window.__pwned = 1">x</span></span>' +
      '<img src="x" onerror="window.__pwned = 1"></code></pre>';
    w.dispatchEvent(new w.Event('beforeprint'));
    await waitFor(() => w.document.querySelectorAll('#content pre.stub').length === 12, 'the stubbed blocks');
    const stubbed = [...w.document.querySelectorAll('#content pre.stub')];
    assert.strictEqual(stubbed.length, 12, 'the stubbed blocks were not inserted');
    assert.strictEqual(w.document.querySelectorAll('#content [onclick], #content [onerror]').length, 0,
      'event handler attributes reached the page');
    assert.strictEqual(stubbed[0].getAttribute('style'), 'color:#123456', 'highlight colours lost');
    assert.strictEqual(stubbed[0].querySelector('span[style]').getAttribute('style'), 'color:#ff0000');
    await quietPeriod(50);
    assert.strictEqual(w.__pwned, undefined, 'a handler ran');
  });

  await test('Shiki loads only for a document with a code block', async () => {
    const { w } = await freshPage({ shiki: true });
    w.scrollTo = () => {}; // jsdom has none; a redraw after diagrams calls it
    await render(w, '# T\n\ntext with `inline` code\n\n```mermaid\ngraph LR; A-->B\n```\n');
    assert.strictEqual(w.__shikiReady, undefined, 'loaded without a code block');
    await render(w, '```js\nlet a;\n```\n');
    assert.ok(w.document.querySelector('pre.shiki'), 'highlighted by the time setContent resolves');
  });

  await test('code nested in a footnote, quote or list is highlighted on first load', async () => {
    for (const md of ['x[^1]\n\n[^1]: note\n\n    ```js\n    let a;\n    ```\n',
      '> ```js\n> let a;\n> ```\n', '- item\n\n  ```js\n  let a;\n  ```\n']) {
      const { w } = await freshPage({ shiki: true });
      await render(w, md);
      assert.ok(w.document.querySelector('pre.shiki'), 'not highlighted: ' + JSON.stringify(md));
    }
  });

  await test('a newer document wins over one still waiting for Shiki', async () => {
    const { w } = await freshPage({ shiki: true });
    await w.eval(`Promise.all([Quikan.setContent(${JSON.stringify('# Old\n\n```js\nlet a;\n```\n')}), Quikan.setContent('# New')])`);
    await quietPeriod(300);
    assert.strictEqual(w.document.querySelector('h1').textContent, 'New');
    assert.strictEqual(w.document.querySelectorAll('pre').length, 0);
  });

  await test('diagram document shows its text before Mermaid has loaded', async () => {
    const { w } = await freshPage({ fakeMermaid: true });
    await render(w, '# T\n\n```mermaid\ngraph LR; A-->B\n```\n');
    assert.ok(w.document.querySelector('h1'), 'text is not there');
    assert.strictEqual(w.mermaid, undefined, 'setContent waited for Mermaid');
    await w.eval('Quikan.whenDrawn()');
    assert.ok(w.document.querySelector('.mermaid svg'), 'whenDrawn resolved before the diagram');
  });

  await test('a heading chosen while diagrams load is scrolled to again once they are drawn', async () => {
    const { w } = await freshPage({ fakeMermaid: true });
    w.__scrolled = [];
    w.eval('Element.prototype.scrollIntoView = function () { window.__scrolled.push(this.id); };');
    await render(w, '```mermaid\ngraph LR; A-->B\n```\n\n## Below\n');
    w.eval(`Quikan.scrollToAnchor('below')`);
    await w.eval('Quikan.whenDrawn()');
    assert.deepStrictEqual([...w.__scrolled], ['below', 'below']);
  });

  await test('a redraw during a diagram draw still waits for the diagram', async () => {
    const md = '```mermaid\ngraph LR; A-->B\n```\n\ntail\n';
    const stages = [
      ['while the library loads', w => w.mermaid === undefined],
      ['while it draws', w => w.document.querySelector('.quikan-measured')],
    ];
    for (const [stage, reached] of stages) {
      const { w } = await freshPage({ fakeMermaid: true });
      w.scrollTo = () => {};
      await render(w, md);
      await waitFor(() => reached(w), stage);
      await render(w, md.replace('tail', 'tail edited'));
      await w.eval('Quikan.whenDrawn()');
      assert.ok(w.document.querySelector('.mermaid svg'), `not drawn yet (second render ${stage})`);
    }
  });

  // Counts the waits of a second, which then take a hundredth.
  const FASTER_SECONDS = `const later = window.setTimeout.bind(window); window.__seconds = 0;
    window.setTimeout = (f, ms) => { if (ms === 1000) { window.__seconds += 1; } return later(f, ms / 100); };`;

  await test('a diagram that never finishes stops no other, on its page or the next', async () => {
    const { w } = await freshPage({ fakeMermaid: true });
    fakeLayout(w);
    w.eval(FASTER_SECONDS);
    const drawn = () => [...w.document.querySelectorAll('.mermaid')].map(el => el.querySelector('svg') !== null);
    const content = w.document.getElementById('content');
    const released = () => content.style.minHeight === '' && content.style.overflowAnchor === '';
    await render(w, '# One\n\n' + fence('HANGS') + '\n' + paragraphs(40) + '\n\n' + fence('A'));
    await waitFor(() => w.__pictureCame, 'the first diagram to wait for its picture');
    await waitFor(() => String(drawn()) === 'false,true' && released(), 'the other diagram of the page');
    // The picture comes after all: only its own diagram is touched.
    const other = w.document.querySelectorAll('.mermaid')[1].firstChild;
    w.__pictureCame();
    await waitFor(() => String(drawn()) === 'true,true', 'the late diagram');
    await quietPeriod(50);
    assert.strictEqual(w.document.querySelectorAll('.mermaid')[1].firstChild, other, 'the other one was drawn again');
    assert.strictEqual(w.document.querySelector('.mermaid-error, .quikan-measured'), null);

    w.__pictureCame = null;
    w.Quikan.newDocument();
    await render(w, fence('HANGS') + '\n' + fence('B') + '\n' + paragraphs(40));
    await waitFor(() => w.__pictureCame, 'the second document to wait');
    const before = w.__pictureCame;
    w.__seconds = 0;
    w.Quikan.newDocument();
    await render(w, 'Three\n\n' + fence('C'));
    await waitFor(() => String(drawn()) === 'true' && released(), 'the diagram of the next document');
    assert.ok(w.__seconds <= 3, 'the next document waited ' + w.__seconds + ' seconds');
    const svg = w.document.querySelector('.mermaid').firstChild;
    before();
    await quietPeriod(50);
    assert.strictEqual(w.document.querySelector('.mermaid').firstChild, svg);
    assert.strictEqual(w.document.querySelector('.mermaid-error'), null);

    // Quickly through a document without diagrams to one that has them.
    w.__pictureCame = null;
    w.Quikan.newDocument();
    await render(w, fence('HANGS'));
    await waitFor(() => w.__pictureCame, 'the fourth document to wait');
    w.Quikan.newDocument();
    await render(w, 'Plain\n');
    w.Quikan.newDocument();
    await render(w, 'Six\n\n' + fence('D'));
    await waitFor(() => String(drawn()) === 'true' && released(), 'the diagram after a plain document');
  });

  await test('several diagrams that never finish do not each take the full wait of an export', async () => {
    const { w } = await freshPage({ fakeMermaid: true });
    w.eval(FASTER_SECONDS);
    await render(w, Array.from({ length: 14 }, (_, n) => n).map(n => fence('HANGS ' + n)).join('\n'));
    await w.eval('Quikan.whenDrawn()');
    // The Windows export gives up after 30.
    assert.ok(w.__seconds < 25, w.__seconds + ' seconds');
  });

  await test('slow diagrams that go on being drawn are not given up', async () => {
    const { w } = await freshPage({ fakeMermaid: true });
    // Only the seconds are faster: each diagram takes about five of them.
    w.eval(FASTER_SECONDS.replace('ms / 100', 'ms === 1000 ? 10 : ms'));
    await render(w, Array.from({ length: 6 }, (_, n) => fence('S' + n)).join('\n'));
    const library = await waitFor(() => w.mermaid, 'the library');
    await w.eval('Quikan.whenDrawn()');
    assert.strictEqual(w.document.querySelectorAll('.mermaid svg').length, 6);
    assert.strictEqual(w.mermaid, library, 'the library was loaded again');
  });

  await test('another document that draws nothing does not leave the previous one on screen', async () => {
    const { w } = await freshPage();
    await render(w, '# Secret of A\n');
    await render(w, '<!-- A mid-write -->');
    assert.ok(w.document.querySelector('h1'), 'the same document keeps its render');
    w.eval('Quikan.newDocument()');
    await render(w, '<!-- B draws nothing -->');
    assert.strictEqual(w.document.querySelector('h1'), null);
    await render(w, '# B\n');
    await render(w, '<!-- B mid-write -->');
    assert.ok(w.document.querySelector('h1'), 'the next document keeps its render too');
  });

  await test('a render that draws nothing does not discard the one still loading', async () => {
    const { w } = await freshPage({ shiki: true });
    await render(w, '# Old\n');
    await w.eval(`Promise.all([Quikan.setContent(${JSON.stringify('# Next\n\n```js\nlet a;\n```\n')}, undefined, 'next'), Quikan.setContent('<!-- nothing -->', undefined, 'comment')])`);
    await quietPeriod(300);
    assert.strictEqual(w.document.querySelector('h1').textContent, 'Next');
    assert.strictEqual(w.__cap.renderComplete.at(-1).revision, 'next');
  });

  await test('an export waits for the diagrams of a document that came while it waited', async () => {
    const { w } = await freshPage({ fakeMermaid: true });
    w.scrollTo = () => {};
    const diagrams = (...names) => names.map(name => '```mermaid\n' + name + '\n```\n\n').join('');
    await render(w, diagrams('A'));
    await render(w, diagrams('A', 'B'));
    const drawn = w.eval('Quikan.whenDrawn()');
    await settle(10);
    w.eval(`Quikan.setContent(${JSON.stringify(diagrams('A', 'B', 'C'))})`);
    await drawn;
    assert.strictEqual(w.document.querySelectorAll('.mermaid').length, 3);
    assert.strictEqual(w.document.querySelectorAll('.mermaid svg').length, 3, 'a diagram left as source');
  });

  await test('an edit elsewhere adds no abbreviations to a block that stays', async () => {
    const { w } = await freshPage();
    fakeLayout(w);
    const count = () => w.document.querySelectorAll('#content abbr').length;
    const source = '*[ASP]: Active Server Pages\n*[.NET]: a platform\n*[HTML]: HyperText\n\nASP.NET and XHTML\n\nHTML.\n\nLast';
    await render(w, source);
    assert.strictEqual(count(), 2, 'ASP and HTML');
    await render(w, source + ' one');
    assert.strictEqual(count(), 2, 'after an edit');
    w.eval(`Quikan.search('X', false)`);
    assert.ok(w.document.querySelector('#content p mark'), 'the search marks nothing');
    await render(w, source + ' two');
    assert.strictEqual(count(), 2, 'after an edit during a search');
  });
};
