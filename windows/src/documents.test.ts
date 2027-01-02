// @vitest-environment jsdom
// Opening, saving, reloading and following documents.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { $, answerConfirm, asked, backend, boot, doc, edit, fromPreview, held, key, lastId, press, sent, settle, shown, start, until } from './testing/app';

beforeAll(boot);

const restoredPlace = () => sent.filter(({ call }) => call === 'restoreReadingPosition').at(-1)?.args[0];

it('does not file the last document\'s reading position under the new one', async () => {
  const before = await start('# A');
  const next = doc('b.md', '# B', undefined, 'C:\\b.md');
  backend.answers.open_dialog = () => next;
  $('open').click();
  await settle();
  const saved = (base: string) => fromPreview('readingPositionSaved', { base, anchors: [], ratio: 0.5 });
  const stored = () => JSON.parse(localStorage.getItem('readingPositions') ?? '{}')['C:\\b.md'];

  saved(before.baseUrl);
  expect(stored()).toBeUndefined();
  saved(next.baseUrl);
  expect(stored()?.ratio).toBe(0.5);
});

it('retains a block signature without trusting its old index after typing', async () => {
  await start();
  const opened = doc('late.md', 'a', undefined, '/late.md');
  backend.answers.open_dialog = () => opened;
  const { flushRender, open, restorePlace } = await import('./documents');
  await open('open_dialog');
  edit();
  press('Enter');
  const block = { signature: 'abc', at: 1, nth: 0, ratio: 0 };
  fromPreview('readingPositionSaved', { base: opened.baseUrl, anchors: [{ key: 'paragraph', ...block }], ratio: 0.6 });
  restorePlace();
  flushRender();
  fromPreview('renderComplete');
  expect(restoredPlace())
    .toEqual({ trusted: false, anchors: [block], ratio: 0.6 });
});

it('does not file an older render under edited text or a different math layout', async () => {
  await start();
  const opened = doc('math.md', 'a\n\nb', undefined, '/math.md');
  backend.answers.open_dialog = () => opened;
  const { flushRender, open, redraw, restorePlace } = await import('./documents');
  const { documentRevision } = await import('./session');
  const { settings } = await import('./settings');
  await open('open_dialog');
  const revision = documentRevision();
  const place = { base: opened.baseUrl, revision, anchors: [{ at: 1, nth: 0, ratio: 0 }], ratio: 0.5 };
  fromPreview('readingPositionSaved', place);
  settings.mathBrackets = true;
  try {
    restorePlace();
    redraw();
    fromPreview('renderComplete');
    expect(restoredPlace()).toMatchObject({ trusted: false });
  } finally {
    settings.mathBrackets = false;
  }
  edit();
  press('Enter');
  fromPreview('readingPositionSaved', { ...place, ratio: 0.8 });
  restorePlace();
  sent.length = 0;
  flushRender();
  fromPreview('renderComplete');
  expect(restoredPlace())
    .toMatchObject({ trusted: false, ratio: 0.5 });
});

describe('navigation waiting for the preview', () => {
  const revision = () => sent.filter(({ call }) => call === 'setContent').at(-1)?.args[2];
  const finish = (drawn: unknown) => fromPreview('renderComplete', { revision: drawn });
  const jumps = () => sent.filter(({ call }) => call === 'scrollToAnchor').map(({ args }) => args[0]);

  async function open(next: Omit<ReturnType<typeof doc>, 'anchor'> & { anchor: string | null }) {
    const { open } = await import('./documents');
    backend.answers.open_dialog = () => next;
    await open('open_dialog');
    return revision();
  }

  it('waits for the new document before jumping to its heading once', async () => {
    await start();
    const old = await open({ ...doc('a.md', '# A'), anchor: 'a' });
    const skipped = await open({ ...doc('b.md', '# B'), anchor: 'b' });
    const current = await open({ ...doc('c.md', '# C'), anchor: 'c' });

    finish(old);
    finish(skipped);
    finish(null);
    expect(jumps()).toEqual([]);

    finish(current);
    finish(current);
    expect(jumps()).toEqual(['c']);
  });

  it('keeps a pending heading when the preview restarts before drawing it', async () => {
    await start();
    const current = await open({ ...doc('restart.md', '# Restart'), anchor: 'restart' });
    backend.events['preview-crashed']();
    finish(current); // The old frame may have posted the right revision just before it died.

    fromPreview('ready');
    finish(current);
    expect(jumps()).toEqual([]);

    const restarted = revision();
    expect(restarted).not.toBe(current);
    finish(restarted);
    finish(restarted);
    expect(jumps()).toEqual(['restart']);
  });

  it.each([false, true])('restores once after an edit overtakes the first draw (has a content key: %s)', async (hasKey) => {
    await start();
    const { saveReadingPosition } = await import('./readingposition');
    const { readingHash } = await import('./session');
    const { editor } = await import('./panes');
    const text = '# Saved\n\nSaved place.';
    const next = doc('saved.md', text, undefined, '/saved-before-edit.md');
    const indexed = { signature: 'saved-block', at: 1, nth: 0, ratio: 0 };
    const keyed = { key: 'Saved place.', nth: 0, ratio: 0 };
    const anchors = hasKey ? [indexed, keyed] : [indexed];
    saveReadingPosition(next.path!, readingHash(text), { anchors, ratio: 0.5 });
    const opening = await open(next);
    const restores = () => sent.filter(({ call }) => call === 'restoreReadingPosition').map(({ args }) => args[0]);

    editor.update('New paragraph.\n\n' + text, true);
    finish(opening);
    expect(restores()).toEqual([]);

    await until(() => revision() !== opening);
    finish(revision());
    finish(revision());
    expect(restores()).toEqual([{ anchors: hasKey ? [keyed] : [indexed], ratio: 0.5, trusted: hasKey }]);
  });
});

