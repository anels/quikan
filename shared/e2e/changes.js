const {
  path, assert, waitFor, quietPeriod, freshPage, render, test, fakeLayout, paragraphs,
} = require('./harness');

const fence = '```';

let lastId = 0;
/** Shows `after`, marked against `before`, as the host does. */
async function open(w, before, after) {
  await render(w, after);
  w.Quikan.setChanges({ id: ++lastId, before, after });
}

/** The start of the text of each marked block, with - before it where text was taken out above it. */
const marks = w => [...w.document.querySelectorAll('.quikan-changed, .quikan-removed-above, .quikan-removed-below')].map(el =>
  (el.classList.contains('quikan-removed-above') ? '-' : '') + el.textContent.replace(/\s+/g, ' ').trim().slice(0, 12).trim()
  + (el.classList.contains('quikan-removed-below') ? '-' : ''));
const seen = w => w.__cap.changesSeen.length;
const top = (w, y) => w.eval(`window.dispatchEvent(new Event('wheel')); window.scrollTo(0, ${y});`);

module.exports = async function () {
  await test('a Markdown hard break alone follows the trailing whitespace rule', async () => {
    const { w } = await freshPage();
    for (const [before, after] of [['a\nb', 'a  \nb'], ['a  \nb', 'a\nb']]) {
      await open(w, before, after);
      assert.strictEqual(w.document.querySelectorAll('#content br').length, after.includes('  ') ? 1 : 0);
      assert.deepStrictEqual(marks(w), []);
    }
  });

  await test('deleting every block leaves a visible, described stop until tracking ends', async () => {
    const { w } = await freshPage();
    fakeLayout(w);
    w.Quikan.setInSight(false);
    await open(w, 'last paragraph', '');
    const content = w.document.getElementById('content');
    // fakeLayout sums child heights and does not apply the empty page's CSS min-height.
    content.getBoundingClientRect = () => new w.DOMRect(0, 0, 400, 16);
    assert.ok(content.classList.contains('quikan-removed-above'));
    assert.ok(content.getAttribute('aria-description'));
    await quietPeriod(400);
    assert.strictEqual(seen(w), 0);
    w.Quikan.setInSight(true);
    await waitFor(() => seen(w) === 1, 'the empty page to be seen');
    w.Quikan.setChanges(null);
    assert.deepStrictEqual(marks(w), []);
    assert.ok(!content.hasAttribute('aria-description'));
  });

  await test('the visible start of a tall block counts even when only its last line changed', async () => {
    const { w } = await freshPage();
    fakeLayout(w, 'return 5000;');
    const code = fence + '\n' + 'line\n'.repeat(199);
    await open(w, code + 'old\n' + fence, code + 'new\n' + fence);
    assert.strictEqual(marks(w).length, 1);
    await waitFor(() => seen(w) === 1, 'the top of the changed block to count');
    assert.strictEqual(w.scrollY, 0);
  });

  await test('blocks that changed since the last read are marked', async () => {
    const { w } = await freshPage();
    const cases = [
      ['a changed paragraph', 'one\n\ntwo\n\nthree\n', 'one\n\ntwo!\n\nthree\n', ['two!']],
      ['an added one', 'one\n\nthree\n', 'one\n\ntwo\n\nthree\n', ['two']],
      ['a removed one', 'one\n\ntwo\n\nthree\n', 'one\n\nthree\n', ['-three']],
      ['the last one removed', 'one\n\ntwo\n', 'one\n', ['one-']],
      ['the first one removed', 'one\n\ntwo\n', 'two\n', ['-two']],
      ['a list item', '- a\n- b\n\nend\n', '- a\n- c\n\nend\n', ['a c']],
      ['a line taken out of a list', '- a\n- b\n- c\n\nend\n', '- a\n- c\n\nend\n', ['a c']],
      ['a table cell', '| h |\n| - |\n| 1 |\n\nend\n', '| h |\n| - |\n| 2 |\n\nend\n', ['h 2']],
      ['code', `${fence}\nlet a;\n${fence}\n\nend\n`, `${fence}\nlet b;\n${fence}\n\nend\n`, ['let b;']],
      ['a paragraph that moved', 'one\n\ntwo\n\nthree\n\nfour\n', 'two\n\nthree\n\nfour\n\none\n', ['-two', 'one']],
      ['nothing', 'one\n\ntwo\n', 'one\n\ntwo\n', []],
      ['line endings, blanks at the end of a line and blank lines', 'one\r\n\r\ntwo\r\n', 'one  \n\n\n\ntwo\n', []],
      ['removed text before a line that draws nothing', 'one[^1]\n\ntwo\n\n[^1]: note\n', 'one[^1]\n\n[^1]: note\n', ['one1-']],
      ['the same between blocks', 'one\n\ntwo\n\n[x]: y\n\nend\n', 'one\n\n[x]: y\n\nend\n', ['-end']],
      ['text removed beside a change, whose line marks the place', 'one\n\ntwo\n\nthree\n\nend\n', 'one\n\ntwo!\n\nend\n', ['two!']],
      ['text removed beside a definition that changed too', 'one[^1]\n\ntwo\n\n[^1]: old\n', 'one[^1]\n\n[^1]: new\n', ['one1-']],
      ['text replaced by a comment', 'one\n\ntwo\n\nend\n', 'one\n\n<!-- cut -->\n\nend\n', ['-end']],
      ['a definition that changed, and nothing else', 'one [a]\n\n[a]: x\n\nend\n', 'one [a]\n\n[a]: y\n\nend\n', []],
      ['front matter that is gone but did not show', '---\na: 1\n---\n\none\n', 'one\n', []],
      ['front matter in the place of text', 'one\n\ntwo\n', '---\na: 1\n---\n\ntwo\n', ['-two']],
      ['front matter that does not show', '---\na: 1\nb: 2\n---\n\none\n', '---\na: 1\n---\n\none\n', []],
      ['a file that was empty', '', 'one\n\ntwo\n', ['one', 'two']],
    ];
    for (const [name, before, after, expected] of cases) {
      w.Quikan.newDocument();
      await open(w, before, after);
      assert.deepStrictEqual(marks(w), expected, name);
    }
    const description = name => w.document.querySelector(name).getAttribute('aria-description');
    assert.strictEqual(description('.quikan-changed'), 'Changed since you last read it');
    await open(w, 'one\n\ntwo\n', 'two\n');
    assert.strictEqual(description('.quikan-removed-above'), 'Text was removed here since you last read it');
    // Past the limit, all between the common ends is new.
    const many = word => Array.from({ length: 1500 }, (_, i) => `${word} ${i}`).join('\n');
    await open(w, `one\n\n${many('a')}\n\nend\n`, `one\n\n${many('b')}\n\nend\n`);
    assert.deepStrictEqual(marks(w), ['b 0 b 1 b 2']);
  });

  await test('front matter is marked when it shows', async () => {
    const { w } = await freshPage();
    const file = title => `---\ntitle: ${title}\n---\n\ntext\n`;
    await open(w, file('a'), file('b'));
    assert.deepStrictEqual(marks(w), []);
    w.Quikan.setFrontMatterShown(true);
    await render(w, file('b'));
    assert.strictEqual(marks(w).length, 1);
    assert.ok(w.document.querySelector('.quikan-front-matter').matches('.quikan-changed'));
  });

  await test('marks stay with their blocks while the reader types, and typed text gets none', async () => {
    const { w } = await freshPage();
    await open(w, 'one\n\ntwo\n\nthree\n', 'one\n\ntwo!\n\nthree\n');
    await render(w, 'typed\n\none\n\ntwo!\n\nthree and more\n');
    assert.deepStrictEqual(marks(w), ['two!']);
    await render(w, 'typed\n\none\n\ntwo! too\n\nthree and more\n');
    assert.deepStrictEqual(marks(w), []);
    await render(w, 'one\n\ntwo!\n\nthree\n');
    assert.deepStrictEqual(marks(w), ['two!']);
  });

  await test('marks go with their document, and when the host takes them back', async () => {
    const { w } = await freshPage();
    await open(w, 'one\n', 'two\n');
    w.Quikan.setChanges(null);
    assert.deepStrictEqual(marks(w), []);
    assert.strictEqual(w.document.querySelector('[aria-description]'), null);
    await open(w, 'one\n', 'two\n');
    w.Quikan.newDocument();
    await render(w, 'two\n');
    assert.deepStrictEqual(marks(w), []);
    // A text that draws nothing leaves the old page up.
    await open(w, 'one\n', 'two\n');
    await render(w, '<!-- x -->\n');
    w.Quikan.setChanges(null);
    assert.deepStrictEqual(marks(w), []);
  });

  await test('a render that comes too late does not keep the marks of the next document away', async () => {
    const { w } = await freshPage({ shiki: true });
    fakeLayout(w);
    const late = w.Quikan.setContent(`${fence}js\nlet a;\n${fence}\n`);
    w.Quikan.newDocument();
    await w.Quikan.setContent(`${paragraphs(30)}\n\nnew\n`);
    w.Quikan.setChanges({ id: ++lastId, before: `${paragraphs(30)}\n`, after: `${paragraphs(30)}\n\nnew\n` });
    assert.deepStrictEqual(marks(w), ['new']);
    w.dispatchEvent(new w.Event('click'));
    await quietPeriod(500);
    assert.strictEqual(seen(w), 0, 'it is far below');
    await late;
    assert.deepStrictEqual(marks(w), ['new']);
  });

  await test('changes count as seen once each of them was on screen', async () => {
    const { w } = await freshPage();
    fakeLayout(w);
    const text = (a, b) => `${a}\n\n${paragraphs(30)}\n\n${b}\n`;
    await open(w, text('a', 'b'), text('a!', 'b!'));
    await quietPeriod(500);
    assert.strictEqual(seen(w), 0, 'the last one is far below');
    // Drawn again in between: what was seen stays so.
    await render(w, text('a!', 'b!') + '\ntyped\n');
    top(w, 1e6);
    await waitFor(() => seen(w) === 1, 'the changes to be seen');
    top(w, 0);
    await quietPeriod(500);
    assert.strictEqual(seen(w), 1, 'reported once');
    assert.strictEqual(marks(w).length, 2, 'and the marks stay');
    // Another program writes again: only the new change is left to see.
    await open(w, text('a', 'b'), text('a!', 'b!!'));
    await quietPeriod(500);
    assert.strictEqual(seen(w), 1);
    top(w, 1e6);
    await waitFor(() => seen(w) === 2, 'the new change to be seen');
    assert.deepStrictEqual([...w.__cap.changesSeen].map(({ id }) => id), [lastId - 1, lastId], 'the host knows which text it was');
  });

  await test('changes that look the same are seen one by one', async () => {
    const { w } = await freshPage();
    fakeLayout(w);
    const filler = paragraphs(60);
    await open(w, `one\n\n${filler}\n\nend\n`, `TODO\n\none\n\n${filler}\n\nTODO\n\nend\n`);
    await quietPeriod(500);
    assert.strictEqual(seen(w), 0, 'the other TODO is far below');
    // Written again with a line on top: the one that was seen stays seen.
    await open(w, `one\n\n${filler}\n\nend\n`, `new\n\nTODO\n\none\n\n${filler}\n\nend\n`);
    await waitFor(() => seen(w) === 1, 'the changes on screen');

    // Text removed twice above the same block.
    w.Quikan.newDocument();
    const before = `one\n\n${filler}\n\ntwo\n\nthree\n\nend\n`;
    await open(w, before, `one\n\n${filler}\n\ntwo\n\nend\n`);
    top(w, 1e6);
    await waitFor(() => seen(w) === 2, 'the first removal');
    top(w, 0);
    await open(w, before, `one\n\n${filler}\n\nend\n`);
    await quietPeriod(500);
    assert.strictEqual(seen(w), 2, 'the second one is off screen');

    // Text removed beside a change that was seen, which is off screen now.
    w.Quikan.newDocument();
    const file = (...lines) => `one\n\n${lines.join('\n\n')}\n\n${filler}\n\nend\n`;
    await open(w, file('two', 'x', 'three') + '\nlast\n', file('two!', 'x', 'three') + '\nlast!\n');
    await quietPeriod(500);
    top(w, 1e6);
    await waitFor(() => seen(w) === 3, 'both changes');
    await open(w, file('two', 'x', 'three') + '\nlast\n', file('two!', 'three') + '\nlast!\n');
    await quietPeriod(500);
    assert.strictEqual(seen(w), 3, 'the place of the removal is off screen');
    top(w, 0);
    await waitFor(() => seen(w) === 4, 'the removal');

    // The same change in another document.
    w.Quikan.newDocument();
    await open(w, 'one\n', 'one\n\nnew\n');
    await waitFor(() => seen(w) === 5, 'the change in the first document');
    w.Quikan.newDocument();
    await open(w, `${filler}\n`, `${filler}\n\nnew\n`);
    await quietPeriod(500);
    assert.strictEqual(seen(w), 5);
  });

  await test('what the reader types does not make a change count as seen', async () => {
    const { w } = await freshPage();
    fakeLayout(w);
    const text = (typed, end) => `one\n\n${typed}${paragraphs(60)}\n\n${end}\n`;
    await open(w, text('', 'end'), text('', 'end!'));
    // Both take the rest of the page along until they are closed.
    for (const typed of ['<!--\n\n', `${fence}\n\n`]) {
      await render(w, text(typed, 'end!'));
      await quietPeriod(500);
      assert.strictEqual(seen(w), 0, typed);
    }
    // Replaced everywhere, also where the reader is not.
    await render(w, text('', 'other'));
    await quietPeriod(500);
    assert.strictEqual(seen(w), 0, 'its line is not on the page');
    await render(w, text('typed\n\n', 'end!'));
    top(w, 1e6);
    await waitFor(() => seen(w) === 1, 'the change on screen');

    // The reader came back to an old place, and the change is above it.
    w.Quikan.newDocument();
    await render(w, text('new\n\n', 'end'));
    top(w, 1e6);
    w.Quikan.setChanges({ id: ++lastId, before: text('', 'end'), after: text('new\n\n', 'end') });
    await quietPeriod(500);
    assert.strictEqual(seen(w), 1, 'the change is above the window');
  });

  await test('only what is drawn and in sight counts as seen', async () => {
    const { w } = await freshPage();
    fakeLayout(w);
    let hidden = true;
    Object.defineProperty(w.document, 'hidden', { get: () => hidden });
    await open(w, 'one\n', 'two\n');
    await quietPeriod(500);
    assert.strictEqual(seen(w), 0, 'the window is minimized');
    hidden = false;
    w.document.dispatchEvent(new w.Event('visibilitychange'));
    await waitFor(() => seen(w) === 1, 'the window to come back');

    w.Quikan.setInSight(false);
    w.Quikan.newDocument();
    await open(w, 'one\n', 'two\n');
    await quietPeriod(500);
    assert.strictEqual(seen(w), 1, 'the editor covers the page');
    w.Quikan.setInSight(true);
    await waitFor(() => seen(w) === 2, 'the page to come back');

    // Too deep to draw: the reader got an error and no text.
    const deep = '>'.repeat(20000);
    w.Quikan.newDocument();
    w.console.error = () => {};
    await w.Quikan.setContent(deep);
    assert.strictEqual(w.__cap.renderFailed.length, 1);
    w.Quikan.setChanges({ before: 'one\n', after: deep });
    w.dispatchEvent(new w.Event('click'));
    await quietPeriod(500);
    assert.strictEqual(seen(w), 2);
  });

  await test('a change nobody can see is not in the way, and a folded one is not seen', async () => {
    const { w } = await freshPage();
    fakeLayout(w);
    await open(w, 'text[^1]\n\n[^1]: a\n', 'text[^1]\n\n[^1]: b\n');
    assert.deepStrictEqual(marks(w), []);
    await waitFor(() => seen(w) === 1, 'the footnote to count as seen');
    w.Quikan.newDocument();
    const html = word => `one\n\n<div hidden>${word}</div>\n\n${word}\n\n${paragraphs(30)}\n\n<div hidden>${word}</div>\n`;
    await open(w, html('old'), html('new'));
    await waitFor(() => seen(w) === 2, 'the hidden HTML to count as seen');
    w.Quikan.nextChange();
    assert.strictEqual(w.__cap.jumped.length, 1);
    w.Quikan.nextChange();
    assert.strictEqual(w.__cap.jumped.length, 1, 'the last one does not show');
    w.Quikan.newDocument();
    await render(w, '# A\n\none\n\n# B\n\nend\n');
    w.document.querySelector('#a > .quikan-fold-button').click();
    w.Quikan.setChanges({ before: '# A\n\ntwo\n\n# B\n\nend\n', after: '# A\n\none\n\n# B\n\nend\n' });
    await quietPeriod(500);
    assert.strictEqual(seen(w), 2);
    w.document.querySelector('#a > .quikan-fold-button').click();
    await waitFor(() => seen(w) === 3, 'the unfolded change to be seen');
  });

  await test('the reader goes from change to change, and Back knows the way', async () => {
    const { w } = await freshPage();
    fakeLayout(w);
    w.Element.prototype.scrollIntoView = function () { w.scrollTo(0, w.scrollY + this.getBoundingClientRect().top); };
    const text = (...words) => words.map(word => `${word}\n\n${paragraphs(12)}`).join('\n\n');
    await open(w, text('a', 'b', '# F\n\nc'), text('a', 'b!\n\nb!!', '# F\n\nc!'));
    const at = () => [...w.document.querySelectorAll('#content > *')].find(el => el.getBoundingClientRect().top >= 0).textContent;
    w.Quikan.nextChange();
    assert.strictEqual(at(), 'b!');
    w.document.querySelector('#f > .quikan-fold-button').click();
    w.Quikan.nextChange();
    assert.strictEqual(at(), 'c!', 'neighbours are one stop, and a folded section opens');
    w.Quikan.nextChange();
    assert.strictEqual(at(), 'c!', 'it was the last one');
    w.Quikan.previousChange();
    assert.strictEqual(at(), 'b!');
    assert.strictEqual(w.__cap.jumped.length, 3);
    top(w, 1500);
    w.Quikan.nextChange();
    assert.strictEqual(at(), 'c!', 'from where the reader is');
    w.Quikan.setChanges(null);
    w.Quikan.nextChange();
    assert.strictEqual(at(), 'c!');
  });

  await test('comparing long texts takes no more than its share of time', async () => {
    const { w } = await freshPage();
    await render(w, 'short\n');
    const best = {};
    for (let round = 0; round < 3; round++) {
      for (const n of [20000, 80000]) {
        const lines = word => Array.from({ length: n }, (_, i) => `${word} ${i}`).join('\n');
        const texts = { before: lines('old'), after: lines('new') };
        const started = performance.now();
        w.Quikan.setChanges(texts);
        best[n] = Math.min(best[n] ?? Infinity, performance.now() - started);
      }
    }
    assert.ok(best[80000] <= 8 * best[20000] + 50, JSON.stringify(best));
  });

  await test('a copy has no marks', async () => {
    const { w } = await freshPage();
    await open(w, 'one\n\ngone\n\ntwo\n', 'one!\n\ntwo\n');
    await open(w, 'one\n\ngone\n\ntwo\n\nend\n', 'one\n\ntwo\n\nend!\n');
    const before = marks(w);
    w.document.dispatchEvent(new w.Event('copy', { bubbles: true }));
    assert.deepStrictEqual(marks(w), []);
    assert.strictEqual(w.document.querySelector('[aria-description]'), null);
    await waitFor(() => marks(w).length > 0, 'the marks to come back');
    assert.deepStrictEqual(marks(w), before);
  });

  await test('marks are not printed', async () => {
    const css = require('fs').readFileSync(path.join(__dirname, '..', 'Web', 'quikan-base.css'), 'utf8');
    const rules = css.match(/@media screen[^{]*\{[^]*?\n\}/g).join('');
    for (const name of ['.quikan-changed', '.quikan-removed-above', '.quikan-removed-below']) {
      assert.ok(rules.includes(name), name);
      assert.strictEqual(css.split(name).length, rules.split(name).length, `${name} is styled outside @media screen`);
    }
  });
};
