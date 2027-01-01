// @vitest-environment jsdom
// The find bar and the editor's search.
import { beforeAll, describe, expect, it } from 'vitest';

import { $, backend, boot, doc, edit, fromPreview, key, keyIn, press, sent, settle, shown, start, typeIn, until } from './testing/app';

beforeAll(boot);

describe('the find bar', () => {
  it('flushes the latest typed source query before replacing', async () => {
    await start('cat dog cat');
    $('edit').click();
    key('h', { ctrlKey: true });
    typeIn('find', 'cat');
    $('findNext').click();
    typeIn('find', 'dog');
    ($('replace') as HTMLInputElement).value = 'fox';
    $('replaceAll').click();
    expect(shown()).toBe('cat fox cat');
    typeIn('find', '');
    $('findClose').click();
  });

  it('never replaces in a hidden editor', async () => {
    await start('# A');
    key('e', { ctrlKey: true }); // editor mode on
    key('h', { ctrlKey: true }); // find and replace, editor is the target
    expect($('replacebar').hidden).toBe(false);

    // An empty query must not fall through to CodeMirror's own search panel.
    keyIn('find', 'Enter');
    expect(document.querySelector('#editor .cm-search')).toBeNull();

    typeIn('find', 'A');
    keyIn('find', 'Enter'); // the editor now holds the query
    ($('replace') as HTMLInputElement).value = 'B';
    key('e', { ctrlKey: true }); // editor mode off retargets the open bar
    expect($('replacebar').hidden).toBe(true);
    // The buttons are only hidden: a click must still leave the text alone.
    $('replaceOne').click();
    $('replaceAll').click();
    expect(shown()).toBe('# A');
    key('Escape');
  });
});

describe('Enter right after typing', () => {
  const type = (query: string) => typeIn('find', query);
  const enter = (init: KeyboardEventInit = {}) => keyIn('find', 'Enter', init);

  it('goes to the first match in the preview, and only then to the next', async () => {
    await start('one one');
    key('f', { ctrlKey: true });
    sent.length = 0;
    type('one');
    enter();
    expect(sent).toEqual([{ call: 'search', args: ['one', true] }]);
    enter();
    expect(sent.at(-1)?.call).toBe('searchNext');
    sent.length = 0;
    type('on');
    enter({ shiftKey: true });
    expect(sent.map(({ call }) => call)).toEqual(['search', 'searchPrevious']);
    key('Escape');
  });

  it('stays on the match under the cursor in the editor', async () => {
    await start('one one');
    edit();
    const { editor } = await import('./panes');
    editor.focus();
    key('f', { ctrlKey: true });
    type('on');
    enter();
    expect(editor.selection).toEqual({ from: 0, to: 2 });
    type('one');
    enter();
    expect(editor.selection).toEqual({ from: 0, to: 3 });
    enter();
    expect(editor.selection).toEqual({ from: 4, to: 7 });
    key('Escape');
  });
});

describe('a search that is open while the document changes', () => {
  const searches = () => sent.filter(({ call }) => ['search', 'clearSearch'].includes(call));
  const find = async (query: string) => {
    key('f', { ctrlKey: true });
    ($('find') as HTMLInputElement).value = query;
    keyIn('find', 'Enter');
    $('findNext').click();
    sent.length = 0;
  };

  // A search sent now would run on the old page and start from the match in view there.
  it('is left to the preview, which counts again after each render', async () => {
    const original = await start('one one');
    await find('one');
    backend.answers.reload = () => doc('a.md', 'one one one', original.id);
    backend.events['document-changed']();
    await until(() => shown() === 'one one one');
    expect(searches()).toEqual([]);
    backend.answers.open_dialog = () => doc('b.md', 'one');
    $('open').click();
    await settle();
    expect(shown()).toBe('one');
    expect(searches()).toEqual([]);
    fromPreview('searchResultsChanged', { current: 1, total: 1 });
    expect($('matches').textContent).toBe('1/1');
    key('Escape');
  });

  it('counts the matches in the source again after a reload', async () => {
    const original = await start('one one');
    edit();
    await find('one');
    backend.answers.reload = () => doc('a.md', 'one one one', original.id);
    backend.events['document-changed']();
    await until(() => $('findSource').textContent!.includes('3'));
    key('Escape');
  });

  it('is sent again when the panes on screen change', async () => {
    await start('one one');
    await find('one');
    edit();
    expect(searches()).toEqual([{ call: 'search', args: ['one', false] }]);
    key('Escape');
  });
});