describe('a file read again before it is drawn', () => {
  const finish = () => fromPreview('renderComplete');
  const readAgain = async (next: ReturnType<typeof doc>) => {
    backend.answers.reload = () => next;
    const draws = () => sent.filter(({ call }) => call === 'setContent').length;
    const before = draws();
    backend.events['document-changed']();
    await until(() => draws() > before);
  };

  it('still goes to the heading a link named', async () => {
    await start();
    const next = doc('linked.md', '# A\n\n# B', undefined, '/linked.md');
    backend.answers.open_dialog = () => ({ ...next, anchor: 'b' });
    $('open').click();
    await settle();
    await readAgain(next);
    finish();
    finish();
    expect(sent.filter(({ call }) => call === 'scrollToAnchor').map(({ args }) => args[0])).toEqual(['b']);
  });

  it('still goes back to where the reader was', async () => {
    await start();
    const { saveReadingPosition } = await import('./readingposition');
    const { readingHash } = await import('./session');
    const next = doc('again.md', '# A\n\nplace', undefined, '/again.md');
    saveReadingPosition(next.path!, readingHash(next.text), { anchors: [{ key: 'place', nth: 0, ratio: 0 }], ratio: 0.5 });
    backend.answers.open_dialog = () => next;
    $('open').click();
    await settle();
    await readAgain({ ...next, text: next.text + '\n\nmore' });
    finish();
    expect(restoredPlace()).toMatchObject({ anchors: [{ key: 'place' }], ratio: 0.5 });
  });
});

it('takes the new base URL from a reload, and stays where the reader is', async () => {
  await start();
  const open = doc('moved.md', '# M', undefined, 'C:\\moved.md');
  backend.answers.open_dialog = () => open;
  $('open').click();
  await settle();
  fromPreview('renderComplete');
  fromPreview('readingPositionSaved', { base: open.baseUrl, anchors: [], ratio: 0.5 });
  sent.length = 0;
  const again = { ...open, baseUrl: 'quikan-local://localhost/moved/' };
  backend.answers.reload = () => again;
  key('F5');
  await until(() => sent.some(({ call }) => call === 'setContent'));
  fromPreview('renderComplete');
  expect(sent.filter(({ call }) => call === 'setBaseURL').map(({ args }) => args)).toEqual([[again.baseUrl]]);
  expect(sent.map(({ call }) => call)).not.toContain('restoreReadingPosition');
});

it('counts the words once typing pauses, not at every key', async () => {
  await start('one');
  const { editor } = await import('./panes');
  const { flushRender } = await import('./documents');
  const before = $('stats').textContent;
  editor.update('one two three', true);
  expect($('stats').textContent).toBe(before);
  flushRender();
  expect($('stats').textContent).toBe('3 words · 1 min read');
});

describe('while another document is loading', () => {
  it('takes no typing that the load would throw away', async () => {
    await start('# A');
    const next = held<unknown>();
    backend.answers.open_dialog = () => next.promise;
    $('open').click();
    await settle();

    press('Enter');
    press('b', { ctrlKey: true });
    expect(shown()).toBe('# A');
    expect($('title').textContent).toBe('a.md');

    next.resolve(doc('b.md', '# B'));
    await settle();
    expect(shown()).toBe('# B');
    press('Enter');
    expect($('title').textContent).toBe('b.md •');
  });

  it('does not save over an edit that a reload read before the new document arrived', async () => {
    const before = await start('# A');
    const next = doc('b.md', '# B');
    const reply = held<unknown>();
    // The host's rules: it commits an open before it replies, and a save
    // conflicts when the file differs from what the last commit read.
    let token = before.id;
    let file = '# B';
    let disk = file;
    backend.answers.open_dialog = () => { token = next.id; return reply.promise; };
    backend.answers.reload = (args) => {
      if (args.id !== undefined && args.id !== token) return null;
      disk = file;
      return { ...next, text: file };
    };
    backend.answers.save = (args) => {
      if (file !== disk) throw 'conflict';
      file = disk = args.text as string;
    };
    $('open').click();
    await settle();
    file = '# B external';
    backend.events['document-changed']();
    await settle();
    reply.resolve(next);
    await settle();
    press('Enter');
    $('save').click();
    await settle();
    // Read before the edit, so the save keeps it.
    expect(file).toBe('\n# B external');
  });

  it('takes typing again when the load is cancelled or fails', async () => {
    await start('# A');
    backend.answers.open_dialog = () => Promise.reject('not_utf8');
    $('open').click();
    await settle();
    press('Enter');
    expect($('title').textContent).toBe('a.md •');
  });
});

it('keeps the edit and says where to save when the folder takes no new files', async () => {
  await start('# A');
  press('Enter');
  const edited = shown();
  backend.answers.save = () => Promise.reject('folder_denies_new_files');
  $('save').click();
  await settle();
  expect($('banner').textContent).toContain('The folder does not allow new files');
  expect(shown()).toBe(edited);
  expect($('title').textContent).toBe('a.md •');
});

describe('two files clicked one after the other', () => {
  const file = (name: string) => ({ ...doc(name, name), path: `/f/${name}` });

  it('shows the second when the question about the first is answered last', async () => {
    await start();
    const { openFolderFile } = await import('./documents');
    const { getDoc } = await import('./session');
    getDoc()!.path = '/f/start.md';
    const question = held<unknown>();
    backend.answers.workspace_is_open_document = ({ path }) => (path === 'a.md' ? question.promise : false);
    backend.answers.open_workspace_file = ({ path }) => file(path as string);
    const first = openFolderFile('a.md');
    await openFolderFile('b.md');
    question.resolve(false);
    await first;
    expect(shown()).toBe('b.md');
    expect(backend.calls.filter(({ command }) => command === 'open_workspace_file').map(({ args }) => args.path)).toEqual(['b.md']);
  });

  it('stays on the open file when it was clicked last', async () => {
    await start();
    const { openFolderFile } = await import('./documents');
    const question = held<unknown>();
    backend.answers.workspace_is_open_document = () => question.promise;
    backend.answers.open_workspace_file = ({ path }) => file(path as string);
    await openFolderFile('c.md');
    const first = openFolderFile('a.md');
    await openFolderFile('c.md', 1);
    question.resolve(false);
    await first;
    expect(shown()).toBe('c.md');
  });

  it('shows the second when the first, opened before it, arrives last', async () => {
    await start();
    const { openFolderFile } = await import('./documents');
    const big = file('big.md');
    const small = file('small.md');
    const reply = held<unknown>();
    backend.answers.open_workspace_file = async ({ path }) => (path === 'big.md' ? reply.promise.then(() => big) : small);
    const first = openFolderFile('big.md');
    await openFolderFile('small.md', 1);
    reply.resolve(null);
    await first;
    expect(shown()).toBe('small.md');
    expect($('title').textContent).toBe('small.md');
    // The late answer leaves nothing locked.
    press('Enter');
    expect($('title').textContent).toBe('small.md •');
  });
});

