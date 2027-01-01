// @vitest-environment jsdom
// Rename and Move of the open document.
import { beforeAll, describe, expect, it } from 'vitest';

import { $, answerConfirm, asked, backend, boot, doc, edit, held, key, press, settle, shown, start, typeIn, until } from './testing/app';

beforeAll(boot);

const named = (name: string, path = `C:\\docs\\${name}`, id?: number) => doc(name, '# A', id, path);
const open = async () => {
  backend.answers = { open_dialog: () => named('a.md'), last_read: backend.answers.last_read };
  $('open').click();
  await settle();
  if (($('confirm') as HTMLDialogElement).open) answerConfirm('discard');
  await until(() => $('title').textContent!.includes('a.md'));
  backend.calls.length = 0;
};
const dialog = () => $('rename') as HTMLDialogElement;
const submit = (name: string) => {
  typeIn('renameName', name);
  // jsdom does not close a dialog for the button of its form.
  dialog().close('ok');
};

describe('rename and move', () => {
  it('renames to the typed name, keeping unsaved text and the reading place', async () => {
    await open();
    const { id } = await import('./session').then((session) => session.getDoc()!);
    const { saveReadingPosition, readingPosition } = await import('./readingposition');
    saveReadingPosition('C:\\docs\\a.md', 'hash', { anchors: [], ratio: 0.5 });
    edit();
    press('Enter');
    const text = shown();
    backend.answers.rename_document = () => named('b.md', 'C:\\docs\\b.md', id);
    $('menuRename').click();
    expect(dialog().open).toBe(true);
    expect(($('renameName') as HTMLInputElement).value).toBe('a.md');
    submit('b');
    await until(() => $('title').textContent!.includes('b.md'));
    expect(backend.calls).toContainEqual({ command: 'rename_document', args: { id, name: 'b' } });
    expect(shown()).toBe(text);
    expect(asked()).not.toContain('save');
    expect(readingPosition('C:\\docs\\b.md', 'hash')?.ratio).toBe(0.5);
    expect(readingPosition('C:\\docs\\a.md', 'hash')).toBeNull();
  });

  it('asks nothing of Rust when the rename is cancelled', async () => {
    await open();
    $('menuRename').click();
    $('renameCancel').click();
    await settle();
    expect(asked()).not.toContain('rename_document');
  });

  it('says why a name was refused, and keeps the old one', async () => {
    await open();
    backend.answers.rename_document = () => Promise.reject('name_taken');
    $('menuRename').click();
    submit('b.md');
    await until(() => $('banner').textContent!.includes('already exists'));
    expect($('title').textContent).toContain('a.md');
  });

  it('moves the file, and holds back a save meanwhile', async () => {
    await open();
    const { id } = await import('./session').then((session) => session.getDoc()!);
    const moved = held<ReturnType<typeof named>>();
    backend.answers.move_document = () => moved.promise;
    edit();
    press('Enter');
    $('menuMove').click();
    await until(() => asked().includes('move_document'));
    press('s', { ctrlKey: true });
    await settle();
    expect(asked()).not.toContain('save');
    moved.resolve(named('a.md', 'C:\\other\\a.md', id));
    await settle();
    // The dirty text is still there to be saved, now to the new place.
    backend.answers.save = () => null;
    press('s', { ctrlKey: true });
    await until(() => asked().includes('save'));
    expect(backend.calls).toContainEqual({ command: 'move_document', args: { id } });
  });

  it('keeps shortcuts from acting behind the name dialog', async () => {
    await open();
    $('menuRename').click();
    backend.calls.length = 0;
    key('o', { ctrlKey: true });
    key('k', { ctrlKey: true });
    await settle();
    expect(asked()).not.toContain('open_dialog');
    expect($('paletteOverlay').hidden).toBe(true);
    $('renameCancel').click();
  });

  it('gives up the name dialog when another file is opened', async () => {
    await open();
    $('menuRename').click();
    backend.answers.open_pending = () => named('other.md');
    backend.events['open-requested']();
    await until(() => $('title').textContent!.includes('other.md'));
    expect(dialog().open).toBe(false);
    expect(asked()).not.toContain('rename_document');
  });

  it('keeps Back pointing at a renamed file', async () => {
    await open();
    const { getDoc } = await import('./session');
    const { upcoming, recordOpen } = await import('./visits');
    const old = getDoc()!;
    recordOpen(named('other.md'), { anchors: [], ratio: 0 });
    backend.answers.rename_document = () => named('b.md', 'C:\\docs\\b.md', old.id);
    $('menuRename').click();
    submit('b.md');
    await until(() => $('title').textContent!.includes('b.md'));
    expect(upcoming('back')?.path).toBe('C:\\docs\\b.md');
  });

  it('keeps the change marks of a renamed file', async () => {
    localStorage.setItem('trackChanges', '1');
    backend.answers.open_dialog = () => named('a.md');
    await open();
    const { getDoc } = await import('./session');
    const { hasChanges, trackOpened } = await import('./changes');
    backend.answers.last_read = () => '# Before';
    await trackOpened(getDoc());
    expect(hasChanges()).toBe(true);
    const { id } = getDoc()!;
    backend.answers.rename_document = () => named('b.md', 'C:\\docs\\b.md', id);
    $('menuRename').click();
    submit('b.md');
    await until(() => $('title').textContent!.includes('b.md'));
    await settle();
    expect(hasChanges()).toBe(true);
    expect(asked()).not.toContain('mark_read');
    localStorage.removeItem('trackChanges');
  });

  it('is off for a document that has no file', async () => {
    await start('# A');
    backend.answers.new_document = () => doc('', '');
    $('new').click();
    await settle();
    expect(($('menuRename') as HTMLButtonElement).disabled).toBe(true);
    expect(($('menuMove') as HTMLButtonElement).disabled).toBe(true);
  });
});
