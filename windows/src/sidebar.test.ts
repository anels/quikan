// @vitest-environment jsdom
// The outline, the folder tree and recent folders.
import { beforeAll, describe, expect, it } from 'vitest';

import { $, asked, backend, boot, doc, fromPreview, held, press, sent, settle, start, typeIn, until } from './testing/app';

beforeAll(boot);

describe('sidebar trees', () => {
  const tree = () => [...document.querySelectorAll<HTMLElement>('#fileTree .toc-row')];
  const names = () => tree().map((row) => row.querySelector('.toc-title')?.textContent);
  const file = (path: string) => ({ path, name: path.split('/').pop()!, dir: false });
  const describeRow = (row: HTMLElement) => ({
    padding: row.style.paddingLeft,
    chevron: row.querySelector('.toc-chevron')
      ? {
        collapsed: row.querySelector('.toc-chevron')!.classList.contains('collapsed'),
        expanded: row.querySelector('.toc-chevron')!.getAttribute('aria-expanded'),
        label: row.querySelector('.toc-chevron')!.getAttribute('aria-label'),
        svg: row.querySelector('.toc-chevron svg')?.getAttribute('aria-hidden'),
      }
      : null,
    spacer: row.querySelector('.toc-spacer') !== null,
    title: row.querySelector('.toc-title')?.textContent,
    tooltip: row.querySelector<HTMLElement>('.toc-title')?.title,
  });
  const openFolderEvent = (folder: { name: string; id: number }) =>
    (backend.events['workspace-opened'] as unknown as (event: { payload: unknown }) => void)({ payload: folder });

  it('the outline nests headings and folds them', async () => {
    await start('# A');
    fromPreview('headingsExtracted', [
      { level: 1, title: 'A', anchor: 'a' },
      { level: 2, title: 'B', anchor: 'b' },
      { level: 3, title: 'C', anchor: 'c' },
      { level: 1, title: 'D', anchor: 'd' },
    ]);
    const outline = () => [...document.querySelectorAll<HTMLElement>('#toc .toc-row')].map((row) => ({
      padding: row.style.paddingLeft,
      chevron: row.querySelector('.toc-chevron')?.className ?? null,
      svg: row.querySelector('.toc-chevron svg')?.getAttribute('aria-hidden') ?? null,
      spacer: row.querySelector('.toc-spacer') !== null,
      title: row.querySelector<HTMLElement>('.toc-title')!.title,
    }));
    expect(outline()).toEqual([
      { padding: '4px', chevron: 'toc-chevron', svg: 'true', spacer: false, title: 'A' },
      { padding: '16px', chevron: 'toc-chevron', svg: 'true', spacer: false, title: 'B' },
      { padding: '28px', chevron: null, svg: null, spacer: true, title: 'C' },
      { padding: '4px', chevron: null, svg: null, spacer: true, title: 'D' },
    ]);
    document.querySelector<HTMLElement>('#toc .toc-chevron')!.click();
    expect(outline().map((row) => row.title)).toEqual(['A', 'D']);
    expect(outline()[0].chevron).toBe('toc-chevron collapsed');
    document.querySelector<HTMLElement>('#toc .toc-chevron')!.click();
    expect(outline().map((row) => row.title)).toEqual(['A', 'B', 'C', 'D']);
    sent.length = 0;
    document.querySelectorAll<HTMLElement>('#toc .toc-title')[2].click();
    expect(sent).toContainEqual({ call: 'scrollToAnchor', args: ['c', true] });
  });

  /** The row with the focus, and which of its two buttons has it. */
  const focusedButton = () => {
    const button = document.activeElement!;
    return [button.closest('.toc-row')?.querySelector('.toc-title')?.textContent, button.classList[0]];
  };
  const button = (list: string, row: number, kind: string) =>
    document.querySelectorAll(`#${list} .toc-row`)[row].querySelector<HTMLElement>(`.${kind}`)!;
  /** What Enter does in the app. */
  const activate = (target: HTMLElement) => { target.focus(); target.click(); };

  it('the focus stays on its button when the outline is drawn again', async () => {
    await start('# A');
    const headings = [
      { level: 1, title: 'A', anchor: 'a' },
      { level: 2, title: 'B', anchor: 'b' },
      { level: 1, title: 'D', anchor: 'd' },
    ];
    fromPreview('headingsExtracted', headings);
    activate(button('toc', 0, 'toc-chevron'));
    expect(focusedButton()).toEqual(['A', 'toc-chevron']);
    (document.activeElement as HTMLElement).click();
    expect(document.querySelectorAll('#toc .toc-row')).toHaveLength(3);
    expect(focusedButton()).toEqual(['A', 'toc-chevron']);

    // The same text comes again after each render, with what was typed since.
    button('toc', 2, 'toc-title').focus();
    fromPreview('headingsExtracted', [{ level: 1, title: 'New', anchor: 'new' }, ...headings]);
    expect(focusedButton()).toEqual(['D', 'toc-title']);
    // A section without parts has nothing left to fold.
    button('toc', 1, 'toc-chevron').focus();
    fromPreview('headingsExtracted', [headings[0], headings[2]]);
    expect(focusedButton()).toEqual(['A', 'toc-title']);

    for (const id of ['tocFilter', 'open']) {
      $(id).focus();
      fromPreview('headingsExtracted', headings);
      expect(document.activeElement).toBe($(id));
    }
    ($('open') as HTMLElement).blur();
    fromPreview('headingsExtracted', headings);
    expect(document.activeElement).toBe(document.body);
  });

  it('the focus stays on its button when a folder is expanded or collapsed', async () => {
    await start('# A');
    const read = held<unknown>();
    backend.answers.workspace_children = (args) => (args.path === ''
      ? [{ path: 'docs', name: 'docs', dir: true }, { path: 'more', name: 'more', dir: true }] : read.promise);
    backend.answers.workspace_files = () => ({ folder: 43, entries: [] });
    openFolderEvent({ name: 'notes', id: 43 });
    await until(() => tree().length === 2);
    await settle();
    activate(button('fileTree', 1, 'toc-title'));
    expect(focusedButton()).toEqual(['more', 'toc-title']);
    read.resolve([file('more/b.md')]);
    await until(() => tree().length === 3);
    expect(focusedButton()).toEqual(['more', 'toc-title']);
    activate(button('fileTree', 1, 'toc-chevron'));
    expect(names()).toEqual(['docs', 'more']);
    expect(focusedButton()).toEqual(['more', 'toc-chevron']);

    // The reader went elsewhere while the folder was read.
    button('fileTree', 0, 'toc-title').click();
    $('fileFilter').focus();
    await until(() => tree().length === 3);
    expect(document.activeElement).toBe($('fileFilter'));
    $('closeFolder').click();
  });

  it('the folder tree reads folders on expand and opens files by relative path', async () => {
    await start('# A');
    const children: Record<string, unknown> = {
      '': [{ path: 'docs', name: 'docs', dir: true }, { path: 'a.md', name: 'a.md', dir: false }],
      docs: [{ path: 'docs/b.md', name: 'b.md', dir: false }],
    };
    backend.answers.workspace_children = (args) => children[args.path as string];
    backend.answers.workspace_files = () => ({ folder: 5, entries: [] });
    openFolderEvent({ name: 'notes', id: 5 });
    await until(() => tree().length === 2);
    const docsChevron = { collapsed: true, expanded: 'false', label: 'docs', svg: 'true' };
    expect(tree().map(describeRow)).toEqual([
      { padding: '4px', chevron: docsChevron, spacer: false, title: 'docs', tooltip: 'docs' },
      { padding: '4px', chevron: null, spacer: true, title: 'a.md', tooltip: 'a.md' },
    ]);

    tree()[0].querySelector<HTMLElement>('.toc-chevron')!.click();
    await until(() => tree().length === 3);
    expect(backend.calls).toContainEqual({ command: 'workspace_children', args: { path: 'docs' } });
    expect(tree().map(describeRow)).toEqual([
      { padding: '4px', chevron: { ...docsChevron, collapsed: false, expanded: 'true' }, spacer: false, title: 'docs', tooltip: 'docs' },
      { padding: '16px', chevron: null, spacer: true, title: 'b.md', tooltip: 'docs/b.md' },
      { padding: '4px', chevron: null, spacer: true, title: 'a.md', tooltip: 'a.md' },
    ]);

    // A folder's title folds it too, and the first read stays cached.
    tree()[0].querySelector<HTMLElement>('.toc-title')!.click();
    expect(tree()).toHaveLength(2);
    backend.calls.length = 0;
    tree()[0].querySelector<HTMLElement>('.toc-title')!.click();
    expect(tree()).toHaveLength(3);
    expect(asked()).not.toContain('workspace_children');

    tree()[1].querySelector<HTMLElement>('.toc-title')!.click();
    await settle();
    expect(backend.calls).toContainEqual({ command: 'open_workspace_file', args: { path: 'docs/b.md', folder: 5 } });
    $('closeFolder').click();
  });

  it('tells loading, denied, and empty apart', async () => {
    await start('# A');
    const { setFolder } = await import('./folder');
    const { readFolderAgain } = await import('./folderstate');
    const answer = held<unknown>();
    backend.answers.workspace_children = () => answer.promise.then(() => Promise.reject('permission denied'));
    backend.answers.workspace_files = () => null;
    setFolder({ name: 'notes', id: 901 });
    expect($('filesEmpty').textContent).toBe('Searching…');
    answer.resolve(null);
    await until(() => $('filesEmpty').textContent === 'permission denied');
    backend.answers.workspace_children = () => [];
    readFolderAgain();
    await until(() => $('filesEmpty').textContent === 'No Markdown files in this folder');
    setFolder(null);
  });

  it('the folder tree drops reads that a newer folder or expand overtook', async () => {
    await start('# A');
    const roots = [{ path: 'docs', name: 'docs', dir: true }];
    const reads: ReturnType<typeof held<unknown>>[] = [];
    backend.answers.workspace_children = (args) => {
      if (args.path === '') return roots;
      const read = held<unknown>();
      reads.push(read);
      return read.promise;
    };
    openFolderEvent({ name: 'one', id: 11 });
    await until(() => tree().length === 1);
    const chevron = () => tree()[0].querySelector<HTMLElement>('.toc-chevron')!;
    chevron().click();
    chevron().click();
    chevron().click();
    expect(reads).toHaveLength(2);
    // The first read answers last-but-one: it must not write.
    reads[0].resolve([{ path: 'docs/old.md', name: 'old.md', dir: false }]);
    await settle();
    expect(names()).toEqual(['docs']);
    reads[1].resolve([{ path: 'docs/new.md', name: 'new.md', dir: false }]);
    await until(() => tree().length === 2);
    expect(names()).toEqual(['docs', 'new.md']);

    // A read for a folder that was replaced meanwhile is dropped, and so is its error.
    tree()[0].querySelector<HTMLElement>('.toc-title')!.click();
    openFolderEvent({ name: 'two', id: 12 });
    await until(() => tree().length === 1);
    chevron().click();
    openFolderEvent({ name: 'three', id: 13 });
    await until(() => tree().length === 1);
    reads.at(-1)!.resolve(Promise.reject('gone'));
    await settle();
    expect($('banner').hidden).toBe(true);
    expect(tree().map(describeRow)[0].chevron?.expanded).toBe('false');

    // A stale root listing is dropped too.
    const root = held<unknown>();
    backend.answers.workspace_children = () => root.promise;
    openFolderEvent({ name: 'four', id: 14 });
    backend.answers.workspace_children = () => [{ path: 'z.md', name: 'z.md', dir: false }];
    openFolderEvent({ name: 'five', id: 15 });
    await until(() => tree().length === 1);
    root.resolve([{ path: 'stale.md', name: 'stale.md', dir: false }]);
    await settle();
    expect(names()).toEqual(['z.md']);
    $('closeFolder').click();
  });

  it('marks the open file in the tree, however it was opened', async () => {
    const marked = () => [...document.querySelectorAll('#fileTree [aria-current]')].map((title) => title.textContent);
    await start('# A');
    backend.answers.workspace_children = () => [
      { path: 'a.md', name: 'a.md', dir: false }, { path: 'b.md', name: 'b.md', dir: false }];
    backend.answers.workspace_files = () => ({ folder: 40, entries: [] });
    backend.answers.workspace_place = () => 'a.md';
    openFolderEvent({ name: 'notes', id: 40 });
    await until(() => marked().length === 1);
    expect(marked()).toEqual(['a.md']);
    // The next file is opened with a dialog.
    backend.answers.workspace_place = () => 'b.md';
    $('open').click();
    await until(() => marked()[0] === 'b.md');
    expect(marked()).toEqual(['b.md']);
    backend.answers.workspace_place = () => null;
    backend.answers.new_document = () => doc('', '');
    $('new').click();
    await until(() => marked().length === 0);
    $('closeFolder').click();
  });

  it('highlights what the folder search found', async () => {
    await start('# A');
    backend.answers.workspace_search = () => 7;
    openFolderEvent({ name: 'notes', id: 41 });
    typeIn('workspaceSearch', 'headlamp');
    await until(() => asked().includes('workspace_search'));
    await settle();
    (backend.events['workspace-search-batch'] as unknown as (event: { payload: unknown }) => void)(
      { payload: { generation: 7, hits: [{ path: 'a.md', line: 5, text: 'Red headlamp', matches: 1 }] } });
    await until(() => document.querySelector('#searchResults mark') !== null);
    expect(document.querySelector('#searchResults mark')?.textContent).toBe('headlamp');
    expect(document.querySelector('#searchResults .search-text')?.textContent).toBe('Red headlamp');
    // A click opens the file at the line that was found.
    backend.answers.open_workspace_file = () => doc('a.md', '# Found', undefined, 'C:\\notes\\a.md');
    document.querySelector<HTMLElement>('#searchResults .search-hit')!.click();
    await until(() => asked().includes('open_workspace_file'));
    await until(() => sent.some(({ call, args }) => call === 'setContent' && args[0] === '# Found'));
    expect(sent.filter(({ call }) => call === 'setContent').at(-1)?.args).toEqual(['# Found', 5, expect.any(String)]);
    $('closeFolder').click();
  });

  it('searches the folder again after a save, and keeps the results until the new ones are complete', async () => {
    await start('# A');
    type Emit = (event: { payload: unknown }) => void;
    const batch = (generation: number, text: string) =>
      (backend.events['workspace-search-batch'] as unknown as Emit)({ payload: { generation, hits: [{ path: 'a.md', line: 1, text, matches: 1 }] } });
    const done = (generation: number, count: number) =>
      (backend.events['workspace-search-done'] as unknown as Emit)({ payload: { generation, count, truncated: false } });
    const texts = () => [...document.querySelectorAll('#searchResults .search-text')].map((hit) => hit.textContent);
    backend.answers.workspace_search = () => 51;
    openFolderEvent({ name: 'notes', id: 46 });
    const { save } = await import('./documents');
    await save();
    expect(asked(), 'nothing is looked for').not.toContain('workspace_search');
    expect($('searchSaved').hidden).toBe(true);

    typeIn('workspaceSearch', 'lamp');
    await until(() => asked().includes('workspace_search'));
    await settle();
    batch(51, 'old lamp');
    done(51, 1);
    expect(texts()).toEqual(['old lamp']);
    expect($('searchSaved').hidden).toBe(false);
    expect($('searchSaved').textContent).toBe('Saved files only');

    backend.answers.workspace_search = () => 52;
    backend.calls.length = 0;
    await save();
    await settle();
    expect(backend.calls.find(({ command }) => command === 'workspace_search')?.args).toEqual({ query: 'lamp' });
    batch(52, 'new lamp');
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(texts()).toEqual(['old lamp']);
    done(52, 1);
    expect(texts()).toEqual(['new lamp']);

    // A save or a search that fails leaves them too.
    $('banner').hidden = true;
    backend.calls.length = 0;
    backend.answers.save = () => Promise.reject('disk full');
    await save();
    await settle();
    expect(asked()).not.toContain('workspace_search');
    delete backend.answers.save;
    backend.answers.workspace_search = () => Promise.reject('no_folder');
    await save();
    await settle();
    expect(asked()).toContain('workspace_search');
    expect(texts()).toEqual(['new lamp']);
    expect($('banner').textContent).toContain('No folder is open.');

    // What is typed meanwhile is a new search, which starts empty.
    backend.answers.workspace_search = () => 53;
    await save();
    backend.answers.workspace_search = () => 54;
    typeIn('workspaceSearch', 'lamps');
    await until(() => texts().length === 0);
    expect($('searchStatus').textContent).toBe('Searching…');
    // With nothing found yet, a search that fails after a save must not say so for ever.
    backend.answers.workspace_search = () => Promise.reject('no_folder');
    await save();
    await settle();
    expect($('searchStatus').textContent).toBe('No matches');
    $('closeFolder').click();
    expect($('searchSaved').hidden).toBe(true);
  });

  it('a folder search result leaves its query for Find, and marks it in an open find bar', async () => {
    await start('# A');
    backend.answers.workspace_search = () => 61;
    openFolderEvent({ name: 'notes', id: 47 });
    typeIn('workspaceSearch', 'lamp');
    await until(() => asked().includes('workspace_search'));
    await settle();
    (backend.events['workspace-search-batch'] as unknown as (event: { payload: unknown }) => void)(
      { payload: { generation: 61, hits: [{ path: 'a.md', line: 5, text: 'Red lamp', matches: 1 }] } });
    await until(() => document.querySelector('.search-hit') !== null);
    // Typed since, and not looked for yet.
    ($('workspaceSearch') as HTMLInputElement).value = 'lamp post';
    backend.answers.open_workspace_file = () => doc('a.md', '# Found', undefined, 'C:\\notes\\a.md');
    const find = $('find') as HTMLInputElement;
    document.querySelector<HTMLElement>('.search-hit')!.click();
    await until(() => asked().includes('open_workspace_file'));
    await settle();
    expect(find.value).toBe('lamp');
    expect($('findbar').hidden).toBe(true);

    press('f', { ctrlKey: true });
    find.value = 'other';
    sent.length = 0;
    document.querySelector<HTMLElement>('.search-hit')!.click();
    await settle();
    expect(find.value).toBe('lamp');
    expect(sent).toContainEqual({ call: 'search', args: ['lamp', false] });
    $('findClose').click();
    $('closeFolder').click();
  });

  it('counts one match and one file in the singular', async () => {
    await start('# A');
    let generation = 50;
    backend.answers.workspace_search = () => ++generation;
    openFolderEvent({ name: 'notes', id: 42 });
    let truncated = false;
    let matches = 1;
    const summaryOf = async (...paths: string[]) => {
      const before = generation;
      typeIn('workspaceSearch', `lamp ${before}`);
      await until(() => generation > before);
      await settle();
      const hits = paths.map((path, i) => ({ path, line: i + 1, text: 'lamp', matches }));
      const send = (name: string, payload: unknown) =>
        (backend.events[name] as unknown as (event: { payload: unknown }) => void)({ payload });
      send('workspace-search-batch', { generation, hits });
      send('workspace-search-done', { generation, count: hits.length, truncated });
      return $('searchStatus').textContent;
    };
    expect(await summaryOf('a.md')).toBe('1 match in 1 file');
    expect(await summaryOf('a.md', 'a.md')).toBe('2 matches in 1 file');
    expect(await summaryOf('a.md', 'b.md')).toBe('2 matches in 2 files');
    truncated = true;
    expect(await summaryOf('a.md', 'b.md')).toBe('2 matches in 2 files · Showing the first results');
    truncated = false;
    matches = 3;
    expect(await summaryOf('a.md'), 'three on one line').toBe('3 matches in 1 file');
    expect(document.querySelectorAll('#searchResults .search-hit')).toHaveLength(1);
    expect(await summaryOf('a.md', 'b.md')).toBe('6 matches in 2 files');
    $('closeFolder').click();
  });

  it('a search that fails late leaves the newer one alone', async () => {
    await start('# A');
    const reads: ReturnType<typeof held<unknown>>[] = [];
    backend.answers.workspace_search = () => {
      const read = held<unknown>();
      reads.push(read);
      return read.promise;
    };
    openFolderEvent({ name: 'notes', id: 43 });
    typeIn('workspaceSearch', 'first');
    await until(() => reads.length === 1);
    typeIn('workspaceSearch', 'second');
    await until(() => reads.length === 2);
    reads[0].resolve(Promise.reject('no_folder'));
    await settle();
    expect($('searchStatus').textContent).toBe('Searching…');
    expect($('banner').hidden).toBe(true);
    // The search on screen still says when it fails itself.
    reads[1].resolve(Promise.reject('no_folder'));
    await until(() => !$('banner').hidden);
    expect($('searchStatus').textContent).not.toBe('Searching…');
    $('closeFolder').click();
  });

  it('offers to open a folder only while none is open', async () => {
    await start('# A');
    $('closeFolder').click();
    expect($('filesOpen').hidden).toBe(false);
    backend.answers.workspace_open_dialog = () => ({ name: 'notes', id: 30 });
    $('filesOpen').click();
    await until(() => $('folderName').textContent === 'notes');
    expect($('filesOpen').hidden).toBe(true);
    $('closeFolder').click();
    expect($('filesOpen').hidden).toBe(false);
  });

  it('a file saved into the folder appears in the tree and in quick open', async () => {
    await start('# A');
    const children: Record<string, unknown[] | null> = {
      '': [{ path: 'docs', name: 'docs', dir: true }, { path: 'old', name: 'old', dir: true }],
      docs: [file('docs/b.md')],
      old: [file('old/c.md')],
    };
    let files = [file('docs/b.md'), file('old/c.md')];
    backend.answers.workspace_children = (args) => children[args.path as string] ?? Promise.reject('unreadable_folder');
    backend.answers.workspace_files = () => ({ folder: 31, entries: files });
    openFolderEvent({ name: 'notes', id: 31 });
    await until(() => tree().length === 2);
    const click = (index: number) => tree()[index].querySelector<HTMLElement>('.toc-title')!.click();
    click(1);
    await until(() => tree().length === 3);
    click(0);
    await until(() => tree().length === 4);
    click(0);
    expect(names()).toEqual(['docs', 'old', 'c.md']);

    // Another program took one folder away meanwhile, which is no reason to complain now.
    children[''] = [{ path: 'docs', name: 'docs', dir: true }, file('new.md')];
    children.docs = [file('docs/b.md'), file('docs/new.md')];
    children.old = null;
    files = [file('docs/b.md'), file('docs/new.md'), file('new.md')];
    const { saveAs } = await import('./documents');
    backend.answers.save_as = () => null;
    backend.calls.length = 0;
    await saveAs();
    expect(asked(), 'a cancelled dialog saved nothing').toEqual(['save_as']);
    backend.answers.save_as = () => doc('new.md', '# A');
    await saveAs();
    await until(() => names().includes('new.md'));
    expect(names()).toEqual(['docs', 'new.md']);
    expect($('banner').hidden).toBe(true);
    click(0);
    expect(names(), 'a folder read before and collapsed since').toEqual(['docs', 'b.md', 'new.md', 'new.md']);
    const { getFolderFiles } = await import('./folderstate');
    expect(getFolderFiles()).toEqual(files);
    $('closeFolder').click();
  });

  it('reads the folder again when the window comes back, and redraws only what changed', async () => {
    await start('# A');
    let root = [file('a.md')];
    backend.answers.workspace_children = () => root;
    backend.answers.workspace_files = () => ({ folder: 36, entries: root });
    openFolderEvent({ name: 'notes', id: 36 });
    await until(() => tree().length === 1);
    await settle();
    const row = tree()[0];
    const focus = async () => {
      backend.calls.length = 0;
      backend.events['window-focused']();
      await settle();
    };
    await focus();
    expect(asked()).toEqual(expect.arrayContaining(['workspace_children', 'workspace_files']));
    // The click that brings the window back must still find the row it was meant for.
    expect(tree()[0]).toBe(row);

    root = [file('a.md'), file('new.md')];
    await focus();
    expect(names()).toEqual(['a.md', 'new.md']);
    const { getFolderFiles } = await import('./folderstate');
    expect(getFolderFiles()).toEqual(root);

    // A share that is away is no reason to complain at every return.
    $('banner').hidden = true;
    backend.answers.workspace_children = backend.answers.workspace_files = () => Promise.reject('unreadable_folder');
    await focus();
    expect($('banner').hidden).toBe(true);
    expect(names()).toEqual(['a.md', 'new.md']);
    const away = tree()[0];
    await focus();
    expect(tree()[0]).toBe(away);

    // A slow share is not asked again before it answered.
    const slow = held<unknown>();
    backend.answers.workspace_children = () => slow.promise;
    backend.answers.workspace_files = () => slow.promise.then(() => ({ folder: 36, entries: root }));
    await focus();
    await focus();
    expect(asked()).not.toContain('workspace_children');
    expect(asked()).not.toContain('workspace_files');
    slow.resolve(root);
    await settle();
    await focus();
    expect(asked()).toContain('workspace_children');

    // Save As asks for the list while it is read without a word: now a failure is told.
    const walk = held<unknown>();
    backend.answers.workspace_files = () => walk.promise.then(() => Promise.reject('unreadable_folder'));
    await focus();
    const { readFolderAgain } = await import('./folderstate');
    readFolderAgain('saved as');
    walk.resolve(null);
    await settle();
    expect($('banner').hidden).toBe(false);
    $('banner').hidden = true;

    // A folder that is being opened still says why it cannot be.
    const opening = held<unknown>();
    const withFolder = [{ path: 'docs', name: 'docs', dir: true }];
    backend.answers.workspace_children = ({ path }) => path === '' ? withFolder : opening.promise.then(() => Promise.reject('unreadable_folder'));
    await focus();
    tree()[0].querySelector<HTMLElement>('.toc-title')!.click();
    await focus();
    opening.resolve(null);
    await settle();
    expect($('banner').hidden).toBe(false);
    $('closeFolder').click();
    await focus();
    expect(asked()).not.toContain('workspace_children');
  });

  it('a file saved while the folder is still being read is not missed', async () => {
    await start('# A');
    const before = held<unknown>();
    backend.answers.workspace_children = () => before.promise;
    backend.answers.workspace_files = () => before.promise.then(() => ({ folder: 32, entries: [] }));
    openFolderEvent({ name: 'notes', id: 32 });
    backend.answers.save_as = () => doc('new.md', '# A');
    backend.answers.workspace_children = () => [file('new.md')];
    const { saveAs } = await import('./documents');
    await saveAs();
    backend.answers.workspace_files = () => ({ folder: 32, entries: [file('new.md')] });
    before.resolve([]);
    const { getFolderFiles } = await import('./folderstate');
    await until(() => getFolderFiles()?.length === 1);
    expect(getFolderFiles()).toEqual([file('new.md')]);
    expect(names()).toEqual(['new.md']);
    $('closeFolder').click();
  });

  it('the file filter does not say that nothing matches before the files are read', async () => {
    await start('# A');
    backend.answers.workspace_children = () => [file('a.md')];
    const list = held<unknown>();
    backend.answers.workspace_files = () => list.promise;
    openFolderEvent({ name: 'notes', id: 33 });
    await until(() => tree().length === 1);
    typeIn('fileFilter', 'zzz');
    expect($('filesEmpty').hidden).toBe(false);
    expect($('filesEmpty').textContent).toBe('Searching…');
    list.resolve({ folder: 33, entries: [file('a.md')] });
    await until(() => $('filesEmpty').textContent !== 'Searching…');
    expect($('filesEmpty').textContent).toBe('No matching files');

    // The successful tree remains visible while its separate index reports an error.
    backend.answers.workspace_files = () => Promise.reject('no_folder');
    openFolderEvent({ name: 'notes', id: 34 });
    await until(() => tree().length === 1);
    expect($('filesEmpty').hidden).toBe(true);
    typeIn('fileFilter', 'zzz');
    await until(() => $('filesEmpty').textContent === 'No folder is open.');
    expect($('filesEmpty').hidden).toBe(false);
    $('closeFolder').click();
  });

  it('a filtered file shows the folder it is in', async () => {
    await start('# A');
    backend.answers.workspace_children = () => [file('a.md')];
    backend.answers.workspace_files = () => ({ folder: 37, entries: [file('a.md'), file('docs/old/a.md')] });
    openFolderEvent({ name: 'notes', id: 37 });
    await until(() => tree().length === 1);
    typeIn('fileFilter', 'a.md');
    await until(() => tree().length === 2);
    expect(tree().map((row) => row.querySelector('.toc-detail')?.textContent)).toEqual([undefined, 'docs/old']);
    typeIn('fileFilter', '');
    expect(document.querySelector('.toc-detail')).toBeNull();
    $('closeFolder').click();
  });

  it('the file filter draws only the first of many files and says so', async () => {
    await start('# A');
    const entries = Array.from({ length: 1000 }, (_, i) => file(`note-${i}.md`));
    backend.answers.workspace_children = () => [file('a.md')];
    backend.answers.workspace_files = () => ({ folder: 35, entries });
    openFolderEvent({ name: 'notes', id: 35 });
    await until(() => tree().length === 1);
    typeIn('fileFilter', 'note');
    await until(() => tree().length > 1);
    expect(tree()).toHaveLength(200);
    expect($('filesEmpty').hidden).toBe(false);
    expect($('filesEmpty').textContent).toBe('Showing the first results');
    typeIn('fileFilter', 'note-999');
    expect(names()).toEqual(['note-999.md']);
    expect($('filesEmpty').hidden).toBe(true);
    $('closeFolder').click();
  });

  it('recent folders show when no folder is open, by name only', async () => {
    await start('# A');
    backend.answers.workspace_recent = () => [{ id: 4, name: 'notes' }, { id: 7, name: 'blog' }];
    $('closeFolder').click();
    await until(() => $('recentFolders').children.length > 0);
    expect([...$('recentFolders').children].map((child) => [child.className, child.textContent])).toEqual([
      ['recent-title', 'Recent folders'],
      ['recent-folder', 'notes'],
      ['recent-folder', 'blog'],
    ]);
    backend.answers.workspace_open_recent = (args) => ({ name: 'blog', id: 20 + (args.id as number) });
    document.querySelectorAll<HTMLElement>('.recent-folder')[1].click();
    await settle();
    expect(backend.calls).toContainEqual({ command: 'workspace_open_recent', args: { id: 7 } });
    expect($('recentFolders').children).toHaveLength(0);

    backend.answers.workspace_recent = () => [];
    $('closeFolder').click();
    await settle();
    expect($('recentFolders').children).toHaveLength(0);
    backend.answers.workspace_recent = () => Promise.reject('broken');
    $('closeFolder').click();
    await settle();
    expect($('recentFolders').children).toHaveLength(0);
  });

  it('marks a file opened through a linked folder where it was clicked', async () => {
    await start('# A');
    backend.answers.workspace_children = () => [{ path: 'x.md', name: 'x.md', dir: false }];
    backend.answers.workspace_files = () => ({ folder: 103, entries: [] });
    // Rust follows the link and answers with the other path of the file.
    backend.answers.workspace_place = () => 'real/x.md';
    backend.answers.open_workspace_file = () => doc('x.md', '# X', undefined, 'C:\\notes\\real\\x.md');
    openFolderEvent({ name: 'notes', id: 103 });
    await until(() => tree().length === 1);
    document.querySelector<HTMLElement>('#fileTree .toc-title')!.click();
    await until(() => document.querySelector('#fileTree [aria-current]') !== null);
    expect(document.querySelector('#fileTree [aria-current]')?.textContent).toBe('x.md');
    $('closeFolder').click();
  });

  it('a filtered outline keeps the headings above a match, folded or not', async () => {
    await start('# A');
    fromPreview('headingsExtracted', [
      { level: 1, title: 'Kitchen', anchor: 'kitchen' },
      { level: 2, title: 'Notes', anchor: 'notes' },
      { level: 1, title: 'Bedroom', anchor: 'bedroom' },
      { level: 2, title: 'Notes', anchor: 'notes-1' },
      { level: 1, title: 'Garage', anchor: 'garage' },
    ]);
    const rows = () => [...document.querySelectorAll<HTMLElement>('#toc .toc-title')].map((row) => row.title);
    document.querySelector<HTMLElement>('#toc .toc-chevron')!.click();
    typeIn('tocFilter', 'notes');
    expect(rows()).toEqual(['Kitchen', 'Notes', 'Bedroom', 'Notes']);
    document.querySelector<HTMLElement>('#toc .toc-chevron')!.click();
    expect(rows()).toEqual(['Kitchen', 'Bedroom', 'Notes']);
    typeIn('tocFilter', '');
    expect(rows()).toEqual(['Kitchen', 'Bedroom', 'Notes', 'Garage']);
  });

  it('a search typed before a folder is open runs once one is', async () => {
    await start('# A');
    $('closeFolder').click();
    typeIn('workspaceSearch', 'headlamp');
    await until(() => $('searchStatus').textContent !== '');
    expect($('searchOpen').hidden).toBe(false);
    backend.answers.workspace_open_dialog = () => ({ name: 'notes', id: 44 });
    backend.answers.workspace_search = () => 90;
    backend.calls.length = 0;
    $('searchOpen').click();
    await until(() => asked().includes('workspace_search'));
    expect(backend.calls.find(({ command }) => command === 'workspace_search')?.args).toEqual({ query: 'headlamp' });
    expect(($('workspaceSearch') as HTMLInputElement).value).toBe('headlamp');
    expect($('searchOpen').hidden).toBe(true);
    // Another folder in its place is searched for the same text.
    backend.answers.workspace_open_dialog = () => ({ name: 'other', id: 45 });
    backend.calls.length = 0;
    $('openFolder').click();
    await until(() => asked().includes('workspace_search'));
    expect(backend.calls.find(({ command }) => command === 'workspace_search')?.args).toEqual({ query: 'headlamp' });
    $('closeFolder').click();
    expect(($('workspaceSearch') as HTMLInputElement).value).toBe('');
  });
});
