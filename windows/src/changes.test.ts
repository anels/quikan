// @vitest-environment jsdom
// What changed since the last read: which texts the preview compares, and when a file counts as read.
import { beforeAll, beforeEach, expect, it } from 'vitest';

import { $, answerConfirm, asked, backend, boot, doc, edit, fromPreview, held, key, press, sent, settle } from './testing/app';

/** The texts Rust keeps, by path, and the file behind each id. */
const kept = new Map<string, string>();
const paths = new Map<number, string>();
const file = (name: string, text: string, id?: number) => {
  const made = doc(name, text, id, 'C:\\docs\\' + name);
  paths.set(made.id, made.path!);
  return made;
};

const compared = () => sent.filter(({ call }) => call === 'setChanges').map(({ args }) => args[0] as { id: number; before: string; after: string } | null);
const texts = () => { const last = compared().at(-1); return last && [last.before, last.after]; };
const seen = (id = compared().at(-1)!.id) => { fromPreview('changesSeen', { id }); return settle(); };
const keptText = (name: string) => kept.get('C:\\docs\\' + name);

async function open(next: ReturnType<typeof doc>) {
  backend.answers.open_dialog = () => next;
  $('open').click();
  await settle();
  fromPreview('renderComplete');
  return next;
}
/** Another program writes the open file. */
async function rewrite(open: ReturnType<typeof doc>, text: string) {
  backend.answers.reload = () => ({ ...open, text });
  backend.events['document-changed']();
  await settle();
}
/** Puts an empty line at the top. */
const type = () => { edit(); press('Enter'); };
/** The command with this name in the palette. */
const command = async (name: string) => (await import('./commands')).commands.find(({ title }) => title === name)!;
const save = async () => { key('s', { ctrlKey: true }); await settle(); };

beforeAll(boot);
beforeEach(async () => {
  localStorage.removeItem('trackChanges');
  kept.clear();
  backend.answers = {
    new_document: () => doc('', ''),
    last_read: ({ id }) => kept.get(paths.get(id as number) ?? '') ?? null,
    mark_read: ({ id, text }) => { const path = paths.get(id as number); if (path) kept.set(path, text as string); },
    forget_last_read: () => kept.clear(),
  };
  $('new').click();
  await settle();
  if (($('confirm') as HTMLDialogElement).open) { answerConfirm('discard'); await settle(); }
  backend.calls.length = 0;
  sent.length = 0;
});

it('clears old marks when tracking resumes after another window forgot the file', async () => {
  kept.set('C:\\docs\\a.md', 'before');
  await open(file('a.md', 'after'));
  expect(texts()).toEqual(['before', 'after']);
  kept.clear();
  const { applyTrackChanges, hasChanges } = await import('./changes');
  applyTrackChanges();
  expect(compared().at(-1)).toBeNull();
  await settle();
  expect(hasChanges()).toBe(false);
  expect(compared().at(-1)).toBeNull();
});

it('a file opened for the first time has nothing to mark and counts as read', async () => {
  await open(file('a.md', 'one'));
  expect(compared()).toEqual([]);
  expect(keptText('a.md')).toBe('one');
});

it('a file that changed is compared with the text last read, after it is drawn', async () => {
  kept.set('C:\\docs\\a.md', 'one');
  await open(file('a.md', 'two'));
  expect(texts()).toEqual(['one', 'two']);
  const names = sent.map(({ call }) => call);
  expect(names.lastIndexOf('setChanges')).toBeGreaterThan(names.lastIndexOf('setContent'));
  expect(keptText('a.md'), 'not seen yet').toBe('one');
  await seen();
  expect(keptText('a.md')).toBe('two');
  expect(compared().length, 'the marks stay').toBe(1);
});

it('a file that did not change is kept as read just now', async () => {
  kept.set('C:\\docs\\a.md', 'one');
  await open(file('a.md', 'one'));
  expect(compared()).toEqual([]);
  expect(backend.calls.filter(({ command }) => command === 'mark_read').length).toBe(1);
});

