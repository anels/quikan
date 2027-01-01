// @vitest-environment jsdom
// Back and forward, through documents and through places in one document.
import { beforeAll, beforeEach, expect, it } from 'vitest';

import { $, answerConfirm, asked, backend, boot, doc, edit, fromPreview, held, key, lastId, press, sent, settle, shown } from './testing/app';

type Made = ReturnType<typeof doc>;
const file = (name: string, text = '# ' + name): Made => doc(name, text, undefined, 'C:\\docs\\' + name);

/** The files by the id Rust gave them, as `Session::visited` keeps them. */
const files = new Map<number, Made>();
const place = (ratio: number) => ({ anchors: [{ key: 'k', at: 3, nth: 0, ratio }], ratio });
const calls = (name: string) => sent.filter(({ call }) => call === name).map(({ args }) => args);
const last = (name: string) => calls(name).at(-1)?.[0] as Record<string, unknown> | undefined;
const visited = () => backend.calls.filter(({ command }) => command === 'open_visited').map(({ args }) => args.id);

async function open(next: ReturnType<typeof doc>) {
  if (next.path) files.set(next.id, next);
  backend.answers.open_dialog = () => next;
  $('open').click();
  await settle();
  fromPreview('renderComplete');
  return next;
}
/** The page answers the last question about its place. */
const reading = (ratio: number) => fromPreview('placeCaptured', { id: last('capturePlace') as unknown, ...place(ratio) });
const jumpFrom = ({ baseUrl }: { baseUrl: string }, ratio: number) => fromPreview('jumped', { base: baseUrl, ...place(ratio) });
const back = async () => { key('ArrowLeft', { altKey: true }); await settle(); fromPreview('renderComplete'); };
const forward = async () => { key('ArrowRight', { altKey: true }); await settle(); fromPreview('renderComplete'); };
const title = () => $('title').textContent;

beforeAll(boot);
beforeEach(async () => {
  localStorage.removeItem('readingPositions');
  files.clear();
  backend.answers = {
    // The same file gets a new id each time it takes another one's place.
    open_visited: ({ id }) => {
      const again = { ...files.get(id as number)!, id: doc('', '').id };
      files.set(again.id, again);
      return again;
    },
    new_document: () => doc('', ''),
  };
  // An untitled document cannot be returned to, so each test starts with no visits.
  $('new').click();
  await settle();
  if (($('confirm') as HTMLDialogElement).open) { answerConfirm('discard'); await settle(); }
  const { dropFile, upcoming } = await import('./visits');
  for (let visit = upcoming('back'); visit; visit = upcoming('back')) dropFile(visit);
  backend.calls.length = 0;
  sent.length = 0;
});

it('returns to the last document at the place it was left', async () => {
  const a = await open(file('a.md'));
  const b = await open(file('b.md'));
  reading(0.4);
  await back();
  expect(visited()).toEqual([a.id]);
  expect(title()).toBe('a.md');
  expect(last('restoreReadingPosition')).toMatchObject({ trusted: true, ratio: 0.4 });

  reading(0.7);
  await forward();
  expect(visited()).toEqual([a.id, b.id]);
  expect(title()).toBe('b.md');
  expect(last('restoreReadingPosition')).toMatchObject({ ratio: 0.7 });
});

it('asks for the place before the page is given to the next document', async () => {
  await open(file('a.md'));
  sent.length = 0;
  await open(file('b.md'));
  const order = sent.map(({ call }) => call);
  expect(order.indexOf('capturePlace')).toBeGreaterThan(-1);
  expect(order.indexOf('capturePlace')).toBeLessThan(order.indexOf('newDocument'));
});

it('keeps two places in one file apart', async () => {
  const a = await open(file('a.md'));
  await open(file('b.md'));
  reading(0.2);
  await open({ ...a, id: doc('', '').id });
  await open(file('c.md'));
  reading(0.8);
  await back();
  expect(last('restoreReadingPosition')).toMatchObject({ ratio: 0.8 });
  await back();
  expect(title()).toBe('b.md');
  await back();
  expect(title()).toBe('a.md');
  expect(last('restoreReadingPosition')).toMatchObject({ ratio: 0.2 });
});

