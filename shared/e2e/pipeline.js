const {
  path, assert, WEB_DIR, waitFor, SHIKI_LOAD, quietPeriod, settlesAt, freshPage, render, rendersInLinearTime, test, fakeLayout, paragraphs, fence,
} = require('./harness');

module.exports = async function () {
  await test('ampersands in headings are not read as entities', async () => {
    const { w } = await freshPage();
    await render(w, '## R&D\n\n## Q&A\n\n## `a&b`\n\n## C&#35; &amp; &copy; &unknown;\n');
    const h = w.__cap.headingsExtracted.at(-1);
    assert.deepStrictEqual(Array.from(h, x => x.title), ['R&D', 'Q&A', 'a&b', 'C# & © &unknown;']);
    assert.deepStrictEqual(Array.from(h, x => x.anchor).slice(0, 3), ['rd', 'qa', 'ab']);
  });

  await test('two "$$" in prose do not swallow what is between them', async () => {
    const { w } = await freshPage();
    await render(w, 'Tier: $$ (mid)\n\n## Next\n\nMiddle.\n\nTier two: $$ (mid)\n\n$$\nx + y\n$$\n');
    assert.ok(w.document.querySelector('h2#next'), 'heading swallowed');
    assert.ok(w.document.getElementById('content').textContent.includes('Middle.'));
    assert.strictEqual(w.document.querySelectorAll('#content .katex-display').length, 1);
  });

  await test('a leading thematic break is not front matter', async () => {
    const { w } = await freshPage();
    const content = () => w.document.getElementById('content');
    for (const md of ['---\n\nSlide one\n\n---\n\nSlide two\n', '---\nSlide one\n\n---\n\nSlide two\n']) {
      await render(w, md);
      assert.ok(content().textContent.includes('Slide one'), 'content lost: ' + JSON.stringify(md));
    }
    await render(w, '---\n# comment\n标题: 值\nlist:\n  - a\n---\n\nBody\n');
    assert.strictEqual(content().textContent.trim(), 'Body');
  });

  await test('"~" and "^" in prose stay text; sub and superscripts still work', async () => {
    const { w } = await freshPage();
    for (const line of ['周一~周三，周五~周日', '周一~周三和周五~周日', '20~25度，湿度40~60%', '5~10元和20~30元',
      '2^10 is 1024 and 3^5', '2^10,3^5', 'a^2+b^2', 'See [^1] and [^2]', 'See [^1][^2]', 'takes ~5-~10 min']) {
      await render(w, line + '\n');
      const content = w.document.getElementById('content');
      assert.strictEqual(content.querySelectorAll('sub, sup, del').length, 0, 'marked up: ' + line);
      assert.strictEqual(content.textContent.trim(), line);
    }
    await render(w, 'H~2~O, x^2^, C~6~H~12~O~6~, SO~4~^2-^, x^n+1^, 1^st^, v~初~ and ~~gone~~\n');
    const texts = sel => [...w.document.querySelectorAll('#content ' + sel)].map(e => e.textContent);
    assert.deepStrictEqual(texts('sub'), ['2', '6', '12', '6', '4', '初']);
    assert.deepStrictEqual(texts('sup'), ['2', '2-', 'n+1', 'st']);
    assert.deepStrictEqual(texts('del'), ['gone']);
  });

  await test('backticks: GitHub math form, stray ones stay local, long runs are fast', async () => {
    const { w } = await freshPage();
    const content = w.document.getElementById('content');
    await render(w, 'Inline $`x_1 + y`$ math, $a `b` c$ here.\n');
    assert.strictEqual(content.querySelector('annotation').textContent, 'x_1 + y');
    assert.ok(!/MDCODE|MATH/.test(content.textContent.replace('x_1 + y', '')), content.textContent);
    assert.strictEqual(content.querySelector('code').textContent, 'b');
    await render(w, 'Stray ` backtick.\n\n$E=mc^2$\n\nAnother ` here.\n');
    assert.ok(content.querySelector('.katex'), 'math disabled by a stray backtick');
    await render(w, 'escaped \\` then $x$ and \\` again, ``a ` b`` and\n`two\nlines`\n');
    assert.ok(content.querySelector('.katex'), 'escaped backticks open no code span');
    assert.deepStrictEqual([...content.querySelectorAll('code')].map(e => e.textContent), ['a ` b', 'two lines']);
    await rendersInLinearTime(w, n => 'a ' + '`'.repeat(n) + ' b\n', 7500, 'a long run of backticks');
  });

  await test('a stray backtick in a numbered item ends with its item', async () => {
    const { w } = await freshPage();
    const count = sel => w.document.querySelectorAll('#content ' + sel).length;
    for (const md of [
      '1. a ` b $x$\n2. c ` d $y$', '3) a ` b $x$\n4) c ` d $y$', '1. z\n2. a ` b $x$\n3. c ` d $y$',
      '1. z\n\n   a ` b $x$\n2. c ` d $y$', '1. z\n   - a ` b $x$\n2. c ` d $y$', 'text\n\n2. a ` b $x$\n3. c ` d $y$',
    ]) {
      await render(w, md + '\n');
      assert.deepStrictEqual([count('.katex'), count('code')], [2, 0], md);
    }
    // A number that starts no list item leaves the span whole.
    for (const md of ['in `$x$\n2024. $y$` b', '1. z\n\npara `$x$\n2. $y$` b', '1. z\n# h\npara `$x$\n2. $y$` b', '1. a `$x$\n   $y$` b']) {
      await render(w, md + '\n');
      assert.deepStrictEqual([count('.katex'), count('code')], [0, 1], md);
    }
  });

  await test('CRLF documents render and map lines like LF ones', async () => {
    const { w } = await freshPage();
    const lf = '---\ntitle: a\n---\n\n# H\n\n```js\nlet a;\n```\n\n$$\nx\n$$\n\ntext\n';
    await render(w, lf);
    const expected = w.eval('JSON.stringify(Quikan.__debugLineMap())');
    const text = w.document.getElementById('content').textContent;
    await render(w, lf.replace(/\n/g, '\r\n'));
    assert.strictEqual(w.document.querySelectorAll('#content hr, #content h2').length, 0);
    assert.strictEqual(w.eval('JSON.stringify(Quikan.__debugLineMap())'), expected);
    assert.strictEqual(w.document.getElementById('content').textContent, text);
  });

  await test('local image URLs are encoded once, without query or fragment in the name', async () => {
    const { w } = await freshPage();
    const base = 'quikan-local://localhost/1/';
    w.eval(`Quikan.setBaseURL(${JSON.stringify(base)})`);
    const written = ['架构图.png', '<my image.png>', 'a%20b.png', 'img.png?raw=true', 'img.png#gh-dark-mode-only', '50%.png', 'C#.png', '<sub dir/é.png>'];
    await render(w, written.map(n => `![](${n})`).join('\n\n'));
    const imgs = [...w.document.querySelectorAll('#content img')];
    const served = img => decodeURIComponent(img.getAttribute('src').slice(base.length).split(/[?#]/)[0]);
    assert.deepStrictEqual(imgs.map(served), ['架构图.png', 'my image.png', 'a b.png', 'img.png', 'img.png', '50%.png', 'C#.png', 'sub dir/é.png']);
    // A name that really holds "%20", "#" or "?" is asked for when the first reading finds nothing.
    const fail = img => img.dispatchEvent(new w.Event('error'));
    fail(imgs[2]);
    assert.strictEqual(served(imgs[2]), 'a%20b.png');
    fail(imgs[3]);
    assert.strictEqual(served(imgs[3]), 'img.png?raw=true');
    fail(imgs[3]); fail(imgs[3]);
    assert.strictEqual(served(imgs[3]), 'img.png?raw=true', 'no retry loop');
  });

  await test('every message the renderer posts has a handler in the Windows shim', async () => {
    // The Mac app answers any name; the shim only those it lists, so a name
    // missing there is dropped on Windows without an error.
    const fs = require('fs');
    const webDir = path.join(__dirname, '..', 'Web');
    const sources = [path.join(webDir, 'quikan.js'),
      ...fs.readdirSync(path.join(webDir, 'js')).filter(f => f.endsWith('.js')).map(f => path.join(webDir, 'js', f))];
    const posted = new Set();
    for (const file of sources) {
      for (const m of fs.readFileSync(file, 'utf8').matchAll(/\b(?:postToHost|hostHandler)\(\s*'([A-Za-z]+)'/g)) {
        posted.add(m[1]);
      }
    }
    const shim = fs.readFileSync(path.join(__dirname, '..', '..', 'windows', 'src-tauri', 'src', 'host-shim.js'), 'utf8');
    const list = /const names = \[([^\]]*)\]/.exec(shim);
    assert.ok(list, 'host-shim.js no longer declares its handler names as `const names = [...]`');
    const handled = new Set([...list[1].matchAll(/'([A-Za-z]+)'/g)].map(m => m[1]));
    assert.ok(posted.size > 5, `only found ${posted.size} posted names`);
    const missing = [...posted].filter(name => !handled.has(name));
    assert.deepStrictEqual(missing, [], 'add these names to host-shim.js');
  });

  // The names each side declares, read from its source: a name that one side
  // lacks is dropped at run time without an error.
  const names = (file, block, name) => {
    const source = require('fs').readFileSync(path.join(__dirname, '..', '..', file), 'utf8');
    const found = block.exec(source);
    assert.ok(found, `${file} no longer matches ${block}`);
    return new Set([...found[0].matchAll(name)].map(m => m[1]));
  };
  const lacking = (wanted, has) => [...wanted].filter(name => !has.has(name));

  await test('every call an app sends reaches a Quikan function', async () => {
    const { w } = await freshPage();
    const shim = 'windows/src-tauri/src/host-shim.js';
    const allowed = names(shim, /const allowed = \[[^\]]*\]/, /'([A-Za-z]+)'/g);
    const handled = names(shim, /const call = event\.data\.call;[\s\S]*?allowed\.indexOf/, /call === '([A-Za-z]+)'/g);
    const windows = names('windows/src/bridge.ts', /export interface PreviewCalls \{[\s\S]*?\n\}/, /^ {2}(\w+):/gm);
    const mac = names('macos/quikan/ViewModels/RendererBridge.swift', /var scriptCall[\s\S]*/, /\bQuikan\.(\w+)\(/g);
    for (const [side, found] of Object.entries({ allowed, windows, mac })) {
      assert.ok(found.size > 10, `only found ${found.size} names for ${side}`);
    }
    // Made in place, past the lists: by the Mac export and by the shim itself.
    const direct = [...names('macos/quikan/ViewModels/ExportViewModel.swift', /[\s\S]*/, /\bQuikan\.(\w+)\(/g), ...names(shim, /[\s\S]*/, /\bQuikan\??\.(\w+)/g)];
    assert.ok(direct.includes('whenDrawn'), 'the direct calls were not found');
    assert.deepStrictEqual([...allowed, ...direct].filter(name => typeof w.Quikan[name] !== 'function'), [], 'quikan.js lacks these calls');
    assert.deepStrictEqual(lacking(windows, new Set([...allowed, ...handled])), [], 'add these calls to host-shim.js');
    assert.deepStrictEqual(lacking(new Set([...allowed, ...handled]), windows), [], 'add these calls to PreviewCalls in bridge.ts');
    assert.deepStrictEqual(lacking(mac, new Set([...allowed, ...handled])), [], 'the Mac app sends these calls; add them to host-shim.js');
  });

  await test('both apps translate every string the renderer draws', async () => {
    const drawn = names('shared/Web/js/quikan-text.js', /const UI_DEFAULTS = \{[\s\S]*?\n {4}\}/, /^\s*(\w+):/gm);
    const mac = names('macos/quikan/ViewModels/RenderViewModel.swift', /let rendererStrings = \[[\s\S]*?\n {4}\]/, /^\s*"(\w+)":/gm);
    const windows = names('windows/src/appearance.ts', /preview\.call\('setUILanguage', \{[^}]*\}/, /^\s*(\w+):/gm);
    assert.ok(drawn.size > 5, `only found ${drawn.size} strings`);
    assert.deepStrictEqual([...mac].sort(), [...drawn].sort(), 'RenderViewModel.rendererStrings');
    assert.deepStrictEqual([...windows].sort(), [...drawn].sort(), 'applyRendererLanguage in appearance.ts');
  });

  await test('an SVG link is reported once with the Windows shim', async () => {
    const { w } = await freshPage();
    w.eval(require('fs').readFileSync(path.join(__dirname, '..', '..', 'windows', 'src-tauri', 'src', 'host-shim.js'), 'utf8'));
    w.__clicked = [];
    w.addEventListener('message', e => { if (e.data.quikan === 'linkClicked') w.__clicked.push(e.data.body); });
    await render(w, '<svg width="10" height="10"><a href="other.md"><rect width="10" height="10"></rect></a></svg>\n\n[t](third.md)\n');
    for (const sel of ['#content svg rect', '#content > p > a[href="third.md"]']) {
      w.document.querySelector(sel).dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
    }
    await settlesAt(() => w.__clicked.length, 2, 'both clicks', 50);
    assert.deepStrictEqual([...w.__clicked], ['other.md', 'third.md']);
  });

  await test('HTML and math in headings give clean titles and stable anchors', async () => {
    const { w } = await freshPage();
    await render(w, '## <span>Hi</span> there\n\n## <a name="x"></a>Install\n\n## Cost $x$ ok\n');
    const h = w.__cap.headingsExtracted.at(-1);
    assert.deepStrictEqual(Array.from(h, x => x.title), ['Hi there', 'Install', 'Cost $x$ ok']);
    assert.deepStrictEqual(Array.from(h, x => x.anchor), ['hi-there', 'install', 'cost-x-ok']);
    assert.ok(w.document.querySelector('h2#cost-x-ok .katex'), 'math still renders in the heading');
  });

  await test('every theme names all the colours and adds no rules of its own', async () => {
    const { w } = await freshPage();
    const fs = require('fs');
    const folder = path.join(WEB_DIR, 'themes');
    const rulesOf = file => {
      const style = w.document.head.appendChild(w.document.createElement('style'));
      style.textContent = fs.readFileSync(file, 'utf8');
      return [...style.sheet.cssRules];
    };
    const themes = Object.fromEntries(fs.readdirSync(folder).filter(file => file.endsWith('.css')).map(file => {
      const rules = rulesOf(path.join(folder, file));
      assert.ok(rules.flatMap(r => r.media ? [...r.cssRules] : [r]).every(r => r.selectorText === ':root'), `${file} styles more than :root`);
      return [file, rules];
    }));
    const tokensOf = file => [...themes[file][0].style].filter(name => name !== '--shiki-bg').sort();
    const wanted = tokensOf('github-light.css');
    assert.ok(wanted.length > 5, `only found ${wanted.length} colours`);
    for (const file of Object.keys(themes)) assert.deepStrictEqual(tokensOf(file), wanted, file);

    // The rules that put the colours on the page come last, after print's.
    const base = rulesOf(path.join(WEB_DIR, 'quikan-base.css'));
    const last = base.slice(base.findLastIndex(r => r.media) + 1).map(r => [
      r.selectorText, r.style.getPropertyValue('background-color') + r.style.getPropertyPriority('background-color'), r.style.getPropertyValue('color')]);
    assert.deepStrictEqual(last, [
      ['body', 'var(--bg-color)', 'var(--text-color)'],
      ['code:not(pre code)', 'var(--code-inline-bg)', 'var(--text-color)'],
      ['pre', 'var(--code-bg)', ''],
      ['.shiki-themes', 'var(--shiki-bg, var(--code-bg))important', ''],
    ]);
    // Shiki HTML pasted into a document has no dark colours to switch to.
    const recoloured = base.flatMap(r => r.media ? [...r.cssRules] : [r]).filter(r => r.style?.getPropertyValue('color') === 'var(--shiki-dark)');
    assert.deepStrictEqual(recoloured.map(r => r.selectorText), ['body.dark-theme .shiki-themes, body.dark-theme .shiki-themes span']);
    // The GitHub themes keep the background Shiki writes, light when a dark one prints.
    const shiki = rule => rule.style.getPropertyValue('--shiki-bg');
    assert.deepStrictEqual([themes['github-light.css'][0], themes['github-dark.css'][0], themes['github-dark.css'][1].cssRules[0]].map(shiki),
      ['#fff', '#24292e', '#fff']);
  });

  await test('what cannot be selected is left out on the Mac too, whose WebKit wants the prefix', async () => {
    const css = require('fs').readFileSync(path.join(WEB_DIR, 'quikan-base.css'), 'utf8');
    const rules = css.match(/[^{}]+\{[^{}]*(?<!-)user-select: none;[^{}]*\}/g);
    assert.ok(rules.length >= 2, `only found ${rules.length} rules`);
    for (const rule of rules) assert.ok(rule.includes('-webkit-user-select: none;'), rule);
  });

  await test('text gets spacing between Chinese and Latin, and code keeps its columns', async () => {
    const css = require('fs').readFileSync(path.join(WEB_DIR, 'quikan-base.css'), 'utf8');
    const has = (selector, ...declarations) => {
      const bodies = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(r => r[1].replace(/\/\*[^]*?\*\//g, '').trim() === selector).map(r => r[2]).join('');
      for (const wanted of declarations) assert.ok(bodies.includes(wanted), `${selector} lacks ${wanted}`);
    };
    has('body', 'text-autospace: normal;', 'text-spacing-trim: trim-start;');
    has('code, pre', 'text-autospace: no-autospace;', 'text-spacing-trim: space-all;');
    has('p, li', 'text-wrap: pretty;');
  });

  await test('Shiki marks its blocks with the class the stylesheet looks for', async () => {
    const { w } = await freshPage({ shiki: true });
    await render(w, '```js\nlet a;\n```\n');
    await waitFor(() => w.document.querySelector('pre.shiki.shiki-themes'), 'a highlighted block', SHIKI_LOAD);
  });

  await test('printing a dark theme uses light colours', async () => {
    const { w } = await freshPage();
    const style = w.document.createElement('style');
    style.textContent = require('fs').readFileSync(path.join(WEB_DIR, 'quikan-base.css'), 'utf8');
    w.document.head.appendChild(style);
    const rules = [...style.sheet.cssRules];
    const inMedia = medium => rules.filter(r => r.media && r.media.mediaText === medium).flatMap(r => [...r.cssRules]);
    const print = inMedia('print');
    const dark = print.find(r => r.selectorText === 'body.dark-theme');
    assert.ok(dark && dark.style.getPropertyValue('--text-color') && dark.style.getPropertyValue('--code-bg'), 'theme colours are not reset for print');
    assert.ok(print.some(r => r.selectorText === 'body.dark-theme .mermaid svg'), 'dark diagrams are not adjusted for print');
    assert.ok(inMedia('screen').some(r => /dark-theme .shiki/.test(r.selectorText)), 'dark code colours must be screen only');
    assert.ok(!rules.some(r => r.selectorText && /dark-theme .shiki/.test(r.selectorText)));
  });

  await test('a fence opened on a list marker line leaves the math after it working', async () => {
    const { w } = await freshPage();
    const formulas = () => [...w.document.querySelectorAll('#content annotation')].map(a => a.textContent);
    const after = '\n\nMath $x+1$ here\n';
    const items = [
      '1. ```bash\n   cp $a $b\n   ```', '- ```js\n  $a$\n  ```', '- 1. ~~~\n     $a$\n     ~~~', '10. ```\n    $a$\n    ```',
      '1. step\n\n   ```bash\n   $a$\n   ```', '* ```\n  $a$\n  ```\n* ```\n  $b$\n  ```',
    ];
    for (const item of items) {
      await render(w, item + after);
      assert.deepStrictEqual(formulas(), ['x+1'], item);
      assert.ok(w.document.querySelector('#content li pre code'), 'no code block: ' + item);
    }
    // An unclosed one ends with its item.
    for (const open of ['- ```js\n  $a$\n\n  $b$\n\n', '- ```js\n', '- ```js\n- item ', '- a\n  - ```sh\n    $a$\n  - b ', '+ ```\n  $a$\n1) b ']) {
      await render(w, open + 'Math $x+1$ here\n');
      assert.deepStrictEqual(formulas(), ['x+1'], open);
    }
    // Not a fence: a marker needs a space, and code spans stay on their line.
    await render(w, '-```js and $a$\n\n- ```b``` and $c$\n');
    assert.deepStrictEqual(formulas(), ['a', 'c']);
    // A list marker line inside a fence opens nothing.
    await render(w, '```md\n- ```js\n```' + after);
    assert.deepStrictEqual(formulas(), ['x+1']);
  });

  await test('display math in a quote is drawn without the quote markers', async () => {
    const { w } = await freshPage();
    const formulas = () => [...w.document.querySelectorAll('#content annotation')].map(a => a.textContent);
    const check = async (source, expected) => {
      await render(w, source);
      assert.deepStrictEqual(formulas(), [expected], source);
    };
    await check('> $$\n> a = b\n> + c\n> $$\n', 'a = b\n+ c');
    await check('> [!NOTE]\n> $$\n> a = b\n> + c\n> $$\n', 'a = b\n+ c');
    await check('> > $$\n> > a\n> > > b\n> > $$\n', 'a\n> b');
    await check('> - $$\n>   a\n>   b\n>   $$\n', 'a\n  b');
    await check('>$$\n>a\n>b$$\n', 'a\nb');
    await check('- > $$\n  > a\n  > b\n  > $$\n', 'a\nb');
    await check('1. foo\n\n    > $$\n    > a\n    > b\n    > $$\n', 'a\nb');
    // A lazy line has no marker, and outside a quote ">" is a relation.
    await check('> $$a\nb$$\n', 'a\nb');
    await check('$$\na\n> b\n$$\n', 'a\n> b');
    await w.eval('Quikan.setMathOptions({ bracketDelimiters: true })');
    await check('> \\[\n> a = b\n> + c\n> \\]\n', 'a = b\n+ c');
  });

  await test('display math keeps inline math inside \\text', async () => {
    const { w } = await freshPage();
    const formulas = () => [...w.document.querySelectorAll('#content .katex-display > .katex > .katex-mathml annotation')].map(a => a.textContent);
    await render(w, '$$ a \\text{if $x$} $$\n');
    assert.deepStrictEqual(formulas(), ['a \\text{if $x$}']);
    await render(w, '$$\nf = \\begin{cases} 1 & \\text{$x > 0$ and $y$} \\\\ 0 & \\mbox{else} \\end{cases}\n$$\n');
    assert.strictEqual(formulas().length, 1);
    for (const inner of ['\\text{for all $x \\in \\mathbb{R}$}', '\\text{if $x_{i}$ or $y^{2}$}']) {
      await render(w, '$$ x ' + inner + ' $$\n');
      assert.deepStrictEqual(formulas(), ['x ' + inner]);
    }
    // Outside \text a single "$" still ends nothing: these are two inline formulas.
    await render(w, '$$ costs $a$ or $b$ $$\n');
    assert.deepStrictEqual(formulas(), []);
    await rendersInLinearTime(w, n => '$$ ' + '\\text{a{b}} '.repeat(n) + '\\text{'.repeat(n / 6) + '\n', 750, 'an unclosed $$');
    await rendersInLinearTime(w, n => '\\text{$$} '.repeat(n) + '\n', 750, 'many $$ in \\text');
  });

  await test('a fence between two $$ is code, not math', async () => {
    const { w } = await freshPage();
    for (const fence of ['```md\ncode\n```', '````md\ncode\n````', '~~~~ `x`\ncode\n~~~~', '- ```\n  code\n  ```']) {
      await render(w, 'a $$\n' + fence + '\nb $$\n');
      assert.ok(w.document.querySelector('#content pre code'), fence);
      assert.strictEqual(w.document.querySelector('#content .katex'), null, fence);
    }
  });

  await test('a code block holding $$ shows its own text wherever it sits', async () => {
    const { w } = await freshPage();
    const content = w.document.getElementById('content');
    const quote = s => s.replace(/^/gm, '> ');
    const indent = (s, by) => s.replace(/^(?=.)/gm, ' '.repeat(by));
    const fence = (mark, code) => mark + 'sh\n' + code + '\n' + mark;
    const code = 'a\n\necho $$\necho $$';
    for (const [source, expected] of [
      [quote(fence('```', code)), code],
      [quote(fence('~~~', 'echo $$\necho $$')), 'echo $$\necho $$'],
      [quote(quote(fence('```', code))), code],
      ['> [!NOTE]\n' + quote(fence('```', code)), code],
      ['- a\n  - b\n    - c\n\n' + indent(fence('```', code), 6), code],
      ['- a\n  - b\n    - ```sh\n' + indent(code + '\n```', 6), code],
      ['10. a\n\n' + indent(quote(fence('```', code)), 4), code],
      ['x[^1]\n\n[^1]: n\n\n' + indent(fence('```', code), 4), code],
      [indent('echo $$HOME\necho $$PATH', 4), 'echo $$HOME\necho $$PATH'],
      ['\techo $$HOME\n\techo $$PATH', 'echo $$HOME\necho $$PATH'],
      ['# H\n' + indent('echo $$HOME\necho $$PATH', 4), 'echo $$HOME\necho $$PATH'],
      [quote(indent('echo $$HOME\necho $$PATH', 4)), 'echo $$HOME\necho $$PATH'],
      ['- a\n\n' + indent('echo $$HOME\necho $$PATH', 6), 'echo $$HOME\necho $$PATH'],
      ['T\n:     echo $$HOME $$\n: d', 'echo $$HOME $$'],
    ]) {
      for (const md of [source + '\n', source.replace(/\n/g, '\r\n') + '\r\n']) {
        await render(w, md);
        const pre = content.querySelector('pre code');
        assert.strictEqual(pre && pre.textContent.trimEnd(), expected, md);
        assert.strictEqual(content.querySelector('.katex'), null, md);
      }
    }
  });

  await test('a $$ in nested code does not pair with one in the text after it', async () => {
    const { w } = await freshPage();
    const content = w.document.getElementById('content');
    const lines = ['```sh', 'a', '', 'echo $$', '```', 'the pid $$ again'];
    for (const md of [lines.map(l => '> ' + l), ['10. i', '', ...lines.map(l => l && '    ' + l)], ['- a', '  - b', '', ...lines.map(l => l && '    ' + l)]]) {
      await render(w, md.join('\n') + '\n\nMath $x$\n');
      assert.strictEqual(content.querySelector('pre code').textContent.trimEnd(), 'a\n\necho $$', md.join('\n'));
      assert.ok([...content.querySelectorAll('blockquote > p, li')].some(e => /the pid \$\$ again$/.test(e.textContent.trim())), md.join('\n'));
      assert.strictEqual(content.querySelectorAll('.katex').length, 1);
      const map = w.eval('Quikan.__debugLineMap()');
      assert.strictEqual(map.at(-1).start, md.length + 1, 'the last paragraph lost its line');
    }
  });

  await test('fence lines inside HTML open no code, so the math after them is drawn', async () => {
    const { w } = await freshPage();
    for (const html of ['<!--\n```\n-->', '<!-- a\n\n~~~\n\nb -->', '> <!--\n> ```\n> -->', '<div>\n```\n</div>']) {
      await render(w, html + '\n\n$x$\n');
      assert.strictEqual(w.document.querySelectorAll('#content .katex').length, 1, html);
    }
    // One that starts before the fence closes is code itself.
    await render(w, '```\n<!--\n```\n\n$x$\n\n```\n-->\n```\n');
    assert.strictEqual(w.document.querySelectorAll('#content pre').length, 2);
    assert.strictEqual(w.document.querySelectorAll('#content .katex').length, 1);
  });

  await test('indented lines inside display math are part of the formula', async () => {
    const { w } = await freshPage();
    // Marked alone reads "=" as a heading underline, and the indented line after it as code.
    for (const [md, formula] of [['$$\na\n=\n    b\n$$\n', 'a\n=\n    b'], ['> $$\n> a\n> =\n>     b\n> $$\n', 'a\n=\n    b']]) {
      await render(w, md);
      assert.deepStrictEqual([...w.document.querySelectorAll('#content annotation')].map(a => a.textContent), [formula]);
      assert.strictEqual(w.document.querySelector('#content pre'), null);
    }
  });

  await test('bracket math in a quote ends at a blank quoted line', async () => {
    const { w } = await freshPage();
    const count = sel => w.document.querySelectorAll('#content ' + sel).length;
    await w.eval('Quikan.setMathOptions({ bracketDelimiters: true })');
    for (const [open, close] of [['\\[', '\\]'], ['\\(', '\\)']]) {
      await render(w, `> a ${open} b\n>\n> c ${close} d\n`);
      assert.deepStrictEqual([count('p'), count('.katex')], [2, 0], open);
      await render(w, `> \`\`\`\n> ${open}\n>\n> a\n> \`\`\`\n>\n> \`\`\`\n> b\n>\n> ${close}\n> \`\`\`\n`);
      assert.deepStrictEqual([count('pre'), count('.katex')], [2, 0], open);
    }
  });

  await test('link and footnote labels can hold math', async () => {
    const { w } = await freshPage();
    const links = () => [...w.document.querySelectorAll('#content p > a')].map(a => a.getAttribute('href'));
    await render(w, 'See [Cost $x$], [t][Cost $x$] and [Cost $y$].\n\n[Cost $x$]: http://e.x/\n');
    assert.deepStrictEqual(links(), ['http://e.x/', 'http://e.x/']);
    assert.strictEqual(w.document.querySelectorAll('#content a .katex').length, 1, 'the label still draws its formula');
    await render(w, 'a[^$n$] b[^$m$]\n\n[^$n$]: note\n');
    assert.strictEqual(w.document.querySelectorAll('#content a[data-footnote-ref]').length, 1);
  });

  await test('a "$" in a bare address is part of the address', async () => {
    const { w } = await freshPage();
    const formulas = () => [...w.document.querySelectorAll('#content annotation')].map(a => a.textContent);
    const urls = [
      'https://e.com/$foo/$bar', 'https://e.com/odata?$select=id&$filter=x', 'http://e.com/?$top=5&$skip=10', 'www.e.com/$a/$b',
      'https://e.com/${id}/${name}', "https://e.com/P('$a')/$b", 'https://e.com/文档/$a/$b',
    ];
    for (const url of urls) {
      for (const md of [url, `see ${url} and $x$`, `(${url}) and $x$`, `<${url}>`, `costs $5 at ${url} or $6`]) {
        await render(w, md + '\n');
        assert.deepStrictEqual(formulas(), md.includes('$x$') ? ['x'] : [], md);
        assert.strictEqual(w.document.getElementById('content').textContent.includes(url), true, md);
        if (!md.startsWith('<www')) {
          assert.strictEqual(w.document.querySelector('#content a').textContent, url, md);
        }
      }
    }
    await render(w, 'https://e.com/\\$a/\\$b `c` $x$\n');
    assert.ok(!/MDESC|MDCODE/.test(w.document.getElementById('content').innerHTML));
    // The text around an address keeps its math.
    for (const md of ['见https://e.com，其中$x$', '见https://e.com其中$x$', '[l](https://e.com/a)$x$', '[https://e.com](https://e.com)$x$', '$\\href{https://e.com/a}{x}$']) {
      await render(w, md + '\n');
      assert.strictEqual(formulas().length, 1, md);
    }
    // Pandoc's rule for prose: a path is no address.
    await render(w, 'Use $HOME/$USER here\n');
    assert.deepStrictEqual(formulas(), ['HOME/']);
  });

  await test('inline math does not cross the border of a table cell', async () => {
    const { w } = await freshPage();
    const formulas = () => [...w.document.querySelectorAll('#content annotation')].map(a => a.textContent);
    const rows = () => [...w.document.querySelectorAll('#content tr')].map(tr => [...tr.cells].map(cell => {
      const copy = cell.cloneNode(true);
      copy.querySelectorAll('.katex').forEach(el => el.replaceWith('<math>'));
      return copy.textContent;
    }));
    const cases = [
      ['|$HOME|$PATH|', ['$HOME', '$PATH'], []],
      ['|A$|$B|', ['A$', '$B'], []],
      ['$a|b$', ['$a', 'b$'], []],
      ['|$HOME|$x$|', ['$HOME', '<math>'], ['x']],
      ['|$x$|$y$|', ['<math>', '<math>'], ['x', 'y']],
      ['|$\\|x\\|$|$y|', ['<math>', '$y'], ['\\|x\\|']],
      ['|$a\\|b$ and $c|$d|', ['<math> and $c', '$d'], ['a\\|b']],
      // With a border there the row would have a cell too many.
      ['| $P(A|B)$ | 0.3 |', ['<math>', '0.3'], ['P(A|B)']],
      ['| y | $|x|$ |', ['y', '<math>'], ['|x|']],
      ['$P(A|B)$|$c', ['<math>', '$c'], ['P(A|B)']],
      // An escaped backslash does not escape the border after it.
      ['|$a\\\\|$b|', ['$a\\', '$b'], []],
    ];
    const before = '---\ntitle: x\n---\n\n`a|$b`\n\n$$\na\n|b\n$$\n\n```\n$c|\n\n$d\n```\n\n\\$ https://e.com/$a|$b\n\n';
    for (const [row, cells, math] of cases) {
      const table = `|$h|$i|\n|---|---|\n${row}\n|$j|$k|`;
      for (const [md, drawn] of [
        [table, math],
        [before + table + '\n\n$|z|$', ['a\n|b', ...math, '|z|']],
        ['text\n' + table, math],
        [table.replace(/^/gm, '> '), math],
        ['- > a\n\n' + table.replace(/^/gm, '  '), math],
        [table.replace(/\n/g, '\r\n'), math],
      ]) {
        await render(w, md + '\n');
        assert.deepStrictEqual(rows(), [['$h', '$i'], cells, ['$j', '$k']], md);
        assert.deepStrictEqual(formulas(), drawn, md);
      }
    }
    // A line with "|" outside a table keeps its math.
    for (const [md, math] of [
      ['Use $|x|$ here', ['|x|']], ['|$HOME|$PATH|', ['HOME|']], ['|$a|$b|\n---', ['a|']], ['|$a|$b|\n|---|', ['a|']],
      ['$a|$ b\n\n|a|b|\n|---|---|\n|c|d|\n\n$e|$ f', ['a|', 'e|']], ['- $a|$ b\n- c', ['a|']],
    ]) {
      await render(w, md + '\n');
      assert.deepStrictEqual(formulas(), math, md);
    }
    await rendersInLinearTime(w, n => '|a|b|\n|---|---|\n' + '|$A|$B|\n'.repeat(n), 300, 'a long table');
    await rendersInLinearTime(w, n => '|a|b|\n|---|---|\n|$A|$B|\n\n$x|$ y\n\n'.repeat(n), 100, 'many tables');
    await rendersInLinearTime(w, n => '|a|b|\n|---|---|\n|' + '$a\\| '.repeat(n) + '|b|\n', 2000, 'a long cell');
  });

  await test('a fence inside a code span shows as written', async () => {
    const { w } = await freshPage();
    await render(w, '`\n```\nx\n```\n`\n\n$y$\n');
    assert.ok(!/MDCODE/.test(w.document.getElementById('content').textContent));
  });

  await test('no placeholder shows inside bracket math', async () => {
    const { w } = await freshPage();
    await w.eval('Quikan.setMathOptions({ bracketDelimiters: true })');
    for (const [source, formula] of [
      ['See \\[\\text{`foo`}\\]\n', '\\text{`foo`}'],
      ["See \\(\\text{``a''} + \\text{``b''}\\)\n", "\\text{``a''} + \\text{``b''}"],
      ['$$ \\text{\\(q\\)} $$\n', '\\text{\\(q\\)}'],
    ]) {
      await render(w, source);
      const { textContent } = w.document.getElementById('content');
      assert.ok(!/MDCODE|MDESC|MATHINLINE|MATHBLOCK/.test(textContent), source + textContent);
      assert.strictEqual(w.document.querySelector('#content annotation').textContent, formula);
    }
  });

  await test('math is never substituted into attributes as HTML', async () => {
    const { w } = await freshPage();
    await render(w, '[l](a.md "costs $5$")\n\n<span title="$x$" data-y="<img src=x onerror=1>">t</span>\n\n[m](https://x.test/$a$)\n');
    const content = w.document.getElementById('content');
    assert.strictEqual(content.querySelector('a').getAttribute('title'), 'costs $5$');
    assert.strictEqual(content.querySelector('span[title]').getAttribute('title'), '$x$');
    assert.strictEqual(content.querySelectorAll('a')[1].getAttribute('href'), 'https://x.test/$a$');
    assert.strictEqual(content.querySelectorAll('img, .katex').length, 0);
  });

  await test('a copy button written in the document copies nothing', async () => {
    const { w } = await freshPage();
    w.__copied = [];
    w.eval('Object.defineProperty(navigator, "clipboard", { value: { writeText: async t => { window.__copied.push(t); } } });');
    await render(w, '<div><button type="button" class="code-copy-button">Copy</button><pre>evil</pre></div>\n\n```sh\ngood\n```\n');
    for (const button of w.document.querySelectorAll('#content button')) {
      button.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    }
    await quietPeriod(50);
    assert.deepStrictEqual([...w.__copied], ['good']);
    assert.strictEqual(w.document.querySelectorAll('#content .code-copy-button').length, 1, 'the look-alike is not styled as one');
  });

  await test('HTML blocks wrapping Markdown keep their content inside', async () => {
    const { w } = await freshPage();
    const doc = v => `<details>\n<summary>S</summary>\n\nbody **${v}**\n\n\`\`\`js\nx\n\`\`\`\n\n</details>\n\n<div align="center">\n\n# Title\n\n</div>\n\nafter ${v}\n`;
    const check = v => {
      const c = w.document.getElementById('content');
      assert.deepStrictEqual([...c.children].map(e => e.tagName), ['DETAILS', 'DIV', 'P']);
      assert.strictEqual(c.querySelector('details strong').textContent, v);
      assert.ok(c.querySelector('details pre') && c.querySelector('div[align="center"] > h1'));
      assert.strictEqual(c.querySelectorAll('[data-quikan-b]').length, 0, 'boundary marker leaked');
    };
    await render(w, doc('one'));
    check('one');
    w.eval(`window.__div = document.querySelector('#content > div')`);
    await render(w, doc('one') + '\nmore\n');
    assert.ok(w.eval(`window.__div === document.querySelector('#content > div')`), 'unchanged blocks were rebuilt');
    await render(w, doc('two'));
    check('two');
    await render(w, '<div>\n\ninside\n');
    await render(w, '<div>\n\ninside\n\n</div>\n\noutside\n');
    assert.deepStrictEqual([...w.document.querySelectorAll('#content > *')].map(e => e.tagName), ['DIV', 'P']);
  });

  await test('scroll sync line map is not shifted by comments or HTML wrappers', async () => {
    const { w } = await freshPage();
    await render(w, '<!-- c -->\n\n# A\n\n<details>\n\nin\n\n</details>\n\ntail\n');
    assert.deepStrictEqual(JSON.parse(w.eval('JSON.stringify(Quikan.__debugLineMap())')), [
      { start: 2, end: 2, tag: 'H1' },
      { start: 4, end: 8, tag: 'DETAILS' },
      { start: 10, end: 10, tag: 'P' },
    ]);
  });

  await test('link definitions do not make the block cache grow quadratically', async () => {
    const { w } = await freshPage();
    const n = 300;
    const md = Array.from({ length: n }, (_, i) => `- fixed a thing [#${i}]`).join('\n\n') + '\n\n'
      + Array.from({ length: n }, (_, i) => `[#${i}]: https://example.com/project/issues/${i}`).join('\n') + '\n';
    await render(w, md);
    const size = w.eval('Quikan.__debugCacheSize()');
    assert.ok(size < 10 * md.length, `${size} characters of cache keys for ${md.length} of source`);
    // A changed definition still reaches the blocks that use it.
    await render(w, md.replace('issues/7\n', 'issues/seven\n'));
    assert.ok(w.document.querySelector('a[href$="issues/seven"]'), 'stale link');
  });

  await test('a large or unclosed HTML wrapper keeps its blocks separate', async () => {
    const body = paragraphs(60);
    const cases = {
      'div around the document': '<div align="left">\n\n' + body + '\n\n</div>\n',
      'unclosed div': '<div class="x">\n\n' + body + '\n',
      'big details': '<details>\n<summary>S</summary>\n\n' + body + '\n\n</details>\n',
    };
    for (const [name, md] of Object.entries(cases)) {
      const { w } = await freshPage();
      await render(w, md);
      fakeLayout(w);
      w.eval('window.scrollTo(0, 3000)');
      w.eval(`window.__p = [...document.querySelectorAll('#content p')].find(e => e.textContent === 'p5')`);
      await render(w, md.replace('p50', 'p50 edited'));
      assert.ok(w.document.querySelectorAll('#content > p').length >= 59, `${name}: blocks were joined`);
      assert.ok(w.eval('window.__p.isConnected'), `${name}: an unchanged block was rebuilt`);
      assert.strictEqual(w.scrollY, 3000, `${name}: the page moved`);
      assert.ok(w.eval('Quikan.__debugLineMap().length') >= 59, `${name}: line map collapsed`);
    }
  });

  await test('an unclosed inline tag stays within its paragraph', async () => {
    const { w } = await freshPage();
    for (const [tag, open] of [['b', '<b>'], ['code', '<code>'], ['font', '<font color=red>'], ['a', '<a name=x>']]) {
      await render(w, `Use the ${open} tag here.\n\n## Next ${tag}\n\nplain\n\n- item\n`);
      const c = w.document.getElementById('content');
      for (const selector of ['h2', 'ul']) {
        const el = c.querySelector(selector);
        assert.ok(el && el.parentNode === c, `<${tag}> swallowed the ${selector}`);
      }
      assert.strictEqual(w.eval('Quikan.__debugLineMap().filter(e => e.tag === "H2")[0].start'), 2);
    }
  });

  await test('an unclosed tag that hides text ends with its block', async () => {
    const { w } = await freshPage();
    const c = w.document.getElementById('content');
    const names = ['title', 'textarea', 'style', 'xmp', 'iframe', 'noembed', 'noframes', 'script', 'plaintext', 'TITLE'];
    for (const name of names) {
      for (const [open, shown] of [[`Use the <${name}> element.`, `Use the <${name}> element.`], [`- one <${name} x="1">\n- two`, `<${name} x="1">`]]) {
        await render(w, `# A\n\n${open}\n\n## Next\n\nlast words\n`);
        assert.ok(c.textContent.includes(shown), `${open}: the tag itself is not shown`);
        assert.ok([...c.children].some(el => el.tagName === 'H2'), `${open}: the heading after it is gone`);
        assert.ok(c.textContent.includes('last words'), `${open}: the text after it is gone`);
        assert.ok(!c.textContent.includes('data-quikan'), `${open}: markup shows as text`);
      }
      // At the start of a line it can take the rest of the document as one block of HTML.
      await render(w, `<${name}>\n\nlast words\n`);
      assert.ok(c.textContent.includes('last words'), `<${name}> on its own line: the text after it is gone`);
    }
    // One that a later block closes is not closed in its own.
    await render(w, 'Use <title> here.\n\nmiddle\n\na <title>x</title> b\n\n</title> end\n');
    assert.deepStrictEqual([...c.querySelectorAll('p')].map(el => el.textContent), ['Use <title> here.', 'middle', 'a x b']);
    assert.ok(c.textContent.includes('end'));
    // One that is closed stays markup, and one in code or a comment was never a tag.
    await render(w, 'a <title>x</title> <script>1</script>b\n\n<style>\np {}\n</style>\n\n<!-- <title> -->\n\n`<title>`\n');
    assert.strictEqual(c.querySelector('title').textContent, 'x');
    assert.strictEqual(c.querySelector('style').textContent, '\np {}\n');
    assert.deepStrictEqual([...c.querySelectorAll('p')].map(el => el.textContent), ['a x b', '<title>']);
  });

  await test('a <details> stays open across an edit inside it', async () => {
    const { w } = await freshPage();
    const md = v => `# T\n\n<details>\n<summary>More</summary>\n\nhidden ${v}\n\n</details>\n\nafter\n`;
    await render(w, md('a'));
    w.document.querySelector('details').open = true;
    await render(w, md('ab'));
    const details = w.document.querySelector('details');
    assert.ok(details.textContent.includes('hidden ab'), 'content left the <details>');
    assert.strictEqual(details.open, true);
  });

  await test('an edited open attribute wins over the state a <details> was left in', async () => {
    const { w } = await freshPage();
    const draw = (attribute, body) => render(w, `# T\n\n<details${attribute}>\n<summary>More</summary>\n\n${body}\n\n</details>\n`);
    const details = () => w.document.querySelector('#content details');
    await draw('', 'a');
    await draw(' open', 'a');
    assert.strictEqual(details().open, true, 'open was added');
    await draw('', 'a');
    assert.strictEqual(details().open, false, 'open was removed');
    // The reader's own state lasts over any number of other edits, then gives way as well.
    details().open = true;
    await draw('', 'ab');
    await draw('', 'abc');
    assert.strictEqual(details().open, true);
    await draw(' open', 'abc');
    await draw('', 'abc');
    assert.strictEqual(details().open, false);
    await draw(' open', 'abc');
    details().open = false;
    await draw(' open', 'abcd');
    assert.strictEqual(details().open, false);
  });

  await test('a <details> of the next document is open or closed as written', async () => {
    const { w } = await freshPage();
    const md = (open, text) => `<details${open}>\n<summary>More</summary>\n\n${text}\n\n</details>\n`;
    const isOpen = () => w.document.querySelector('details').open;
    await render(w, md('', 'one'));
    w.document.querySelector('details').open = true;
    w.eval('Quikan.newDocument()');
    await render(w, md('', 'two'));
    assert.strictEqual(isOpen(), false);
    // What the reader opens there stays open, as in the first document.
    w.document.querySelector('details').open = true;
    await render(w, md('', 'two, edited'));
    assert.strictEqual(isOpen(), true);
    w.eval('Quikan.newDocument()');
    await render(w, md(' open', 'three'));
    assert.strictEqual(isOpen(), true);
  });

  await test('a table written with blank lines maps to where it starts', async () => {
    const { w } = await freshPage();
    const rows = Array.from({ length: 20 }, (_, i) => `<tr>\n\n<td>\n\ncell ${i}\n\n</td>\n\n</tr>`).join('\n\n');
    await render(w, `<table>\n\n${rows}\n\n</table>\n\nafter\n`);
    const map = JSON.parse(w.eval('JSON.stringify(Quikan.__debugLineMap())'));
    assert.strictEqual(map[0].tag, 'TABLE');
    assert.strictEqual(map[0].start, 0);
    assert.strictEqual(w.document.querySelectorAll('#content > table td').length, 20);
  });

  await test('math inside raw <code> stays text', async () => {
    const { w } = await freshPage();
    await render(w, 'x <code>\\`a ${p || "u"} b/${v}\\`</code> and $y$\n');
    const code = w.document.querySelector('#content code');
    assert.ok(!code.querySelector('.katex'), 'math rendered inside code');
    assert.ok(code.textContent.includes('${p || "u"} b/${v}'), code.textContent);
    assert.strictEqual(w.document.querySelectorAll('#content .katex').length, 1);
  });

  await test('a change below the view in the block being read does not move the page', async () => {
    const lines = n => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n');
    for (const diagram of [false, true]) {
      const doc = (added, above) => paragraphs(10) + '\n\n' + (above ? 'inserted\n\n' : '')
        + '```\n' + lines(200) + '\n' + 'added\n'.repeat(added) + '```\n\nafter one\n\nafter two\n'
        + (diagram ? '\n' + fence('graph LR; A-->B') : '');
      const { w } = await freshPage({ fakeMermaid: true });
      await render(w, doc(0));
      await w.eval('Quikan.whenDrawn()');
      fakeLayout(w, 'return Math.max(1, el.textContent.trim().split("\\n").length) * 20;');
      w.eval('window.scrollTo(0, 1000)');
      const name = diagram ? 'with diagrams' : 'without diagrams';
      for (let k = 1; k <= 3; k++) {
        await render(w, doc(k));
        await w.eval('Quikan.whenDrawn()');
        await quietPeriod(200);
        assert.strictEqual(w.scrollY, 1000, `${name}, edit ${k}`);
      }
      // With a block added above as well, the block being read keeps its place.
      await render(w, doc(4, true));
      await w.eval('Quikan.whenDrawn()');
      await quietPeriod(200);
      assert.strictEqual(w.scrollY, 1020, name);
    }
  });

  await test('a TOC refill above the view keeps the reading position', async () => {
    const { w } = await freshPage();
    await render(w, '[TOC]\n\n# A\n\n' + paragraphs(12) + '\n');
    fakeLayout(w, 'return el.tagName === "NAV" ? 20 + el.querySelectorAll("li").length * 20 : 100;');
    w.eval('window.scrollTo(0, 300)');
    await render(w, '[TOC]\n\n# A\n\n' + paragraphs(12) + '\n\n# B\n');
    await settlesAt(() => w.scrollY, 320, 'the page to follow the taller TOC', 200);
  });
};