describe('delayed document commands', () => {
  it('keeps an untitled document open when typing overtakes Save As', async () => {
    await start();
    const { newDocument, isDirty } = await import('./documents');
    backend.answers.new_document = () => doc('', '');
    await newDocument();
    press('Enter');
    const reply = held<unknown>();
    backend.answers.save_as = () => reply.promise;
    backend.events['close-requested']();
    expect(($('confirm') as HTMLDialogElement).open).toBe(true);
    answerConfirm('save');
    await until(() => asked().includes('save_as'));
    const snapshot = backend.calls.find(c => c.command === 'save_as')!.args.text as string;
    press('Enter');
    const edited = shown();
    expect(edited).not.toBe(snapshot);
    reply.resolve(doc('saved.md', snapshot));
    await until(() => $('title').textContent === 'saved.md •');
    expect(shown()).toBe(edited);
    expect(isDirty()).toBe(true);
    expect(asked()).not.toContain('close_window');
  });

  it('checks the submitted snapshot even if the file reread matches newer input', async () => {
    await start('first');
    const { saveAs } = await import('./documents');
    edit();
    const reply = held<unknown>();
    backend.answers.save_as = () => reply.promise;
    const saving = saveAs();
    press('Enter');
    const newer = shown();
    expect(newer).not.toBe('first');
    reply.resolve(doc('copy.md', newer));
    expect(await saving).toBe(false);
    expect(shown()).toBe(newer);
  });

  it('denies closing when the saved file differs but the editor did not change', async () => {
    await start();
    const { newDocument, isDirty } = await import('./documents');
    backend.answers.new_document = () => doc('', '');
    await newDocument();
    press('Enter');
    const draft = shown();
    backend.answers.save_as = () => doc('changed.md', 'other writer');
    backend.events['close-requested']();
    answerConfirm('save');
    await until(() => $('title').textContent === 'changed.md •');
    expect(isDirty()).toBe(true);
    expect(shown()).toBe(draft);
    expect(asked()).not.toContain('close_window');
  });

  it('does not carry deferred reloads across Save As operations', async () => {
    await start('A');
    const { saveAs, reload, open } = await import('./documents');
    const reply = held<unknown>();
    backend.answers.save_as = () => reply.promise;
    const saving = saveAs();
    await reload();
    reply.resolve(doc('b.md', 'A'));
    expect(await saving).toBe(true);
    backend.answers.open_dialog = () => doc('c.md', 'C');
    await open('open_dialog');
    backend.calls.length = 0;
    backend.answers.save_as = () => null;
    backend.answers.reload = () => doc('c.md', 'changed', lastId);
    expect(await saveAs()).toBe(false);
    expect(asked()).not.toContain('reload');
    expect(shown()).toBe('C');
  });

  it('keeps a Save As failure visible after catching up with a file change', async () => {
    const original = await start('old');
    const { saveAs, reload } = await import('./documents');
    const reply = held<unknown>();
    backend.answers.save_as = () => reply.promise.then(() => { throw 'permission denied'; });
    backend.answers.reload = () => doc('a.md', 'updated', original.id);
    const saving = saveAs();
    await reload();
    reply.resolve(null);
    expect(await saving).toBe(false);
    expect(shown()).toBe('updated');
    expect($('banner').hidden).toBe(false);
    expect($('banner').textContent).toContain('permission denied');
  });

  it.each([
    { typing: 'before reply', failed: false },
    { typing: 'before reply', failed: true },
    { typing: 'before change', failed: true },
    { typing: 'during reload', failed: true },
    { typing: 'during second reload', failed: true },
  ])('offers Reload and Keep after typing $typing (Save As failed: $failed)', async ({ typing, failed }) => {
    const original = await start('old');
    const { saveAs } = await import('./documents');
    edit();
    const reply = held<unknown>();
    backend.answers.save_as = async () => {
      await reply.promise;
      if (failed) throw 'permission denied';
      return null;
    };
    const reads = [held<unknown>(), held<unknown>()];
    let count = 0;
    backend.answers.reload = () => reads[count++].promise;
    const expectedReads = typing === 'during second reload' ? 2 : typing === 'during reload' ? 1 : 0;
    const saving = saveAs();
    if (typing === 'before change') press('Enter');
    backend.events['document-changed']();
    if (typing === 'before reply') press('Enter');
    reply.resolve(null);
    for (let i = 0; i < expectedReads; i++) {
      await until(() => count > i);
      expect(count).toBe(i + 1);
      if (i + 1 < expectedReads) backend.events['document-changed']();
      else press('Enter');
      reads[i].resolve(doc('a.md', 'external ' + i, original.id));
    }
    expect(await saving).toBe(false);
    expect(asked().includes('keep_mine')).toBe(expectedReads > 0);
    const draft = shown();
    expect(draft).not.toBe('old');
    const { t } = await import('./i18n');
    expect($('banner').hidden).toBe(false);
    expect($('banner').textContent).toContain(t('changed'));
    if (failed) expect($('banner').textContent).toContain('permission denied');
    const actions = $('banner').querySelectorAll('button');
    expect(Array.from(actions, button => button.textContent)).toEqual([t('reload'), t('keep')]);
    actions[1].click();
    expect(shown()).toBe(draft);
    expect(count).toBe(expectedReads);
  });

  it('blocks conflicting commands during Save As and catches up after cancellation', async () => {
    const original = await start('old');
    const { save, saveAs, newDocument, reload } = await import('./documents');
    const reply = held<unknown>();
    backend.answers.save_as = () => reply.promise;
    backend.answers.reload = () => doc('a.md', 'changed', original.id);
    const saving = saveAs();
    expect(await saveAs()).toBe(false);
    expect(await save()).toBe(false);
    await newDocument();
    await reload();
    expect(asked()).toEqual(['save_as']);
    reply.resolve(null);
    expect(await saving).toBe(false);
    expect(shown()).toBe('changed');
    backend.answers.save_as = () => doc('copy.md', 'changed');
    expect(await saveAs()).toBe(true);
    expect($('title').textContent).toBe('copy.md');
  });

  it('reads a change to the new file that is reported before Save As has answered', async () => {
    await start('old');
    const { saveAs } = await import('./documents');
    const reply = held<unknown>();
    backend.answers.save_as = () => reply.promise;
    const saving = saveAs();
    backend.events['document-changed']();
    const saved = doc('copy.md', 'old');
    backend.answers.reload = () => ({ ...saved, text: 'formatted' });
    reply.resolve(saved);
    await saving;
    await until(() => shown() === 'formatted');
    expect(backend.calls).toContainEqual({ command: 'reload', args: { id: saved.id, fresh: false } });
  });

  it('reads a change that is reported while the file is still being opened', async () => {
    await start('old');
    const reply = held<unknown>();
    backend.answers.open_dialog = () => reply.promise;
    $('open').click();
    await until(() => asked().includes('open_dialog'));
    const next = doc('b.md', 'first');
    backend.answers.reload = ({ id }) => (id === next.id ? { ...next, text: 'second' } : null);
    backend.events['document-changed']();
    await settle();
    reply.resolve(next);
    await until(() => shown() === 'second');
  });

  it('a file asked for in one folder is not taken for its namesake in the next', async () => {
    await start('# A');
    const { openFolderFile } = await import('./documents');
    const { setFolder } = await import('./folder');
    backend.answers.workspace_children = () => [];
    backend.answers.workspace_files = () => null;
    backend.answers.workspace_is_open_document = () => false;
    setFolder({ name: 'one', id: 101 });
    const slow = held<unknown>();
    backend.answers.open_workspace_file = () => slow.promise;
    const opened = openFolderFile('README.md');
    await settle();
    setFolder({ name: 'two', id: 102 });
    slow.resolve({ ...doc('README.md', '# one'), path: 'C:\\one\\README.md' });
    await opened;
    backend.calls.length = 0;
    backend.answers.open_workspace_file = () => ({ ...doc('README.md', '# two'), path: 'C:\\two\\README.md' });
    await openFolderFile('README.md');
    expect(asked()).toContain('open_workspace_file');
    setFolder(null);
  });

  it('does not reopen a selection when the workspace changes during its lookup', async () => {
    const current = await start('# A');
    const { openFolderFile } = await import('./documents');
    const { getDoc } = await import('./session');
    const { setFolder } = await import('./folder');
    getDoc()!.path = '/old/current.md';
    backend.answers.workspace_children = () => [];
    backend.answers.workspace_files = () => null;
    const reply = held<unknown>();
    backend.answers.workspace_is_open_document = () => reply.promise;
    setFolder({ name: 'one', id: 201 });
    try {
      const opening = openFolderFile('README.md');
      await until(() => asked().includes('workspace_is_open_document'));
      setFolder({ name: 'two', id: 202 });
      reply.resolve(false);
      await opening;
      expect(asked()).not.toContain('open_workspace_file');
      expect(getDoc()?.id).toBe(current.id);
    } finally {
      setFolder(null);
    }
  });

  it('does not save the outgoing document while a replacement is pending', async () => {
    await start('old');
    const { openFolderFile, save, saveAs } = await import('./documents');
    const reply = held<unknown>();
    backend.answers.open_workspace_file = () => reply.promise;
    const opening = openFolderFile('notes/b.md', 12);
    await until(() => asked().includes('open_workspace_file'));
    expect(await save()).toBe(false);
    expect(await saveAs()).toBe(false);
    expect(backend.calls).toEqual([{ command: 'open_workspace_file', args: { path: 'notes/b.md', folder: null } }]);
    reply.resolve(doc('b.md', 'B'));
    await opening;
    expect(sent).toContainEqual({ call: 'setContent', args: ['B', 12, expect.any(String)] });
  });

  it('preserves the reloaded file before allowing Save As again', async () => {
    const original = await start('old');
    const { reload, saveAs } = await import('./documents');
    const reply = held<unknown>();
    backend.answers.reload = () => reply.promise;
    const reading = reload();
    expect(await saveAs()).toBe(false);
    expect(asked()).not.toContain('save_as');
    reply.resolve(doc('a.md', 'updated', original.id));
    await reading;
    backend.answers.save_as = () => doc('copy.md', 'updated');
    expect(await saveAs()).toBe(true);
    expect(shown()).toBe('updated');
  });

  it.each(['new', 'close', 'failure', 'acknowledged', 'open', 'saveAs', 'saveAsAfterFailure'])('protects Undo during an outstanding save on %s', async action => {
    await start('A');
    const { save, newDocument, closeDocument, isDirty } = await import('./documents');
    edit();
    press('Enter');
    const reply = held<unknown>();
    let disk = 'A';
    const fails = action === 'failure' || action === 'saveAsAfterFailure';
    backend.answers.save = async ({ text }) => {
      if (!fails) disk = String(text);
      await reply.promise;
      if (fails) throw new Error('failed');
    };
    const saving = save();
    await until(() => asked().includes('save'));
    press('z', { ctrlKey: true });
    expect(shown()).toBe('A');
    expect(isDirty()).toBe(true);
    expect(backend.calls.filter(call => call.command === 'set_unsaved').at(-1)?.args.reason).toEqual(expect.any(String));
    if (action === 'failure') {
      backend.answers.new_document = () => doc('', '');
      const leaving = newDocument();
      expect(asked()).not.toContain('new_document');
      reply.resolve(null);
      expect(await saving).toBe(false);
      await leaving;
      expect(asked()).toContain('new_document');
      expect(($('confirm') as HTMLDialogElement).open).toBe(false);
      expect(shown()).toBe('');
      expect(isDirty()).toBe(false);
      return;
    }
    if (action === 'saveAs' || action === 'saveAsAfterFailure') {
      const { saveAs } = await import('./documents');
      backend.answers.save_as = ({ text }) => { disk = String(text); return doc('a.md', disk); };
      const copying = saveAs();
      await settle();
      expect(asked()).not.toContain('save_as');
      reply.resolve(null);
      await saving;
      expect(await copying).toBe(true);
      expect(disk).toBe('A');
      expect(shown()).toBe(disk);
      expect(isDirty()).toBe(false);
      return;
    }
    expect(disk).toBe('\nA');
    if (action === 'acknowledged') {
      reply.resolve(null);
      await saving;
    }
    const { open } = await import('./documents');
    backend.calls.length = 0;
    const leaving = action === 'open' ? open('open_dialog') : action === 'close' ? closeDocument() : newDocument();
    if (action !== 'acknowledged') {
      await settle();
      expect(asked()).not.toContain('new_document');
      expect(asked()).not.toContain('close_window');
      expect(asked()).not.toContain('open_dialog');
      reply.resolve(null);
      await saving;
    }
    await until(() => ($('confirm') as HTMLDialogElement).open);
    answerConfirm('cancel');
    await leaving;
    expect(asked()).not.toContain('new_document');
    expect(asked()).not.toContain('close_window');
    expect(asked()).not.toContain('open_dialog');
    expect(shown()).toBe('A');
    expect(isDirty()).toBe(true);
  });

  it('clears the dirty marker and host shutdown block after undo to the saved text', async () => {
    await start('one');
    edit();
    press('Enter');
    expect($('title').textContent).toContain('•');
    press('z', { ctrlKey: true });
    expect(shown()).toBe('one');
    expect($('title').textContent).toBe('a.md');
    expect(backend.calls.filter(call => call.command === 'set_unsaved').at(-1)?.args.reason).toBeNull();
  });

  it('does not report an unsaved change for a clean external reload', async () => {
    const original = await start('old');
    const { flushRender } = await import('./documents');
    flushRender();
    backend.calls.length = 0;
    sent.length = 0;
    backend.answers.reload = () => ({ ...original, text: 'new text' });
    backend.events['document-changed']();
    await until(() => shown() === 'new text');
    expect(asked()).not.toContain('set_unsaved');
    expect(sent.filter(message => message.call === 'setContent')).toHaveLength(1);
  });

  it('only removes the corresponding save warning after a successful save', async () => {
    await start('x');
    edit();
    press('Enter');
    const { save } = await import('./documents');
    const banner = $('banner');
    backend.answers.save = () => { throw 'read_only'; };
    expect(await save()).toBe(false);
    expect(banner.hidden).toBe(false);
    backend.answers.save = () => null;
    expect(await save()).toBe(true);
    expect(banner.hidden).toBe(true);

    backend.answers.save = () => { throw 'read_only'; };
    expect(await save()).toBe(false);
    const heldSave = held<null>();
    backend.answers.save = () => heldSave.promise;
    const writing = save();
    const { showBanner } = await import('./banner');
    showBanner('Another warning', []);
    heldSave.resolve(null);
    expect(await writing).toBe(true);
    expect(banner.hidden).toBe(false);
    expect(banner.textContent).toBe('Another warning');
  });

  it('does not show a stale overwrite action for a different file', async () => {
    await start('A');
    const { open, save } = await import('./documents');
    const reply = held<unknown>();
    backend.answers.save = () => reply.promise.then(() => { throw 'conflict'; });
    const saving = save();
    backend.answers.open_dialog = () => doc('b.md', 'B');
    await open('open_dialog');
    reply.resolve(null);
    expect(await saving).toBe(false);
    expect($('banner').hidden).toBe(true);
  });

  it('protects the old editor while creating a document and unlocks after failure', async () => {
    await start('old');
    const { newDocument } = await import('./documents');
    edit();
    const reply = held<unknown>();
    backend.answers.new_document = () => reply.promise;
    const opening = newDocument();
    await until(() => asked().includes('new_document'));
    press('Enter');
    expect(shown()).toBe('old');
    reply.resolve(doc('', ''));
    await opening;
    expect(shown()).toBe('');
    backend.answers.new_document = () => Promise.reject('failed');
    await newDocument();
    press('Enter');
    expect(shown()).not.toBe('');
  });

  it('sends a second save only after the first, so the newer text lands last', async () => {
    await start('A');
    const { save, isDirty } = await import('./documents');
    edit();
    const first = held<unknown>();
    backend.answers.save = () => first.promise;
    const saving = save();
    await until(() => asked().includes('save'));
    press('Enter');
    const again = save();
    await settle();
    // The host runs commands in parallel: two writes in flight could land in either order.
    expect(asked().filter((command) => command === 'save')).toHaveLength(1);
    first.resolve(null);
    expect(await saving).toBe(false);
    expect(await again).toBe(true);
    const saves = backend.calls.filter((call) => call.command === 'save');
    expect(saves.map((call) => call.args.text)).toEqual(['A', shown()]);
    expect(isDirty()).toBe(false);
  });

  it('a second Ctrl+S on an untitled document does not reopen Save As after a cancel', async () => {
    await start('A');
    const { newDocument, save } = await import('./documents');
    backend.answers.new_document = () => doc('', '');
    await newDocument();
    const dialog = held<unknown>();
    backend.answers.save_as = () => dialog.promise;
    const first = save();
    const second = save();
    await until(() => asked().includes('save_as'));
    dialog.resolve(null);
    expect(await first).toBe(false);
    expect(await second).toBe(false);
    await settle();
    expect(asked().filter((command) => command === 'save_as')).toHaveLength(1);
  });

  it('a queued save is dropped once a new document replaces the one it was for', async () => {
    await start('A');
    const { newDocument, save } = await import('./documents');
    const first = held<unknown>();
    backend.answers.save = () => first.promise;
    const saving = save();
    const queued = save();
    backend.answers.new_document = () => doc('', '');
    await newDocument();
    first.resolve(null);
    await saving;
    expect(await queued).toBe(false);
    expect(asked().filter((command) => command === 'save' || command === 'save_as')).toEqual(['save']);
  });

  it('keeps the newer save after reopening the same file before an earlier reply', async () => {
    await start();
    const { open, save, isDirty } = await import('./documents');
    let disk = 'original';
    backend.answers.open_dialog = () => doc('a.md', disk, undefined, '/a.md');
    await open('open_dialog');
    const reply = held<unknown>();
    backend.answers.save = ({ text }) => { disk = String(text); return reply.promise; };
    const first = save();
    await until(() => asked().includes('save'));
    backend.answers.open_dialog = () => doc('b.md', 'other', undefined, '/b.md');
    await open('open_dialog');
    backend.answers.open_dialog = () => doc('a.md', disk, undefined, '/a.md');
    await open('open_dialog');
    edit();
    press('Enter');
    const newer = shown();
    expect(newer).not.toBe(disk);
    const second = save();
    reply.resolve(null);
    expect(await first).toBe(false);
    expect(await second).toBe(true);
    expect(isDirty()).toBe(false);
    await open('open_dialog');
    expect(shown()).toBe(newer);
    expect(disk).toBe(newer);
  });

  it('ignores a late save result once another document is open', async () => {
    await start('A');
    const { save, open, isDirty } = await import('./documents');
    const reply = held<unknown>();
    backend.answers.save = () => reply.promise;
    const saving = save();
    const next = doc('b.md', 'B');
    backend.answers.open_dialog = () => next;
    await open('open_dialog');
    reply.resolve(null);
    expect(await saving).toBe(false);
    expect(shown()).toBe('B');
    expect(next.text).toBe('B');
    expect(isDirty()).toBe(false);
  });
});