describe('closing the find bar', () => {
  it('gives the focus back to the pane being read or edited', async () => {
    await start('one');
    const inEditor = () => $('editor').contains(document.activeElement);
    edit();
    // Side by side, it is the pane the search was for.
    const { editor } = await import('./panes');
    $('preview').focus();
    key('f', { ctrlKey: true });
    key('Escape');
    expect(document.activeElement).toBe($('preview'));
    for (const close of [() => key('Escape'), () => $('findClose').click()]) {
      editor.focus();
      key('f', { ctrlKey: true });
      expect(document.activeElement).toBe($('find'));
      close();
      expect(inEditor()).toBe(true);
    }
    key('e', { ctrlKey: true });
    key('f', { ctrlKey: true });
    key('Escape');
    expect(document.activeElement).toBe($('preview'));
    // Closed from elsewhere, it takes nothing.
    key('f', { ctrlKey: true });
    $('open').focus();
    key('Escape');
    expect(document.activeElement).toBe($('open'));
  });
});

describe('editor find keys', () => {
  it.each([['F3', {}], ['g', { ctrlKey: true }], ['g', { ctrlKey: true, shiftKey: true }]])(
    'leaves %s %o to the app, not CodeMirror', async (name, init) => {
      await start('foo foo');
      edit();
      press(name, init);
      expect(document.querySelector('#editor .cm-search')).toBeNull();
    });
});

describe('search as you type in the editor', () => {
  it('stays on the match under the cursor while the query grows', async () => {
    await start('foo foo foo');
    const { editor } = await import('./panes');
    edit();
    expect(['f', 'fo', 'foo'].map((query) => editor.search(query, true).current)).toEqual([1, 1, 1]);
    editor.findNext();
    expect(editor.search('foo', false).current).toBe(2);
  });
});