it('uses the last saved place when the page does not answer', async () => {
  const a = await open(file('a.md'));
  fromPreview('readingPositionSaved', { base: a.baseUrl, ...place(0.3) });
  await open(file('b.md'));
  await back();
  expect(last('restoreReadingPosition')).toMatchObject({ ratio: 0.3 });
});

it('keeps two places in one file apart when the page does not answer', async () => {
  const a = await open(file('a.md'));
  fromPreview('readingPositionSaved', { base: a.baseUrl, ...place(0.3) });
  await open(file('b.md'));
  const again = await open({ ...a, id: doc('', '').id });
  fromPreview('readingPositionSaved', { base: again.baseUrl, ...place(0.8) });
  await open(file('c.md'));
  for (const name of ['a.md', 'b.md', 'a.md']) {
    await back();
    expect(title()).toBe(name);
  }
  expect(last('restoreReadingPosition')).toMatchObject({ ratio: 0.3 });
});

it('keeps the last hundred places', async () => {
  const a = await open(file('a.md'));
  for (let i = 1; i <= 101; i++) jumpFrom(a, i / 1000);
  for (let i = 0; i < 101; i++) await back();
  expect(calls('returnToPlace')).toHaveLength(100);
  expect(last('returnToPlace'), 'the oldest one is gone').toMatchObject({ ratio: 0.002 });
});

it('goes back from a jump to a heading without opening the file again', async () => {
  const a = await open(file('a.md'));
  fromPreview('headingsExtracted', [{ level: 1, title: 'Far', anchor: 'far' }]);
  document.querySelector<HTMLElement>('#toc .toc-title')!.click();
  expect(calls('scrollToAnchor').at(-1), 'the page is asked to report it').toEqual(['far', true]);
  jumpFrom(a, 0.5);
  await back();
  expect(last('returnToPlace')).toMatchObject({ trusted: true, ratio: 0.5 });
  expect(visited()).toEqual([]);

  reading(0.9);
  await forward();
  expect(last('returnToPlace')).toMatchObject({ ratio: 0.9 });
});

it('goes back from a link inside the page, and only for the page on screen', async () => {
  const a = await open(file('a.md'));
  jumpFrom({ baseUrl: 'quikan-local://localhost/other/' }, 0.1);
  await back();
  expect(calls('returnToPlace')).toEqual([]);

  jumpFrom(a, 0.6);
  await back();
  expect(last('returnToPlace')).toMatchObject({ ratio: 0.6 });
});

it('asks the page to report a link that names the open file', async () => {
  await open(file('a.md'));
  backend.answers.follow_link = () => ({ kind: 'here', anchor: 'far' });
  fromPreview('linkClicked', 'a.md#far');
  await settle();
  expect(calls('scrollToAnchor')).toEqual([['far', true]]);
});

it('returns to the top of a document left at its top', async () => {
  await open(file('a.md'));
  await open(file('b.md'));
  fromPreview('placeCaptured', { id: last('capturePlace') as unknown, anchors: [], ratio: 0 });
  sent.length = 0;
  await back();
  expect(title()).toBe('a.md');
  // The page would go to its first heading instead.
  expect(calls('restoreReadingPosition')).toEqual([]);
});

it('keeps the place of a document left again before it is drawn', async () => {
  await open(file('a.md'));
  await open(file('b.md'));
  reading(0.2);
  await open(file('c.md'));
  reading(0.7);
  const captures = () => calls('capturePlace').length;
  key('ArrowLeft', { altKey: true });
  await settle();
  const before = captures();
  key('ArrowLeft', { altKey: true });
  await settle();
  expect(title()).toBe('a.md');
  expect(captures(), 'the page is still at its top').toBe(before);
  fromPreview('renderComplete');
  await forward();
  expect(title()).toBe('b.md');
  expect(last('restoreReadingPosition')).toMatchObject({ ratio: 0.7 });
});

it('takes a second step inside a document that is not drawn yet', async () => {
  const a = await open(file('a.md'));
  jumpFrom(a, 0.1);
  await open(file('b.md'));
  reading(0.9);
  key('ArrowLeft', { altKey: true });
  await settle();
  key('ArrowLeft', { altKey: true });
  await settle();
  expect(last('returnToPlace')).toMatchObject({ ratio: 0.1 });
  const revision = calls('setContent').at(-1)?.[2];
  expect(revision).toEqual(expect.any(String));
  sent.length = 0;
  fromPreview('renderComplete', { revision });
  expect(sent, 'the first step must not take the reader away again').toEqual([]);
  await forward();
  expect(last('returnToPlace')).toMatchObject({ ratio: 0.9 });
});