describe('a change on disk', () => {
  beforeEach(() => start('old'));

  it('ignores a delayed Keep reply after switching documents', async () => {
    const { reload } = await import('./documents');
    edit();
    const read = held<unknown>();
    const keep = held<unknown>();
    backend.answers.reload = () => read.promise;
    backend.answers.keep_mine = () => keep.promise;
    const pending = reload();
    press('Enter');
    read.resolve(doc('a.md', 'external', lastId));
    await until(() => asked().includes('keep_mine'));
    // Rust may have moved on to another document by then.
    expect(backend.calls).toContainEqual({ command: 'keep_mine', args: { id: lastId } });
    await start('replacement');
    keep.resolve(null);
    await pending;
    expect(shown()).toBe('replacement');
    expect($('banner').hidden).toBe(true);
  });

  it('reported twice before the first reload returns raises no banner', async () => {
    const reads = [held<unknown>(), held<unknown>()];
    let read = 0;
    backend.answers.reload = () => reads[read++].promise;
    backend.events['document-changed']();
    backend.events['document-changed']();
    await settle();
    reads[0].resolve(doc('a.md', 'new', lastId));
    await settle();
    reads[1].resolve(doc('a.md', 'newer', lastId));
    await settle();

    expect(shown()).toBe('newer');
    expect($('banner').hidden).toBe(true);
    expect(asked()).not.toContain('keep_mine');
  });

  // Rust takes the new bytes as the save's baseline before the reply arrives.
  it('is not overwritten by a save pressed while it is being read', async () => {
    const original = await start('mine');
    edit();
    let file = 'from outside';
    let baseline = 'mine';
    const reply = held<unknown>();
    backend.answers.reload = async () => {
      baseline = file;
      await reply.promise;
      return doc('a.md', 'from outside', original.id);
    };
    backend.answers.keep_mine = () => { baseline = 'stale'; };
    backend.answers.save = ({ text, confirmation }) => {
      if (file !== baseline && !confirmation) throw 'conflict:73';
      file = baseline = text as string;
    };
    backend.events['document-changed']();
    await until(() => asked().includes('reload'));
    press('Enter');
    key('s', { ctrlKey: true });
    await settle();
    reply.resolve(null);
    await until(() => asked().includes('save'));
    await settle();

    expect(file).toBe('from outside');
    expect(shown()).not.toBe('from outside');
    const { t } = await import('./i18n');
    expect($('banner').textContent).toContain(t('conflict'));
    $('banner').querySelector('button')!.click();
    await until(() => file !== 'from outside');
    expect(file).toBe('\nmine');
  });

  it('still lets a save pressed while it is being read go through', async () => {
    const original = await start('mine');
    const reply = held<unknown>();
    backend.answers.reload = async () => { await reply.promise; return doc('a.md', 'from outside', original.id); };
    const { save } = await import('./documents');
    backend.events['document-changed']();
    await until(() => asked().includes('reload'));
    const saving = save();
    reply.resolve(null);
    expect(await saving).toBe(true);
    expect(backend.calls.find(({ command }) => command === 'save')?.args).toMatchObject({ text: 'from outside' });
  });

  it('has nothing to reload, and so nothing to ask, for a document without a file', async () => {
    backend.answers.new_document = () => doc('', '');
    $('welcomeNew').click();
    await settle();
    press('Enter');
    const before = shown();
    key('r', { ctrlKey: true });
    await settle();
    expect(($('confirm') as HTMLDialogElement).open).toBe(false);
    expect(shown()).toBe(before);
    press('z', { ctrlKey: true });
  });

  /** The host's rules: a reload makes the file what the next save may replace. */
  function disk(id: number, text: string) {
    const host = { file: text, baseline: text };
    backend.answers.reload = () => doc('a.md', host.baseline = host.file, id);
    backend.answers.save = ({ text, confirmation }) => {
      if (host.file !== host.baseline && !confirmation) throw 'conflict:73';
      host.file = host.baseline = text as string;
    };
    return host;
  }
  const undo = () => press('z', { ctrlKey: true });

  it('is not undone by Ctrl+Z, which takes back only the user\'s own typing', async () => {
    const original = await start('mine');
    const host = disk(original.id, 'mine');
    edit();
    press('Enter');
    key('s', { ctrlKey: true });
    await until(() => host.file === '\nmine');
    host.file = '\nmine\noutside';
    backend.events['document-changed']();
    await until(() => shown() === '\nmine\noutside');
    undo();
    expect(shown()).toBe('mine\noutside');
    key('s', { ctrlKey: true });
    await until(() => host.file === 'mine\noutside');
    // Nothing of the user's is left to undo.
    undo();
    expect(shown()).toBe('mine\noutside');
  });

  it.each([
    ['Ctrl+R', 'mine'], ['Ctrl+R', 'mine\noutside'], ['the banner', 'mine\noutside'],
  ])('Ctrl+Z brings back the text given up with %s (file: %j)', async (how, file) => {
    const original = await start('mine');
    const host = disk(original.id, 'mine');
    edit();
    press('Enter');
    host.file = file;
    if (how === 'Ctrl+R') {
      key('r', { ctrlKey: true });
      answerConfirm('discard');
    } else {
      backend.events['document-changed']();
      $('banner').querySelector('button')!.click();
    }
    await until(() => shown() === file);
    expect($('title').textContent).toBe('a.md');
    undo();
    expect(shown()).toBe('\n' + file);
    expect($('title').textContent).toBe('a.md •');
    key('s', { ctrlKey: true });
    await until(() => host.file !== file);
    expect(host.file).toBe('\n' + file);
  });

  // The page keeps the pictures of unchanged blocks, and they may have changed.
  it('asks for fresh pictures only when the reader reloads', async () => {
    const original = await start('x');
    backend.answers.reload = () => doc('a.md', 'x', original.id);
    const fresh = () => backend.calls.filter(({ command }) => command === 'reload').map(({ args }) => args);
    backend.events['document-changed']();
    await until(() => fresh().length === 1);
    key('F5');
    await until(() => fresh().length === 2);
    expect(fresh()).toEqual([{ id: original.id, fresh: false }, { id: original.id, fresh: true }]);
    await settle();
    // Asked for while an automatic one is being read.
    const read = held<unknown>();
    backend.answers.reload = async () => { await read.promise; return doc('a.md', 'x', original.id); };
    backend.events['document-changed']();
    await until(() => fresh().length === 3);
    key('F5');
    await settle();
    read.resolve(null);
    await until(() => fresh().length === 4);
    expect(fresh().at(-1)).toEqual({ id: original.id, fresh: true });
    await settle();
  });

  it('on its own does not follow a link to another file, and F5 then does', async () => {
    const { t } = await import('./i18n');
    const original = await start('version one');
    // As `commit_read` in session.rs answers.
    backend.answers.reload = ({ fresh }) => (fresh ? doc('a.md', 'version two', original.id) : Promise.reject('conflict'));
    for (let times = 0; times < 2; times++) {
      backend.events['document-changed']();
      await until(() => !$('banner').hidden);
      expect($('banner').textContent).toContain(t('conflict'));
      expect(shown()).toBe('version one');
      $('banner').hidden = true;
    }
    key('F5');
    await until(() => shown() === 'version two');
    expect($('banner').hidden).toBe(true);
    expect($('title').textContent).toBe('a.md');
  });

  it('asks about unsaved text before F5 follows a link to another file', async () => {
    const original = await start('version one');
    backend.answers.reload = ({ fresh }) => (fresh ? doc('a.md', 'version two', original.id) : Promise.reject('conflict'));
    edit();
    press('Enter');
    const draft = shown();
    key('F5');
    answerConfirm('cancel');
    await settle();
    expect(asked()).not.toContain('reload');
    expect(shown()).toBe(draft);
    key('F5');
    answerConfirm('discard');
    await until(() => shown() === 'version two');
    press('z', { ctrlKey: true });
    expect(shown(), 'the text given up can be taken back').toContain('\n');
  });

  it('asked for but given up for what was typed meanwhile does not make the next one follow a link', async () => {
    const original = await start('x');
    const read = held<unknown>();
    backend.answers.reload = async () => { await read.promise; return doc('a.md', 'x', original.id); };
    const reloads = () => backend.calls.filter(({ command }) => command === 'reload').map(({ args }) => args.fresh);
    backend.events['document-changed']();
    await until(() => reloads().length === 1);
    edit();
    press('Enter');
    key('F5');
    answerConfirm('discard');
    await settle();
    read.resolve(null);
    await until(() => asked().includes('keep_mine'));
    await settle();
    expect(reloads()).toEqual([false]);
    press('z', { ctrlKey: true });
    await until(() => $('title').textContent === 'a.md');
    backend.events['document-changed']();
    await until(() => reloads().length === 2);
    expect(reloads()).toEqual([false, false]);
  });

  it('read after another document was opened is dropped', async () => {
    const read = held<unknown>();
    backend.answers.reload = () => read.promise;
    backend.events['document-changed']();
    await settle();
    const stale = doc('a.md', 'new', lastId);
    backend.answers.open_dialog = () => doc('b.md', '# B');
    $('open').click();
    await settle();
    read.resolve(stale);
    await settle();

    expect(shown()).toBe('# B');
    expect($('title').textContent).toBe('b.md');
    expect(asked()).not.toContain('keep_mine');
  });

  it('warns about external edits even with auto-reload off when dirty', async () => {
    const { t } = await import('./i18n');
    edit();
    press('Enter');
    const draft = shown();
    localStorage.setItem('autoReload', '0');
    try {
      backend.events['document-changed']();
      expect($('banner').hidden).toBe(false);
      expect(Array.from($('banner').querySelectorAll('button'), b => b.textContent)).toEqual([t('reload'), t('keep')]);
      expect(asked()).not.toContain('reload');
      expect(shown()).toBe(draft);
      $('banner').querySelector('button')!.click();
      await settle();
      expect(backend.calls.find(({ command }) => command === 'reload')?.args).toMatchObject({ fresh: true });
    } finally {
      localStorage.removeItem('autoReload');
    }
  });

  it('leaves the display alone when auto-reload is off', async () => {
    localStorage.setItem('autoReload', '0');
    backend.events['document-changed']();
    await settle();
    expect(asked()).not.toContain('reload');
    expect($('banner').hidden).toBe(true);
    localStorage.removeItem('autoReload');
  });
});

