// @vitest-environment jsdom
// What opens in a window of its own, and the unsaved copy such a window shows.
import { beforeAll, describe, expect, it } from 'vitest';

import { $, answerConfirm, asked, backend, boot, doc, edit, press, settle, shown, start, typeIn, until } from './testing/app';

beforeAll(boot);

const openFolder = async () => {
  await start('# A');
  const { setFolder } = await import('./folder');
  const entries = [{ path: 'b.md', name: 'b.md', dir: false }];
  backend.answers.workspace_children = () => entries;
  backend.answers.workspace_files = () => ({ folder: 5, entries });
  setFolder({ name: 'notes', id: 5 });
  await until(() => $('fileTree').querySelector('.toc-title') !== null);
  backend.calls.length = 0;
};
const inWindow = { command: 'open_workspace_window', args: { path: 'b.md', folder: 5 } };
const ctrlClick = (element: Element) =>
  element.dispatchEvent(new MouseEvent('click', { ctrlKey: true, bubbles: true }));

describe('a file of the folder in a new window', () => {
  it('by Ctrl and a click in the tree', async () => {
    await openFolder();
    ctrlClick($('fileTree').querySelector('.toc-title')!);
    await settle();
    expect(backend.calls).toContainEqual(inWindow);
    expect(asked()).not.toContain('open_workspace_file');
  });

  it('by Ctrl with Enter or a click in Quick Open', async () => {
    await openFolder();
    const { openQuickOpen } = await import('./quickopen');
    openQuickOpen();
    await until(() => $('quickOpenList').textContent!.includes('b.md'));
    $('quickOpenInput').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    openQuickOpen();
    ctrlClick($('quickOpenList').querySelector('.palette-item')!);
    await settle();
    expect(backend.calls.filter(({ command }) => command === 'open_workspace_window')).toEqual([inWindow, inWindow]);
    expect(asked()).not.toContain('open_workspace_file');
  });

  it('by Ctrl and a click on a search result', async () => {
    await openFolder();
    backend.answers.workspace_search = () => 1;
    typeIn('workspaceSearch', 'alpha');
    await until(() => asked().includes('workspace_search'));
    (backend.events['workspace-search-batch'] as unknown as (event: { payload: unknown }) => void)(
      { payload: { generation: 1, hits: [{ path: 'b.md', line: 1, text: 'alpha', matches: 1 }] } });
    await until(() => $('searchResults').querySelector('.search-hit') !== null);
    ctrlClick($('searchResults').querySelector('.search-hit')!);
    await settle();
    expect(backend.calls).toContainEqual(inWindow);
    expect(asked()).not.toContain('open_workspace_file');
  });
});

describe('Duplicate', () => {
  it.each([
    ['a.md', 'a copy.md'],
    ['v1.2.txt', 'v1.2 copy.txt'],
    ['', 'Untitled copy.md'],
  ])('asks for a window with a copy of %j', async (name, copy) => {
    await start('# A');
    backend.answers.new_document = () => doc(name, '# A');
    backend.answers.open_dialog = () => doc(name, '# A');
    $('open').click();
    await settle();
    backend.calls.length = 0;
    $('menuDuplicate').click();
    await settle();
    expect(backend.calls).toContainEqual({
      command: 'duplicate_window', args: { id: expect.any(Number), text: '# A', name: copy },
    });
  });

  it('takes the edits not yet saved with it', async () => {
    await start('# A');
    edit();
    press('Enter');
    backend.calls.length = 0;
    $('menuDuplicate').click();
    await settle();
    const { text } = backend.calls.find(({ command }) => command === 'duplicate_window')!.args as { text: string };
    expect(text).toBe(shown());
    expect(text).not.toBe('# A');
  });

  it('shows the copy as unsaved, and saves it under the suggested name', async () => {
    await start('# A');
    backend.answers.open_dialog = () => ({ ...doc('', '# Copied'), copy: 'a copy.md' });
    $('open').click();
    await settle();
    if (($('confirm') as HTMLDialogElement).open) answerConfirm('discard');
    await until(() => $('title').textContent!.startsWith('a copy.md •'));
    backend.calls.length = 0;
    press('s', { ctrlKey: true });
    await until(() => asked().includes('save_as'));
    expect(backend.calls.find(({ command }) => command === 'save_as')!.args)
      .toMatchObject({ text: '# Copied', suggested: 'a copy.md' });
  });
});

describe('closing a copy', () => {
  const showCopy = async () => {
    await start('# A');
    backend.answers.open_dialog = () => ({ ...doc('', '# Copied'), copy: 'a copy.md' });
    $('open').click();
    await settle();
    if (($('confirm') as HTMLDialogElement).open) answerConfirm('discard');
    await until(() => $('title').textContent!.startsWith('a copy.md •'));
    backend.calls.length = 0;
  };

  it('asks, though nothing was typed in it', async () => {
    await showCopy();
    backend.events['close-requested']();
    await until(() => ($('confirm') as HTMLDialogElement).open);
    expect(asked()).not.toContain('close_window');
    answerConfirm('cancel');
    await settle();
  });

  it('stays unsaved when typing is undone', async () => {
    await showCopy();
    edit();
    press('Enter');
    press('z', { ctrlKey: true });
    await settle();
    expect($('title').textContent).toContain('a copy.md •');
  });
});