it('finds an unchanged block again after an edit', async () => {
  const a = await open(file('a.md', 'one'));
  jumpFrom(a, 0.5);
  edit();
  press('Enter');
  await back();
  expect(last('returnToPlace')).toMatchObject({ trusted: true, anchors: [{ key: 'k' }] });
});

it('returns to the top while the preview is loading again', async () => {
  const a = await open(file('a.md'));
  fromPreview('jumped', { base: a.baseUrl, anchors: [], ratio: 0 });
  backend.events['preview-crashed']();
  sent.length = 0;
  await back();
  fromPreview('ready');
  fromPreview('renderComplete');
  // The page would go to its first heading instead.
  expect(calls('restoreReadingPosition')).toEqual([]);
});

it('keeps the place of a visit when the preview crashes before it is drawn', async () => {
  const a = await open(file('a.md'));
  fromPreview('readingPositionSaved', { base: a.baseUrl, ...place(0.8) });
  await open(file('b.md'));
  reading(0.2);
  key('ArrowLeft', { altKey: true });
  await settle();
  backend.events['preview-crashed']();
  fromPreview('ready');
  fromPreview('renderComplete');
  expect(last('restoreReadingPosition')).toMatchObject({ ratio: 0.2 });
});

it('keeps the order when the reader jumps while the last document is loading', async () => {
  await open(file('a.md'));
  const b = await open(file('b.md'));
  const answer = held<unknown>();
  const visit = backend.answers.open_visited;
  backend.answers.open_visited = () => answer.promise;
  key('ArrowLeft', { altKey: true });
  await settle();
  jumpFrom(b, 0.3);
  jumpFrom(b, 0.4);
  answer.resolve(visit({ id: visited()[0] }));
  await settle();
  backend.answers.open_visited = visit;
  reading(0.6);
  fromPreview('renderComplete');
  expect(title()).toBe('a.md');
  backend.calls.length = 0;
  await back();
  expect(visited(), 'a.md is the first').toEqual([]);
  await forward();
  expect(title()).toBe('b.md');
  expect(last('restoreReadingPosition')).toMatchObject({ ratio: 0.3 });
  await forward();
  expect(last('returnToPlace')).toMatchObject({ ratio: 0.4 });
  await forward();
  expect(last('returnToPlace')).toMatchObject({ ratio: 0.6 });
});

it('goes two back and two forward', async () => {
  for (const name of ['a.md', 'b.md', 'c.md']) await open(file(name));
  const seen = [];
  for (const go of [back, back, forward, forward]) {
    await go();
    seen.push(title());
  }
  expect(seen).toEqual(['b.md', 'a.md', 'b.md', 'c.md']);
});

it('drops what was ahead when the reader jumps', async () => {
  const a = await open(file('a.md'));
  await open(file('b.md'));
  await back();
  jumpFrom(a, 0.5);
  backend.calls.length = 0;
  await forward();
  expect(visited()).toEqual([]);
  expect(title()).toBe('a.md');
});

it('drops what was ahead when the reader goes somewhere else', async () => {
  await open(file('a.md'));
  await open(file('b.md'));
  await back();
  await open(file('c.md'));
  backend.calls.length = 0;
  await forward();
  expect(visited()).toEqual([]);
  expect(title()).toBe('c.md');
});

it('does not count opening the open file again', async () => {
  const a = await open(file('a.md'));
  await open(a);
  await back();
  expect(visited()).toEqual([]);
  expect(calls('returnToPlace')).toEqual([]);
});

it('asks about unsaved changes, and stays when told to', async () => {
  const a = await open(file('a.md'));
  await open(file('b.md'));
  edit();
  press('Enter');
  await back();
  expect(($('confirm') as HTMLDialogElement).open).toBe(true);
  answerConfirm('cancel');
  await settle();
  expect(title()).toContain('b.md');
  expect(visited()).toEqual([]);

  await back();
  answerConfirm('discard');
  await settle();
  expect(visited()).toEqual([a.id]);
  expect(title()).toBe('a.md');
});