describe('a link to the open document', () => {
  it('scrolls to the heading and keeps the unsaved text', async () => {
    await start('# A');
    press('Enter');
    backend.answers.follow_link = () => ({ kind: 'here', anchor: 'sec' });
    fromPreview('linkClicked', 'a.md#sec');
    await settle();

    expect(sent).toContainEqual({ call: 'scrollToAnchor', args: ['sec', true] });
    expect(($('confirm') as HTMLDialogElement).open).toBe(false);
    expect(asked()).not.toContain('open_pending');
  });

  it('says so when the note it names is missing', async () => {
    const { t } = await import('./i18n');
    await start('# A');
    $('banner').hidden = true;
    backend.answers.follow_link = () => ({ kind: 'elsewhere' });
    fromPreview('linkClicked', '../secret.md');
    await settle();
    expect($('banner').hidden).toBe(true);
    backend.answers.follow_link = () => ({ kind: 'missing' });
    fromPreview('linkClicked', 'Camera.md');
    await settle();
    expect($('banner').hidden).toBe(false);
    expect($('banner').textContent).toContain(t('target_missing'));
    expect(asked()).not.toContain('open_pending');
    $('banner').hidden = true;
  });

  it('opens another document as before', async () => {
    await start('# A');
    backend.answers.follow_link = () => ({ kind: 'open' });
    backend.answers.open_pending = () => doc('b.md', '# B');
    fromPreview('linkClicked', 'b.md');
    await settle();
    expect(shown()).toBe('# B');
  });
});

