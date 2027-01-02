// @vitest-environment jsdom
// The commands the palette offers, and when.
import { beforeAll, beforeEach, expect, it } from 'vitest';

import { $, asked, backend, boot, key, keyIn, sent, settle, shown, start, typeIn, until } from './testing/app';

beforeAll(boot);
beforeEach(() => start('# A'));

function search(query: string): string[] {
  if ($('paletteOverlay').hidden) key('k', { ctrlKey: true });
  typeIn('paletteInput', query);
  return [...$('paletteList').children].map((row) => row.textContent!);
}
async function run(name: string) {
  expect(search(name)[0]).toContain(name);
  keyIn('paletteInput', 'Enter');
  await settle();
}

it('offers the folder commands while a folder is open, and the other recent folders', async () => {
  const folders = [{ id: 4, name: 'notes' }, { id: 7, name: 'blog' }];
  expect([...search('Close Folder'), ...search('Search in folder')].join()).not.toMatch(/Close Folder|Search in folder/);
  keyIn('paletteInput', 'Escape');
  backend.answers.workspace_recent = () => folders;
  backend.answers.workspace_open_dialog = () => ({ name: 'notes', id: 30 });
  $('openFolder').click();
  await until(() => $('folderName').textContent === 'notes');
  await settle();
  expect(search('Open Recent Folder')).toEqual(['Open Recent Folder: blog']);
  await run('Search in folder');
  expect(document.activeElement).toBe($('workspaceSearch'));

  backend.answers.workspace_open_recent = () => ({ name: 'blog', id: 31 });
  await run('Open Recent Folder: blog');
  expect(backend.calls).toContainEqual({ command: 'workspace_open_recent', args: { id: 7 } });
  await run('Close Folder');
  expect(asked()).toContain('workspace_close');
  expect($('folderHeader').hidden).toBe(true);
  expect(search('Open Recent Folder')).toHaveLength(2);
  keyIn('paletteInput', 'Escape');
});

it('moves between sections and, while the find bar is open, between matches', async () => {
  const calls = () => sent.map(({ call }) => call);
  expect(search('Next Match').join()).not.toContain('Next Match');
  sent.length = 0;
  await run('Next Section');
  await run('Previous Section');
  expect(sent.filter(({ call }) => call === 'scrollHeading').map(({ args }) => args)).toEqual([[1], [-1]]);

  key('f', { ctrlKey: true });
  typeIn('find', 'A');
  await until(() => calls().includes('search'));
  await run('Next Match');
  await run('Previous Match');
  expect(calls()).toEqual(expect.arrayContaining(['searchNext', 'searchPrevious']));
  keyIn('find', 'Escape');
});

it('inserts a link only in an editor that takes text', async () => {
  expect(search('Insert Link').join()).not.toContain('Insert Link');
  keyIn('paletteInput', 'Escape');
  key('e', { ctrlKey: true });
  await run('Insert Link');
  expect(shown()).toBe('[]()# A');
  expect(document.activeElement).toBe(document.querySelector('#editor .cm-content'));
  const { editor } = await import('./panes');
  editor.locked = true;
  expect(search('Insert Link').join()).not.toContain('Insert Link');
  keyIn('paletteInput', 'Escape');
  editor.locked = false;
  key('e', { ctrlKey: true });
});

it('overrides the theme only in this window until Use Settings Theme', async () => {
  const { currentTheme, settings } = await import('./settings');
  settings.theme = 'nord';
  await run('Theme: GitHub Light');
  expect(currentTheme().id).toBe('github-light');
  expect(settings.theme).toBe('nord');
  const { t } = await import('./i18n');
  await run(t('followSystemAppearance'));
  expect(currentTheme().id).toBe('github-light');
  expect(settings.theme).toBe('nord');
  await run(t('useSettingsTheme'));
  expect(currentTheme().id).toBe('nord');
});
