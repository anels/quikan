const {
  assert, waitFor, quietPeriod, freshPage, render, test, fakeLayout, paragraphs, fence,
} = require('./harness');

const DOC = '# Title\n\nintro\n\n## One\n\nalpha\n\n### Inner\n\nbeta\n\n## Two\n\ngamma\n\n## Empty\n\n## Last\n\nnote[^1]\n\n[^1]: the note\n';

// The first word of each block on the page that shows.
const shown = w => [...w.document.querySelectorAll('#content > *')].filter(el => el.getClientRects().length > 0)
  .map(el => el.textContent.trim().split(/[\s\d]/)[0]);
const ALL = ['Title', 'intro', 'One', 'alpha', 'Inner', 'beta', 'Two', 'gamma', 'Empty', 'Last', 'note', 'Footnotes'];
const button = (w, id) => w.document.querySelector(`#content > [id="${id}"] > .quikan-fold-button`);
const toggle = (w, id) => button(w, id).click();

module.exports = async function () {
  await test('a section folds up to the next heading of its level, and opens again', async () => {
    const { w } = await freshPage();
    await render(w, DOC);
    assert.deepStrictEqual(shown(w), ALL);
    assert.strictEqual(w.document.getElementById('one').textContent, 'One', 'the button is not part of the title');
    assert.strictEqual(button(w, 'empty'), null, 'nothing to fold there');
    assert.ok(!w.document.getElementById('empty').classList.contains('quikan-foldable'));
    assert.strictEqual(button(w, 'one').getAttribute('aria-label'), 'Fold section');
    toggle(w, 'one');
    assert.deepStrictEqual(shown(w), ['Title', 'intro', 'One', 'Two', 'gamma', 'Empty', 'Last', 'note', 'Footnotes']);
    assert.strictEqual(button(w, 'one').getAttribute('aria-label'), 'Unfold section');
    assert.ok(button(w, 'one').classList.contains('is-folded'), 'the arrow did not turn');
    assert.strictEqual(w.document.querySelectorAll('#one > button').length, 1);
    toggle(w, 'one');
    assert.deepStrictEqual(shown(w), ALL);
    // A section folded inside another stays so.
    toggle(w, 'inner');
    toggle(w, 'one');
    toggle(w, 'one');
    assert.deepStrictEqual(shown(w), ALL.filter(word => word !== 'beta'));
    // The notes belong to the whole document.
    toggle(w, 'last');
    toggle(w, 'title');
    assert.deepStrictEqual(shown(w), ['Title', 'Footnotes']);
  });

  await test('the outline follows only the headings that show', async () => {
    const { w } = await freshPage();
    await render(w, `# A\n\n${paragraphs(3)}\n\n## B\n\n${paragraphs(3)}\n\n# C\n\n${paragraphs(20)}`);
    fakeLayout(w);
    toggle(w, 'a');
    w.eval('window.scrollTo(0, 50)');
    await waitFor(() => w.__cap.currentHeadingChanged.at(-1) === 'a', 'the folded heading to be current');
    assert.deepStrictEqual([...w.__cap.headingsExtracted.at(-1)].map(h => h.anchor), ['a', 'b', 'c'], 'the outline still lists them all');
  });

  // A page with section One folded.
  const folded = async () => {
    const { w } = await freshPage();
    await render(w, DOC);
    toggle(w, 'one');
    return w;
  };

  await test('a fold stays through a redraw', async () => {
    const w = await folded();
    await render(w, DOC.replace('# Title', '# New title').replace('alpha', 'delta'));
    assert.ok(!shown(w).includes('delta'), 'the section opened');
    assert.ok(shown(w).includes('gamma'));
  });

  await test('a fold ends with its heading', async () => {
    const w = await folded();
    // Without its heading there is nothing to hold the rest back.
    await render(w, DOC.replace('## One', 'plain'));
    assert.ok(shown(w).includes('alpha'), 'text without its heading stayed hidden');
    await render(w, DOC.replace('## One', '## Other'));
    assert.ok(shown(w).includes('alpha'), 'another heading took the fold');
    await render(w, DOC);
    assert.ok(!shown(w).includes('alpha'), 'the heading came back open');
  });

  await test('a fold survives a code block being typed above it', async () => {
    const w = await folded();
    // A code fence above is open until its end is typed.
    await render(w, DOC.replace('intro', '```\ncode'));
    await render(w, DOC.replace('intro', '```\ncode\n```'));
    assert.ok(!shown(w).includes('alpha'), 'typing a code block above opened the section');
  });

  await test('a fold survives the renumbering of a footnote in its heading', async () => {
    const { w } = await freshPage();
    // The number of a footnote is not part of the title.
    await render(w, '## Noted[^a]\n\nzeta\n\n[^a]: a\n[^b]: b\n');
    toggle(w, 'noteda');
    await render(w, 'see[^b]\n\n## Noted[^a]\n\nzeta!\n\n[^a]: a\n[^b]: b\n');
    assert.ok(!shown(w).includes('zeta!'), 'a footnote above opened the section');
  });

  await test('folds end with the document', async () => {
    const w = await folded();
    w.Quikan.newDocument();
    await render(w, DOC);
    assert.deepStrictEqual(shown(w), ALL, 'the next document opened folded');
  });

  await test('the fold button is no part of the name of its heading', async () => {
    const { w } = await freshPage();
    await render(w, '# One & *two*\n\ntext\n\n## Math $x$\n\ntext\n\n<h2 aria-label="Mine">Own</h2>\n\ntext\n');
    assert.deepStrictEqual([...w.document.querySelectorAll('h1, h2')].map(el => el.getAttribute('aria-label')), ['One & two', null, 'Mine']);
  });

  await test('a scroll in the editor leaves the sections folded', async () => {
    const { w } = await freshPage();
    await render(w, DOC);
    fakeLayout(w);
    toggle(w, 'one');
    w.Quikan.setScrollSyncEnabled(true);
    w.Quikan.syncFromEditor(8, 0);
    assert.ok(!shown(w).includes('beta'));
  });

  await test('a heading that loses its section loses its button', async () => {
    const { w } = await freshPage();
    await render(w, '# A\n\ntext\n');
    toggle(w, 'a');
    await render(w, '# A\n');
    assert.strictEqual(button(w, 'a'), null);
    assert.deepStrictEqual(shown(w), ['A']);
  });

  await test('a fold stays with its section when titles repeat', async () => {
    const { w } = await freshPage();
    const version = n => `## ${n}\n\n### Fixed\n\nfix-${n}\n\n`;
    const hidden = () => [...w.document.querySelectorAll('#content > p')].filter(el => el.getClientRects().length === 0).map(el => el.textContent);
    await render(w, `# Changes\n\n${version('b')}${version('a')}`);
    toggle(w, 'fixed-1');
    assert.deepStrictEqual(hidden(), ['fix-a']);
    await render(w, `# Changes\n\n${version('c')}${version('b')}${version('a')}`);
    assert.deepStrictEqual(hidden(), ['fix-a'], 'a new version above took the fold');
    await render(w, `# Changes\n\n${version('c')}${version('b')}${version('a').replace('## a', '## a.1')}`);
    assert.deepStrictEqual(hidden(), ['fix-a'], 'a new title above the section opened it');
    await render(w, `# All\n\n${version('c')}${version('a')}`);
    assert.deepStrictEqual(hidden(), ['fix-a'], 'a version that went took the fold');
    // Sections side by side with one title. The page keeps the element of the first heading.
    const notes = (...texts) => render(w, texts.map(text => `## Note\n\n${text}\n\n`).join(''));
    await notes('old');
    toggle(w, 'note');
    await notes('new', 'old');
    assert.deepStrictEqual(hidden(), ['old']);
    await notes('new', 'old', 'last');
    assert.deepStrictEqual(hidden(), ['old']);
    await notes('old, edited', 'last');
    assert.deepStrictEqual(hidden(), ['old, edited']);
    await notes('last');
    assert.deepStrictEqual(hidden(), [], 'the section after a deleted one took its fold');
    // The same title and text under two versions: only the version tells them apart.
    const same = n => `## ${n}\n\n### Fixed\n\nbugs\n\n`;
    await render(w, `# Changes\n\nx\n\n${same('b')}${same('a')}`);
    toggle(w, 'fixed');
    await render(w, `# Changes\n\ny\n\n${same('b')}`);
    assert.deepStrictEqual(hidden(), ['bugs'], 'a version deleted below opened it');
  });

  await test('an HTML heading folds by itself, and so does text beside HTML', async () => {
    const { w } = await freshPage();
    await render(w, '# Setup\n\nintro\n\n<h2 id="setup">Setup</h2>\n\nsteps\n\n<h2>Plain</h2>\nloose *text*\n');
    const [first, second, third] = w.document.querySelectorAll('#content > h1, #content > h2');
    second.querySelector('button').click();
    assert.deepStrictEqual(shown(w), ['Setup', 'intro', 'Setup', 'Plain', 'loose']);
    third.querySelector('button').click();
    assert.deepStrictEqual(shown(w), ['Setup', 'intro', 'Setup', 'Plain']);
    first.querySelector('button').click();
    assert.deepStrictEqual(shown(w), ['Setup']);
    assert.ok([...w.document.getElementById('content').childNodes].every(node => node.nodeType === 1 || !node.data.trim()));
  });

  await test('a jump into a folded section opens it, and only it', async () => {
    const { w } = await freshPage();
    await render(w, DOC + '\n[go](#inner)\n');
    fakeLayout(w);
    w.eval('Element.prototype.scrollIntoView = function () {};');
    const into = {
      outline: () => w.Quikan.scrollToAnchor('inner', true),
      'the Mac outline': () => w.Quikan.scrollToAnchor('inner'),
      link: () => w.document.querySelector('a[href="#inner"]').click(),
      'search result': () => w.Quikan.scrollToLine(9, true),
    };
    for (const [name, go] of Object.entries(into)) {
      toggle(w, 'one');
      toggle(w, 'two');
      assert.ok(!shown(w).includes('Inner'));
      go();
      assert.ok(shown(w).includes('beta'), `${name} did not open it`);
      assert.ok(!shown(w).includes('gamma'), `${name} opened another section`);
      toggle(w, 'two');
    }
    // Lines of one HTML block cannot be told apart: all its sections open.
    await render(w, '<h2 id="x">X</h2>\n<p>xi</p>\n<h2 id="y">Y</h2>\n<p>psi</p>\n');
    toggle(w, 'x');
    w.Quikan.scrollToLine(2, true);
    assert.deepStrictEqual(shown(w), ['X', 'xi', 'Y', 'psi']);
    await render(w, DOC);
    // The heading itself shows, so its section stays folded.
    toggle(w, 'one');
    w.Quikan.scrollToAnchor('one', true);
    assert.ok(!shown(w).includes('alpha'));
  });

  await test('Back opens the section that was left', async () => {
    const { w } = await freshPage();
    await render(w, `# A\n\n${paragraphs(5)}\n\n# B\n\n${paragraphs(20)}`);
    fakeLayout(w);
    w.eval('window.scrollTo(0, 350)');
    const place = w.Quikan.leavingPlace();
    w.eval('window.scrollTo(0, 0)');
    toggle(w, 'a');
    w.Quikan.returnToPlace({ trusted: true, ...place });
    assert.strictEqual(w.scrollY, 350);
  });

  await test('Back opens the section when its first block was edited since', async () => {
    const { w } = await freshPage();
    const doc = `# A\n\n${paragraphs(5)}\n\n# B\n\n${paragraphs(20).replace(/p/g, 'q')}`;
    await render(w, doc);
    fakeLayout(w);
    w.eval('window.scrollTo(0, 350)');
    const place = w.Quikan.leavingPlace();
    await render(w, doc.replace(w.document.querySelectorAll('#content > p')[2].textContent, 'something else'));
    toggle(w, 'a');
    w.Quikan.returnToPlace({ trusted: true, ...place });
    assert.ok(shown(w).length > 22, 'the section stayed folded');
  });

  await test('Back returns from a search result in a folded section above', async () => {
    const { w } = await freshPage();
    await render(w, `# A\n\n${paragraphs(5)}\n\n# B\n\n${paragraphs(20)}`);
    fakeLayout(w);
    w.eval('Element.prototype.scrollIntoView = function () {};');
    toggle(w, 'a');
    w.eval('window.scrollTo(0, 450)');
    w.Quikan.scrollToLine(5, true);
    const place = w.__cap.jumped.at(-1);
    w.Quikan.returnToPlace({ trusted: true, ...place });
    // The five paragraphs of A are open now.
    assert.strictEqual(w.scrollY, 950);
  });

  await test('a held search hit that is folded away does not move the page to the top', async () => {
    const { w } = await freshPage({ fakeMermaid: true });
    fakeLayout(w);
    w.eval('Element.prototype.scrollIntoView = function () { window.scrollTo(0, window.scrollY + this.getBoundingClientRect().top); };');
    const doc = n => `${paragraphs(5)}\n\n# A\n\nneedle\n\n${paragraphs(9)}\n\n# B\n\n${fence('graph ' + n)}`;
    await render(w, doc(1));
    await w.Quikan.whenDrawn();
    await render(w, doc(2));
    w.Quikan.search('needle', true);
    assert.strictEqual(w.scrollY, 600);
    toggle(w, 'a');
    await w.Quikan.whenDrawn();
    await quietPeriod(400);
    assert.ok(w.scrollY > 0, 'the page ran to the top');
  });

  await test('Back does not open a closed <details> that was at the top', async () => {
    const { w } = await freshPage();
    await render(w, `text\n\n<details><summary>More</summary>inside</details>\n\n${paragraphs(20)}`);
    fakeLayout(w);
    w.eval('window.scrollTo(0, 120)');
    const place = w.Quikan.leavingPlace();
    w.eval('window.scrollTo(0, 900)');
    w.Quikan.returnToPlace({ trusted: true, ...place });
    assert.strictEqual(w.document.querySelector('details').open, false);
    assert.strictEqual(w.scrollY, 120);
  });

  await test('a search counts folded text and opens a section to show a hit', async () => {
    const { w } = await freshPage();
    await render(w, DOC + '\nalpha end\n\n' + paragraphs(10));
    fakeLayout(w);
    w.eval('Element.prototype.scrollIntoView = function () {};');
    toggle(w, 'one');
    toggle(w, 'two');
    assert.deepStrictEqual({ ...w.Quikan.search('alpha', false) }, { current: 1, total: 2 });
    const alphas = () => shown(w).filter(word => word === 'alpha').length;
    assert.strictEqual(alphas(), 1, 'a search that does not scroll opened it');
    w.Quikan.search('alpha', true);
    assert.strictEqual(alphas(), 2);
    assert.ok(!shown(w).includes('gamma'));
    // Read from below the fold: the first match in view comes first.
    toggle(w, 'one');
    w.eval('window.scrollTo(0, 350)');
    assert.strictEqual(w.Quikan.search('alpha', false).current, 2);
  });

  await test('a diagram in a folded section is drawn with room to measure', async () => {
    const { w } = await freshPage({ fakeMermaid: true });
    fakeLayout(w);
    await render(w, '# A\n\n' + fence('graph') + '\n# B\n\ntext\n');
    await w.Quikan.whenDrawn();
    toggle(w, 'a');
    await render(w, '# A\n\n' + fence('graph 2') + '\n# B\n\ntext\n');
    const diagram = w.document.querySelector('#content > .mermaid');
    assert.ok(diagram.classList.contains('quikan-folded'));
    await waitFor(() => diagram.classList.contains('quikan-measured'), 'the diagram to get its room');
    await w.Quikan.whenDrawn();
    assert.ok(diagram.querySelector('svg'));
    assert.strictEqual(diagram.className, 'mermaid quikan-folded');
  });

  await test('a section folded while its diagram is drawn leaves the room to measure', async () => {
    const { w } = await freshPage({ fakeMermaid: true });
    await render(w, '# A\n\n> ' + fence('graph').trim().replace(/\n/g, '\n> ') + '\n\n# B\n\ntext\n');
    const block = w.document.querySelector('#content > blockquote');
    await waitFor(() => block.classList.contains('quikan-measured'), 'the drawing to begin');
    toggle(w, 'a');
    assert.strictEqual(block.className, 'quikan-measured quikan-folded');
    await w.Quikan.whenDrawn();
    assert.strictEqual(block.className, 'quikan-folded');
  });

  await test('a document cannot fold itself or draw a fold button', async () => {
    const { w } = await freshPage();
    await render(w, '# A\n\n<p class="quikan-folded">kept</p>\n\n<h2 id="x"><button class="quikan-fold-button">b</button>X</h2>\n\ntext\n');
    assert.ok(shown(w).includes('kept'));
    const fake = [...w.document.querySelectorAll('.quikan-fold-button')].find(el => el.textContent === 'b');
    if (fake) { fake.click(); }
    assert.ok(shown(w).includes('text'));
  });
};