describe('unsaved text', () => {
  it('is reported, so that Windows does not end the session over it', async () => {
    await start('# A');
    const reasons = () => backend.calls.filter((c) => c.command === 'set_unsaved').map((c) => c.args.reason);
    press('Enter');
    press('Enter');
    await settle();
    expect(reasons()).toEqual([expect.any(String)]);
    $('save').click();
    await settle();
    expect(reasons()).toEqual([expect.any(String), null]);
  });
});

describe('the document already open', () => {
  it('waits for the recovered preview text before a same-file jump', async () => {
    await start();
    const { openFolderFile } = await import('./documents');
    const { previewCrashed } = await import('./previewmessages');
    backend.answers.open_workspace_file = () => doc('h.md', 'a\nb\nc', undefined, '/f/h.md');
    await openFolderFile('h.md');
    previewCrashed();
    sent.length = 0;
    await openFolderFile('h.md', 3);
    fromPreview('ready');
    const calls = sent.map(message => message.call);
    expect(calls.indexOf('setContent')).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf('scrollToLine')).toBeGreaterThan(calls.indexOf('setContent'));
  });

  it('jumps to a search hit without reloading or asking to discard', async () => {
    await start();
    const { openFolderFile } = await import('./documents');
    backend.answers.open_workspace_file = () => ({ ...doc('h.md', 'a\nb\nc'), path: '/f/h.md' });
    await openFolderFile('h.md');
    edit();
    press('Enter');
    const typed = shown();
    backend.calls.length = 0;
    sent.length = 0;

    void openFolderFile('h.md', 3);
    await settle();
    expect(($('confirm') as HTMLDialogElement).open).toBe(false);
    expect(asked()).not.toContain('open_workspace_file');
    expect(shown()).toBe(typed);
    expect(sent).toContainEqual({ call: 'scrollToLine', args: [3, true] });
  });
});