it('retains the Back and Forward tokens when trimming a long session', async () => {
  const a = await open(file('a.md'));
  const b = await open(file('b.md'));
  const c = await open(file('c.md'));
  // Advance the fake host past the next retirement batch.
  for (let i = 0; i < 64; i++) doc('', '');
  await back();
  const trim = backend.calls.filter(call => call.command === 'retain_visits').at(-1);
  expect(trim?.args.keep).toEqual(expect.arrayContaining([a.id, c.id]));
  expect(trim?.args.keep).not.toContain(b.id);
});

it('retries the same visit after a temporary read failure', async () => {
  const a = await open(file('a.md'));
  await open(file('b.md'));
  const visit = backend.answers.open_visited;
  backend.answers.open_visited = () => Promise.reject('offline');
  await back();
  backend.answers.open_visited = visit;
  await back();
  expect(visited()).toEqual([a.id, a.id]);
  expect(title()).toBe('a.md');
});

it.each(['not_a_readable_file', 'not_utf8', 'too_large'])('goes past an unreadable file (%s)', async error => {
  const a = await open(file('a.md'));
  const b = await open(file('b.md'));
  await open(file('c.md'));
  const visit = backend.answers.open_visited;
  backend.answers.open_visited = () => Promise.reject(error);
  await back();
  expect(title()).toBe('c.md');
  expect($('banner').hidden).toBe(false);
  backend.answers.open_visited = visit;
  await back();
  expect(visited()).toEqual([b.id, a.id]);
  expect(title()).toBe('a.md');
});

it('goes past every place in a file that is gone at once', async () => {
  await open(file('a.md'));
  const b = await open(file('b.md'));
  for (const ratio of [0.1, 0.4, 0.7]) jumpFrom(b, ratio);
  await open(file('c.md'));
  const visit = backend.answers.open_visited;
  backend.answers.open_visited = (args) => (files.get(args.id as number)?.name === 'b.md' ? Promise.reject('not_a_readable_file') : visit(args));
  await back();
  expect(title()).toBe('c.md');
  await back();
  expect(title()).toBe('a.md');
});

it('takes one step for a second press while the first is loading', async () => {
  const a = await open(file('a.md'));
  await open(file('b.md'));
  await open(file('c.md'));
  const answer = held<unknown>();
  const visit = backend.answers.open_visited;
  backend.answers.open_visited = () => answer.promise;
  key('ArrowLeft', { altKey: true });
  await settle();
  key('ArrowLeft', { altKey: true });
  await settle();
  expect(visited()).toHaveLength(1);
  answer.resolve(visit({ id: visited()[0] }));
  await settle();
  expect(title()).toBe('b.md');
  backend.answers.open_visited = visit;
  await back();
  expect(visited().at(-1)).toBe(a.id);
});

it('returns to the help page, and not to an untitled document', async () => {
  await open(file('a.md'));
  key('F1');
  await settle();
  const help = shown();
  expect(help).not.toBe('');
  key('F1');
  await settle();
  await open(file('b.md'));
  await back();
  expect(shown()).toBe(help);
  await back();
  expect(title()).toBe('a.md');

  $('new').click();
  await settle();
  await open(file('c.md'));
  await back();
  expect(title()).toBe('a.md');
});

it('does not go forward to a new document that was left by going back', async () => {
  await open(file('a.md'));
  $('new').click();
  await settle();
  await back();
  expect(title()).toBe('a.md');
  backend.calls.length = 0;
  await forward();
  expect(asked()).not.toContain('open_visited');
});

it('shows the preview when only the editor is on screen', async () => {
  const a = await open(file('a.md'));
  jumpFrom(a, 0.5);
  const width = window.innerWidth;
  window.innerWidth = 600;
  edit();
  expect($('preview').hidden).toBe(true);
  await back();
  window.innerWidth = width;
  expect($('preview').hidden).toBe(false);
  expect(last('returnToPlace')).toMatchObject({ ratio: 0.5 });
});