it('a change to the open file is compared with the same text, seen or not', async () => {
  const a = await open(file('a.md', 'one'));
  await rewrite(a, 'two');
  expect(texts()).toEqual(['one', 'two']);
  const first = compared().at(-1)!.id;
  await rewrite(a, 'three');
  expect(texts()).toEqual(['one', 'three']);
  await seen(first);
  expect(keptText('a.md'), 'an answer about older text').toBe('one');
  await seen();
  expect(keptText('a.md')).toBe('three');
});

it('a change that is taken back leaves nothing to see', async () => {
  const a = await open(file('a.md', 'one'));
  await rewrite(a, 'two');
  await rewrite(a, 'one');
  expect(texts()).toBeNull();
  type();
  await save();
  expect(keptText('a.md')).toBe('\none');
});

it('what is saved here is read, unless changes wait to be seen', async () => {
  const a = await open(file('a.md', 'one'));
  type();
  await save();
  expect(keptText('a.md')).toBe('\none');
  await rewrite(a, '\none, and theirs');
  expect(texts(), 'only theirs is new').toEqual(['\none', '\none, and theirs']);
  const next = await command('nextChange');
  expect(next.listed!()).toBe(true);
  type();
  await save();
  expect(backend.calls.at(-1)!.command, 'saved, but not read').toBe('set_unsaved');
  expect(keptText('a.md')).toBe('\none');
  await seen();
  type();
  await save();
  expect(keptText('a.md')).toBe('\n\n\none, and theirs');
  expect(next.listed!(), 'the marks are still there').toBe(true);
});

it('Save As starts a file of its own', async () => {
  kept.set('C:\\docs\\a.md', 'one');
  await open(file('a.md', 'two'));
  const { id } = compared().at(-1)!;
  backend.answers.save_as = () => file('b.md', 'two');
  key('S', { ctrlKey: true, shiftKey: true });
  await settle();
  expect(keptText('b.md')).toBe('two');
  expect(texts(), 'the marks belong to a.md').toBeNull();
  expect((await command('nextChange')).listed!()).toBe(false);
  await seen(id);
  expect(keptText('a.md')).toBe('one');
});

it('Save As over the open file goes on with it', async () => {
  const a = await open(file('a.md', 'one'));
  type();
  const again = { ...file('a.md', '\none'), baseUrl: a.baseUrl };
  backend.answers.save_as = () => again;
  key('S', { ctrlKey: true, shiftKey: true });
  await settle();
  expect(keptText('a.md')).toBe('\none');
  await rewrite(again, 'theirs');
  expect(texts()).toEqual(['\none', 'theirs']);
});

it('F7 shows the page that a narrow window hides behind the editor, where nothing counts as seen', async () => {
  const width = window.innerWidth;
  const resize = (value: number) => { window.innerWidth = value; window.dispatchEvent(new Event('resize')); };
  const inSight = () => sent.filter(({ call }) => call === 'setInSight').at(-1)?.args[0];
  kept.set('C:\\docs\\a.md', 'one');
  await open(file('a.md', 'two'));
  edit();
  resize(600);
  expect(inSight()).toBe(false);
  fromPreview('ready');
  expect(inSight(), 'a page that starts over is told').toBe(false);
  key('F7');
  expect($('preview').hidden).toBe(false);
  expect(inSight()).toBe(true);
  resize(width);
});

it('Mark as Read clears the marks, and F7 goes through them', async () => {
  kept.set('C:\\docs\\a.md', 'one');
  await open(file('a.md', 'two'));
  key('F7');
  key('F7', { shiftKey: true });
  expect(sent.slice(-2).map(({ call }) => call)).toEqual(['nextChange', 'previousChange']);
  const markRead = await command('markRead');
  expect(markRead.listed!()).toBe(true);
  markRead.run();
  await settle();
  expect(texts()).toBeNull();
  expect(keptText('a.md')).toBe('two');
  expect(markRead.listed!()).toBe(false);
});

it('an answer that comes after another document was opened is dropped', async () => {
  const late = held<string>();
  const answer = backend.answers.last_read;
  backend.answers.last_read = () => late.promise;
  await open(file('a.md', 'two'));
  backend.answers.last_read = answer;
  $('new').click();
  await settle();
  late.resolve('one');
  await settle();
  expect(compared()).toEqual([]);
  expect(kept.size).toBe(0);
});