describe('what the Mac find bar and outline also do', () => {
  const heading = () => document.querySelector('#toc [aria-current]')?.textContent;
  const disabled = (id: string) => ($(id) as HTMLButtonElement).disabled;

  it("names the match's section and lets the outline follow it", async () => {
    await start('# A\n\n## B\n\ncat');
    fromPreview('headingsExtracted', [{ level: 1, title: 'A', anchor: 'a' }, { level: 2, title: 'B', anchor: 'b' }]);
    fromPreview('currentHeadingChanged', 'a');
    key('f', { ctrlKey: true });
    typeIn('find', 'cat');
    await settle();
    keyIn('find', 'Enter');
    fromPreview('searchResultsChanged', { current: 1, total: 1, heading: 'b' });
    expect($('findSection').textContent).toBe('· B');
    expect(heading()).toBe('B');
    key('Escape');
    expect($('findSection').hidden).toBe(true);
    expect(heading()).toBe('A');
  });

  it('keeps the section through an outline redraw and drops it for another document', async () => {
    await start('# A\n\n## B\n\ncat');
    const headings = [{ level: 1, title: 'A', anchor: 'a' }, { level: 2, title: 'B', anchor: 'b' }];
    fromPreview('headingsExtracted', headings);
    fromPreview('currentHeadingChanged', 'a');
    key('f', { ctrlKey: true });
    typeIn('find', 'cat');
    keyIn('find', 'Enter');
    fromPreview('searchResultsChanged', { current: 1, total: 1, heading: 'b' });
    typeIn('tocFilter', 'b');
    expect(heading()).toBe('B');
    typeIn('tocFilter', '');
    fromPreview('searchResultsChanged', { current: 1, total: 1, heading: 'gone' });
    expect($('findSection').hidden).toBe(true);
    expect(heading()).toBe('A');
    fromPreview('searchResultsChanged', { current: 1, total: 1, heading: 'b' });
    await start('## B\n\ndog');
    expect($('findSection').hidden).toBe(true);
    fromPreview('headingsExtracted', headings);
    fromPreview('currentHeadingChanged', 'a');
    expect(heading()).toBe('A');
    key('Escape');
  });

  it('marks no current match in the preview while the editor is the target', async () => {
    await start('one one');
    edit();
    sent.length = 0;
    key('h', { ctrlKey: true });
    typeIn('find', 'one');
    keyIn('find', 'Enter');
    expect(sent.at(-1)).toEqual({ call: 'search', args: ['one', false, { highlightCurrent: false }] });
    fromPreview('headingsExtracted', [{ level: 1, title: 'A', anchor: 'a' }]);
    fromPreview('searchResultsChanged', { current: 0, total: 2, heading: 'a' });
    expect($('findSection').hidden).toBe(true);
    key('Escape');
  });

  it("starts a replace with the editor's selection", async () => {
    await start('one two two');
    edit();
    const { editor } = await import('./panes');
    editor.focus();
    editor.select(8, 11);
    key('h', { ctrlKey: true });
    expect(($('find') as HTMLInputElement).value).toBe('two');
    expect(editor.selection).toEqual({ from: 8, to: 11 });
    key('Escape');
  });

  it('keeps the query unless replace starts from a selected word', async () => {
    await start('one two\n\n   x');
    edit();
    const { editor } = await import('./panes');
    const query = () => ($('find') as HTMLInputElement).value;
    for (const [from, to, shortcut] of [[0, 3, 'f'], [0, 12, 'h'], [9, 12, 'h']] as const) {
      key('f', { ctrlKey: true });
      typeIn('find', 'kept');
      editor.focus();
      editor.select(from, to);
      key(shortcut, { ctrlKey: true });
      expect(query(), `${shortcut} ${from}-${to}`).toBe('kept');
      key('Escape');
    }
  });

  it('disables the preview buttons for no match and for no query, and flushes on a click', async () => {
    await start('cat');
    key('f', { ctrlKey: true });
    typeIn('find', '');
    expect(disabled('findNext')).toBe(true);
    typeIn('find', 'cat');
    sent.length = 0;
    $('findPrev').click();
    expect(sent.map(({ call }) => call)).toEqual(['search', 'searchPrevious']);
    $('findNext').focus();
    fromPreview('searchResultsChanged', { current: 0, total: 0 });
    expect(disabled('findPrev')).toBe(true);
    expect(document.activeElement).toBe($('find'));
    key('Escape');
  });

  it('disables the match and replace buttons when nothing matches', async () => {
    await start('cat');
    edit();
    key('h', { ctrlKey: true });
    typeIn('find', 'zebra');
    keyIn('find', 'Enter');
    for (const id of ['findPrev', 'findNext', 'replaceOne', 'replaceAll']) expect(disabled(id), id).toBe(true);
    // A query still waiting for its search can be moved to.
    typeIn('find', 'cat');
    for (const id of ['findPrev', 'findNext', 'replaceOne', 'replaceAll']) expect(disabled(id), id).toBe(false);
    key('Escape');
  });

  it('offers to find in the document what the outline filter does not', async () => {
    await start('# A\n\nzebra');
    fromPreview('headingsExtracted', [{ level: 1, title: 'A', anchor: 'a' }]);
    expect($('tocFind').hidden).toBe(true);
    fromPreview('headingsExtracted', []);
    expect($('tocFind').hidden).toBe(true);
    fromPreview('headingsExtracted', [{ level: 1, title: 'A', anchor: 'a' }]);
    typeIn('tocFilter', 'zebra');
    expect($('tocFind').hidden).toBe(false);
    // A query left in the bar is not searched for on the way.
    key('f', { ctrlKey: true });
    typeIn('find', 'A');
    keyIn('find', 'Enter');
    key('Escape');
    sent.length = 0;
    $('tocFind').click();
    expect(sent.filter(({ call }) => call === 'search')).toEqual([{ call: 'search', args: ['zebra', true] }]);
    expect(($('find') as HTMLInputElement).value).toBe('zebra');
    expect(($('tocFilter') as HTMLInputElement).value).toBe('');
    expect(sent.at(-1)).toEqual({ call: 'search', args: ['zebra', true] });
    key('Escape');
  });

  it('shows a hidden preview before it finds in the document', async () => {
    await start('# A\n\nzebra');
    fromPreview('headingsExtracted', [{ level: 1, title: 'A', anchor: 'a' }]);
    // A window too narrow to split shows the editor alone.
    const resize = (width: number) => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
      window.dispatchEvent(new Event('resize'));
    };
    const { innerWidth } = window;
    resize(520);
    edit();
    expect($('preview').hidden).toBe(true);
    typeIn('tocFilter', 'zebra');
    $('tocFind').click();
    expect($('preview').hidden).toBe(false);
    expect(sent.at(-1)).toEqual({ call: 'search', args: ['zebra', true] });
    key('Escape');
    resize(innerWidth);
  });
});