describe('the document opened by dialog, then clicked in the tree', () => {
  it('jumps to the line without reloading or asking to discard', async () => {
    await start('a\nb\nc');
    const { openFolderFile } = await import('./documents');
    const { getDoc } = await import('./session');
    getDoc()!.path = '/f/h.md';
    backend.answers.workspace_is_open_document = ({ path }) => path === 'h.md';
    edit();
    press('Enter');
    const typed = shown();
    backend.calls.length = 0;
    sent.length = 0;

    void openFolderFile('h.md', 3);
    await settle();
    expect(($('confirm') as HTMLDialogElement).open).toBe(false);
    expect(asked()).not.toContain('open_workspace_file');
    expect(shown()).toBe(typed);
    expect(sent).toContainEqual({ call: 'scrollToLine', args: [3, true] });
  });
});

describe('a search hit in a file read before', () => {
  it('lands on the hit, not on the saved place', async () => {
    await start();
    const { openFolderFile } = await import('./documents');
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({ '/f/r.md': { hash: 'h', anchors: [], ratio: 0.3, at: 0 } }) });
    backend.answers.open_workspace_file = () => ({ ...doc('r.md', 'a\nb\nc'), path: '/f/r.md' });
    await openFolderFile('r.md', 3);
    fromPreview('renderComplete');
    vi.unstubAllGlobals();
    expect(sent.map((message) => message.call)).not.toContain('restoreReadingPosition');
  });
});