it('a save before the text last read arrives does not replace it', async () => {
  kept.set('C:\\docs\\a.md', 'one');
  const late = held<string>();
  backend.answers.last_read = () => late.promise;
  await open(file('a.md', 'two'));
  type();
  await save();
  late.resolve('one');
  await settle();
  expect(texts()).toEqual(['one', '\ntwo']);
  expect(keptText('a.md')).toBe('one');
});

it('a preview that starts over after a save gets the marks it had', async () => {
  kept.set('C:\\docs\\a.md', 'one');
  await open(file('a.md', 'two'));
  await seen();
  type();
  await save();
  fromPreview('ready');
  expect(texts()).toEqual(['one', 'two']);
  expect((await command('nextChange')).listed!()).toBe(true);
});

it('F7 without marks leaves the editor open', async () => {
  const width = window.innerWidth;
  await open(file('a.md', 'one'));
  edit();
  window.innerWidth = 600;
  window.dispatchEvent(new Event('resize'));
  key('F7');
  expect($('preview').hidden).toBe(true);
  window.innerWidth = width;
  window.dispatchEvent(new Event('resize'));
});

it('the window closes only after the saved text is kept as read', async () => {
  const writing = held<null>();
  await open(file('a.md', 'one'));
  type();
  backend.answers.mark_read = () => writing.promise;
  backend.events['close-requested']();
  answerConfirm('save');
  await settle();
  expect(asked()).toContain('mark_read');
  expect(asked()).not.toContain('close_window');
  writing.resolve(null);
  await settle();
  expect(asked()).toContain('close_window');
});

it('a text last read that cannot be read is left alone', async () => {
  backend.answers.last_read = () => { throw new Error('in use'); };
  await open(file('a.md', 'two'));
  expect(compared()).toEqual([]);
  type();
  await save();
  expect(asked()).not.toContain('mark_read');
});

it('commands wait for each other, so that an older text never lands last', async () => {
  const first = held<null>();
  await open(file('a.md', 'one'));
  backend.answers.mark_read = () => first.promise;
  type();
  await save();
  backend.calls.length = 0;
  ($('setTrackChanges') as HTMLInputElement).checked = false;
  $('setTrackChanges').dispatchEvent(new Event('change'));
  await settle();
  expect(asked()).not.toContain('forget_last_read');
  first.resolve(null);
  await settle();
  expect(asked()).toContain('forget_last_read');
});

it('a setting turned off elsewhere, or while a text is on its way, keeps nothing', async () => {
  const a = await open(file('a.md', 'one'));
  // Another window of the app shares the settings and the texts.
  localStorage.setItem('trackChanges', '0');
  kept.clear();
  type();
  await save();
  await rewrite(a, 'two');
  await seen();
  expect(kept.size).toBe(0);

  localStorage.removeItem('trackChanges');
  const late = held<null>();
  backend.answers.last_read = () => late.promise;
  await open(file('b.md', 'x'));
  localStorage.setItem('trackChanges', '0');
  late.resolve(null);
  await settle();
  expect(kept.size).toBe(0);
});

it('a preview that starts over gets the marks back', async () => {
  kept.set('C:\\docs\\a.md', 'one');
  await open(file('a.md', 'two'));
  sent.length = 0;
  fromPreview('ready');
  expect(texts()).toEqual(['one', 'two']);
  const names = sent.map(({ call }) => call);
  expect(names.lastIndexOf('setChanges')).toBeGreaterThan(names.lastIndexOf('setContent'));
});

it('turned off, it keeps nothing and forgets what it had', async () => {
  kept.set('C:\\docs\\a.md', 'one');
  await open(file('a.md', 'two'));
  const control = $('setTrackChanges') as HTMLInputElement;
  const turn = async (on: boolean) => { control.checked = on; control.dispatchEvent(new Event('change')); await settle(); };
  await turn(false);
  expect(kept.size).toBe(0);
  expect(texts()).toBeNull();
  await open(file('b.md', 'x'));
  type();
  await save();
  expect(kept.size).toBe(0);
  await turn(true);
  expect(keptText('b.md')).toBe('\nx');
});