it('keeps the places in a new document once it has a file', async () => {
  const untitled = doc('', '');
  backend.answers.new_document = () => untitled;
  $('new').click();
  await settle();
  jumpFrom(untitled, 0.5);
  const saved = file('new.md', '');
  files.set(saved.id, saved);
  backend.answers.save_as = () => saved;
  key('s', { ctrlKey: true, shiftKey: true });
  await settle();
  expect(title()).toBe('new.md');
  await back();
  expect(last('returnToPlace')).toMatchObject({ ratio: 0.5 });
});

it('leaves the places in a file alone when it is saved under a new name', async () => {
  const a = await open(file('a.md'));
  jumpFrom(a, 0.5);
  const copy = file('copy.md', '# a.md');
  files.set(copy.id, copy);
  backend.answers.save_as = () => copy;
  key('s', { ctrlKey: true, shiftKey: true });
  await settle();
  expect(title()).toBe('copy.md');
  await back();
  expect(visited()).toEqual([a.id]);
  expect(title()).toBe('a.md');
});

it('leaves the other visits alone when a document is saved under a new name', async () => {
  const a = await open(file('a.md'));
  const b = await open(file('b.md'));
  const copy = file('copy.md', '# b.md');
  files.set(copy.id, copy);
  backend.answers.save_as = () => copy;
  key('s', { ctrlKey: true, shiftKey: true });
  await settle();
  jumpFrom(b, 0.5);
  expect(title()).toBe('copy.md');
  await back();
  expect(visited()).toEqual([a.id]);
});

it('still knows the help page once it was saved as a file', async () => {
  key('F1');
  await settle();
  jumpFrom({ baseUrl: `quikan-local://localhost/${lastId}/` }, 0.5);
  const copy = file('help.md', shown());
  backend.answers.save_as = () => copy;
  key('s', { ctrlKey: true, shiftKey: true });
  await settle();
  expect(title()).toContain('help.md');
  backend.calls.length = 0;
  await back();
  if (($('confirm') as HTMLDialogElement).open) { answerConfirm('discard'); await settle(); }
  expect(asked()).toContain('new_document');
  expect(asked()).not.toContain('open_visited');
});

it('has the keys in the editor and the preview, and the side buttons of a mouse', async () => {
  await open(file('a.md'));
  await open(file('b.md'));
  edit();
  press('ArrowLeft', { altKey: true });
  await settle();
  expect(title()).toBe('a.md');
  fromPreview('key', { key: 'ArrowRight', ctrlKey: false, shiftKey: false, altKey: true });
  await settle();
  expect(title()).toBe('b.md');
  fromPreview('key', { key: 'BrowserBack', ctrlKey: false, shiftKey: false, altKey: false });
  await settle();
  expect(title()).toBe('a.md');
  const side = new MouseEvent('mouseup', { button: 4, bubbles: true, cancelable: true });
  $('title').dispatchEvent(side);
  await settle();
  expect(title()).toBe('b.md');
  expect(side.defaultPrevented, 'the web view has its own idea of going back').toBe(true);
  $('title').dispatchEvent(new MouseEvent('mouseup', { button: 3, bubbles: true }));
  await settle();
  expect(title()).toBe('a.md');
  // Other buttons and arrows without Alt alone are not for this.
  $('title').dispatchEvent(new MouseEvent('mouseup', { button: 0, bubbles: true }));
  key('ArrowRight');
  key('ArrowRight', { altKey: true, ctrlKey: true });
  await settle();
  expect(title()).toBe('a.md');
  // Shift+Alt+arrow still selects in the editor.
  const asks = asked().length;
  edit();
  press('ArrowLeft', { altKey: true, shiftKey: true });
  await settle();
  expect(asked().slice(asks)).not.toContain('open_visited');
});

it('the Back and Forward buttons are on while there is a place to go to', async () => {
  const [back, forward] = ['back', 'forward'].map((id) => $(id) as HTMLButtonElement);
  const on = () => [!back.disabled, !forward.disabled];
  await open(file('a.md'));
  expect(on()).toEqual([false, false]);
  await open(file('b.md'));
  expect(on()).toEqual([true, false]);
  back.click();
  await settle();
  expect(title()).toBe('a.md');
  expect(on()).toEqual([false, true]);
  forward.click();
  await settle();
  expect(title()).toBe('b.md');
  expect(on()).toEqual([true, false]);
  // A new place leaves nothing to go forward to.
  back.click();
  await settle();
  await open(file('c.md'));
  expect(on()).toEqual([true, false]);
});