describe('a read-only file', () => {
  const focus = async (readOnly: boolean | null) => {
    backend.answers.read_only = () => readOnly;
    backend.events['window-focused']();
    await settle();
  };
  const openReadOnly = async () => {
    await start('# before');
    backend.answers.open_dialog = () => ({ ...doc('locked.md', '# A'), readOnly: true });
    $('open').click();
    await settle();
    edit();
  };

  it('cannot be typed in, and the edit button says why', async () => {
    await openReadOnly();
    press('Enter');
    expect(shown()).toBe('# A');
    expect($('edit').title).toBe('Toggle Editor Mode (Ctrl+E)\nThis file is read-only and can\'t be edited.');
    await start('# B');
    edit();
    press('Enter');
    expect(shown()).not.toBe('# B');
    expect($('edit').title).toBe('Toggle Editor Mode (Ctrl+E)');
  });

  it('is looked at again when the window gets the focus', async () => {
    await openReadOnly();
    await focus(false);
    expect($('title').textContent).toBe('locked.md');
    press('Enter');
    const edited = shown();
    expect(edited).not.toBe('# A');
    await focus(true);
    press('Enter');
    expect(shown()).toBe(edited);
    expect($('title').textContent).toBe('locked.md • (Read-only)');
    expect($('edit').title).toContain('read-only');
    // The file is out of reach, or Rust has another document by now.
    await focus(null);
    press('Enter');
    expect(shown()).toBe(edited);
  });

  it('goes by the last look when an earlier answer comes late', async () => {
    await openReadOnly();
    const early = held<boolean>();
    backend.answers.read_only = () => early.promise;
    backend.events['window-focused']();
    await focus(true);
    early.resolve(false);
    await settle();
    press('Enter');
    expect(shown()).toBe('# A');
  });

  it('leaves the document opened since alone', async () => {
    await start('# A');
    const answer = held<boolean>();
    backend.answers.read_only = () => answer.promise;
    backend.events['window-focused']();
    backend.answers.open_dialog = () => doc('b.md', '# B');
    $('open').click();
    await settle();
    answer.resolve(true);
    await settle();
    edit();
    press('Enter');
    expect(shown()).not.toBe('# B');
  });

  it('can be edited in the copy that Save As makes', async () => {
    await openReadOnly();
    backend.answers.save_as = () => doc('copy.md', '# A');
    key('s', { ctrlKey: true, shiftKey: true });
    await settle();
    press('Enter');
    expect(shown()).not.toBe('# A');
  });

  it('stays locked while the window closes', async () => {
    await start('# A');
    edit();
    const closing = held<null>();
    backend.answers.close_window = () => closing.promise;
    backend.events['close-requested']();
    await settle();
    await focus(false);
    press('Enter');
    expect(shown()).toBe('# A');
    closing.resolve(null);
    await settle();
  });
});

describe('the unsaved-changes question', () => {
  it('names the file, and Cancel goes back to the editor', async () => {
    await start('# A');
    edit();
    press('Enter');
    $('open').focus();
    $('open').click();
    await settle();
    expect($('confirmFile').textContent).toBe('a.md');
    answerConfirm('cancel');
    await settle();
    expect($('editor').contains(document.activeElement)).toBe(true);
  });
});

describe('a checkbox clicked in the preview', () => {
  const toggle = (line: number, text: string, checked: boolean) => fromPreview('taskToggled', { line, text, checked });

  it('changes its line in the editor, as an edit that can be undone', async () => {
    await start('# A\n\n- [ ] one\n  1. [x] two');
    edit();
    toggle(2, '- [ ] one', true);
    toggle(3, '  1. [x] two', false);
    expect(shown()).toBe('# A\n\n- [x] one\n  1. [ ] two');
    expect($('title').textContent).toBe('a.md •');
    press('z', { ctrlKey: true });
    expect(shown()).toBe('# A\n\n- [x] one\n  1. [x] two');
  });

  it('does nothing for a line that changed since it was drawn, or while only reading', async () => {
    await start('- [ ] one');
    toggle(0, '- [ ] one', true);
    expect(shown()).toBe('- [ ] one');
    edit();
    toggle(0, '- [ ] other', true);
    toggle(7, '- [ ] one', true);
    toggle(0, '- [ ] one', false);
    expect(shown()).toBe('- [ ] one');
    expect($('title').textContent).toBe('a.md');
  });
});

it('shows a link under the pointer as people read it', async () => {
  await start('# A');
  const hover = (href: string) => { fromPreview('linkHovered', href); return $('hovered').textContent; };
  expect(hover('%E6%90%AC%E5%AE%B6.md')).toBe('搬家.md');
  expect(hover('https://example.com/a%2Fb')).toBe('https://example.com/a%2Fb');
  expect(hover('100%.md')).toBe('100%.md');
  // A control that reorders text could disguise the address.
  expect(hover('https://example.com/%E2%80%AEdm.exe')).toBe('https://example.com/%E2%80%AEdm.exe');
});
