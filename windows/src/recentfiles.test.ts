// @vitest-environment jsdom
// Files opened before, on the welcome page and in the command palette.
import { beforeAll, describe, expect, it } from 'vitest';

import { $, backend, boot, doc, key, keyIn, settle, start, typeIn, until } from './testing/app';

const lists = [
  [{ id: 1, name: 'Night sky.md', folder: 'notes' }, { id: 2, name: 'gone.md', folder: 'old' }],
  [{ id: 1, name: 'Night sky.md', folder: 'notes' }],
];

const welcomeRows = () => [...document.querySelectorAll<HTMLElement>('#welcomeRecent button')];
const rowTexts = () => welcomeRows().map((row) => row.textContent);
let atStart: (string | null)[] = [];
beforeAll(async () => {
  backend.answers.recent_files = () => lists[0];
  await boot();
  await until(() => welcomeRows().length > 0);
  atStart = rowTexts();
});
/** The welcome page as the app starts with these files. */
async function welcome(files: typeof lists[0]) {
  backend.answers.recent_files = () => files;
  const { showWelcomeRecent } = await import('./welcome');
  await showWelcomeRecent();
}

const paletteRows = (query: string) => {
  key('k', { ctrlKey: true });
  typeIn('paletteInput', query);
  return [...$('paletteList').children].map((row) => row.textContent);
};

describe('recent files', () => {
  it('are on the welcome page, and one that is gone leaves it', async () => {
    expect(atStart).toEqual(['Night sky.mdnotes', 'gone.mdold']);
    await welcome(lists[0]);
    backend.answers.open_recent_file = () => Promise.reject('not found');
    backend.answers.recent_files = () => lists[1];
    welcomeRows()[1].click();
    await until(() => welcomeRows().length === 1);
    expect(backend.calls).toContainEqual({ command: 'open_recent_file', args: { id: 2 } });
    expect($('banner').textContent).toContain('not found');
    expect(rowTexts()).toEqual(['Night sky.mdnotes']);
  });

  it('open from the welcome page', async () => {
    await start('# A');
    await welcome(lists[1]);
    backend.answers.open_recent_file = () => doc('Night sky.md', '# Night');
    welcomeRows()[0].click();
    await until(() => $('title').textContent === 'Night sky.md');
  });

  it('are in the command palette, as they are after the last open', async () => {
    await start('# A');
    backend.answers.recent_files = () => [{ id: 3, name: 'a.md', folder: 'notes' }, ...lists[1]];
    backend.answers.open_dialog = () => doc('a.md', '# A');
    $('open').click();
    await settle();
    expect(paletteRows('open recent:')).toEqual(['Open Recent: a.mdnotes', 'Open Recent: Night sky.mdnotes']);
    backend.answers.open_recent_file = () => doc('Night sky.md', '# Night');
    ($('paletteList').children[1] as HTMLElement).click();
    await until(() => $('title').textContent === 'Night sky.md');
    expect(backend.calls).toContainEqual({ command: 'open_recent_file', args: { id: 1 } });
  });

  it('can be cleared from the palette', async () => {
    await start('# A');
    await welcome(lists[0]);
    backend.answers.clear_recent_files = () => { backend.answers.recent_files = () => []; };
    paletteRows('clear recent');
    ($('paletteList').children[0] as HTMLElement).click();
    await until(() => $('welcomeRecent').hidden === true);
    expect(paletteRows('recent file')).toEqual(['No matching commands']);
    keyIn('paletteInput', 'Escape');
  });

  it('one that is gone leaves the palette too, so the next pick opens what it names', async () => {
    await start('# A');
    let list = ['a.md', 'gone.md', 'b.md', 'c.md'].map((name, id) => ({ id, name, folder: 'notes' }));
    backend.answers.recent_files = () => list;
    backend.answers.open_dialog = () => doc('a.md', '# A');
    $('open').click();
    await settle();
    // As in Rust: the file that is gone is dropped, which moves the ones after it.
    backend.answers.open_recent_file = ({ id }) => {
      const { name } = list.find((file) => file.id === id)!;
      if (name !== 'gone.md') return doc(name, '# ' + name);
      list = list.filter((file) => file.name !== name);
      return Promise.reject('not found');
    };
    paletteRows('gone.md');
    ($('paletteList').children[0] as HTMLElement).click();
    await settle();
    expect(paletteRows('recentb.md')).toEqual(['Open Recent: b.mdnotes']);
    ($('paletteList').children[0] as HTMLElement).click();
    await settle();
    expect($('title').textContent).toBe('b.md');
  });

  it('are found in the palette whichever small sigma ends the word', async () => {
    backend.answers.recent_files = () => [{ id: 4, name: 'ΟΔΟΣ.md', folder: 'notes' }];
    backend.answers.open_dialog = () => doc('a.md', '# A');
    $('open').click();
    await settle();
    expect(paletteRows('οδος')).toEqual(['Open Recent: ΟΔΟΣ.mdnotes']);
  });
});
