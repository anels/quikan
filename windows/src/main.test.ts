// @vitest-environment jsdom
// Start-up, with a fresh copy of the app for each test.
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { $, answerConfirm, asked, backend, boot, doc, edit, fromPreview, held, press, sent, settle, shown, start, typeIn, until } from './testing/app';
import { removeListenersAfterEach } from './testing/listeners';

removeListenersAfterEach();

beforeEach(() => {
  vi.resetModules();
  backend.calls.length = 0;
  localStorage.removeItem('language');
  backend.answers = { open_pending: () => doc('a.md', '# A'), open_dialog: () => doc('a.md', '# A') };
});

describe('start-up', () => {
  it('draws the launch document once', async () => {
    await boot();
    const draws = () => sent.filter(({ call }) => call === 'setContent').length;
    expect(draws()).toBe(1);

    // With the frame ready, opening another document draws it straight away.
    $('open').click();
    await settle();
    expect(draws()).toBe(2);
    // The first to load the app also waits for all of it to be compiled.
  }, 30_000);

  it('sends each preview setting once, after the base URL', async () => {
    await boot();
    const calls = sent.map(({ call }) => call);
    const settingCalls = ['setFontSize', 'setFonts', 'setPageWidth', 'setReadingStyle', 'setMathOptions', 'setFrontMatterShown', 'setUILanguage', 'setTheme'];
    for (const call of settingCalls) {
      expect(calls.filter((sent) => sent === call), call).toHaveLength(1);
    }
    expect(calls.indexOf('setBaseURL')).toBeLessThan(calls.indexOf('setTheme'));
    expect(calls.indexOf('setTheme')).toBeLessThan(calls.indexOf('setContent'));
    // The shell's own copy of the size is set before the frame is ready.
    expect(document.documentElement.style.getPropertyValue('--font-size')).toBe('16px');
  });
});

describe('closing a document', () => {
  it('asks again when the editor changes while the last read is being kept', async () => {
    backend.answers.open_pending = () => doc('a.md', '# A', undefined, 'C:\\docs\\a.md');
    await boot();
    fromPreview('renderComplete');
    await until(() => asked().includes('mark_read'));
    await settle();
    backend.calls.length = 0;

    edit();
    press('Enter');
    const lastRead = held<null>();
    backend.answers.mark_read = () => lastRead.promise;
    backend.events['close-requested']();
    answerConfirm('save');
    await until(() => asked().includes('mark_read'));
    expect(asked()).not.toContain('close_window');

    const saved = shown();
    press('Enter');
    expect(shown()).not.toBe(saved);
    lastRead.resolve(null);
    const confirm = $('confirm') as HTMLDialogElement;
    await until(() => confirm.open || asked().includes('close_window'));
    expect(asked()).not.toContain('close_window');
    expect(confirm.open).toBe(true);
    answerConfirm('discard');
    await until(() => asked().includes('close_window'));
    expect(asked().filter((command) => command === 'save')).toHaveLength(1);
    (await import('./documents')).flushRender();
  });

  it('closes after the first Save As and does not accept another edit during the final close', async () => {
    backend.answers.open_pending = () => doc('', '');
    await boot();
    edit();
    press('Enter');
    const text = shown();
    const closing = held<null>();
    backend.answers.save_as = () => doc('new.md', text);
    backend.answers.close_window = () => closing.promise;

    backend.events['close-requested']();
    answerConfirm('save');
    await until(() => asked().includes('close_window'));
    expect($('title').textContent).toBe('new.md');
    expect(($('confirm') as HTMLDialogElement).open).toBe(false);
    press('Enter');
    expect(shown()).toBe(text);
    backend.events['close-requested']();
    expect(asked().filter((command) => command === 'close_window')).toHaveLength(1);
    closing.resolve(null);
    await settle();
    (await import('./documents')).flushRender();
  });

  it.each([false, true])('asks again if an edit arrives during a save (first save: %s)', async (first) => {
    backend.answers.open_pending = () => doc(first ? '' : 'a.md', '# A');
    await boot();
    edit();
    press('Enter');
    const approved = shown();
    const write = held<unknown>();
    const command = first ? 'save_as' : 'save';
    backend.answers[command] = () => write.promise;
    backend.events['close-requested']();
    const confirm = $('confirm') as HTMLDialogElement;
    expect(confirm.open).toBe(true);
    answerConfirm('save');
    await until(() => asked().includes(command));

    press('Enter');
    const drafted = shown();
    expect(drafted).not.toBe(approved);
    write.resolve(first ? doc('saved.md', approved) : null);

    await until(() => confirm.open || asked().includes('close_window'));
    expect(asked()).not.toContain('close_window');
    expect(shown()).toBe(drafted);
    answerConfirm('cancel');
    await settle();
    (await import('./documents')).flushRender();
  });

  it('reports a dropped file during confirmation and does not reopen it after Cancel', async () => {
    await boot();
    edit();
    press('Enter');
    const draft = shown();
    backend.answers.open_pending = () => doc('b.md', '# B');
    backend.events['close-requested']();
    backend.calls.length = 0;
    backend.events['open-requested']();
    expect($('banner').hidden).toBe(false);
    answerConfirm('cancel');
    await settle();
    expect(asked()).not.toContain('open_pending');
    expect(shown()).toBe(draft);
    (await import('./documents')).flushRender();
  });

  it('closes while another file is still being read', async () => {
    await boot();
    backend.answers.open_dialog = () => held<unknown>().promise;
    $('open').click();
    await settle();
    backend.events['close-requested']();
    await until(() => asked().includes('close_window'));
  });

  it('leaves the window open when the other file arrives while it asks', async () => {
    await boot();
    edit();
    press('Enter');
    const next = held<unknown>();
    backend.answers.open_dialog = () => next.promise;
    $('open').click();
    await settle();
    answerConfirm('discard');
    await settle();
    backend.events['close-requested']();
    next.resolve(doc('b.md', '# B'));
    await until(() => shown() === '# B');
    answerConfirm('discard');
    await settle();
    expect(asked()).not.toContain('close_window');
    backend.events['close-requested']();
    await until(() => asked().includes('close_window'));
  });

  it('takes typing again if the host cannot close it and the other file arrives meanwhile', async () => {
    await boot();
    const { editor } = await import('./panes');
    const next = held<unknown>();
    const closing = held<null>();
    backend.answers.open_dialog = () => next.promise;
    backend.answers.close_window = async () => { await closing.promise; throw new Error('could not close'); };
    $('open').click();
    await settle();
    backend.events['close-requested']();
    await until(() => asked().includes('close_window'));
    next.resolve(doc('b.md', '# B'));
    await until(() => shown() === '# B');
    closing.resolve(null);
    await until(() => $('banner').textContent?.includes('could not close') === true);
    expect(editor.locked).toBe(false);
  });

  it.each(['save', 'discard', 'cancel'])('asks about unsaved text while another file is being read (%s)', async (choice) => {
    backend.answers.open_pending = () => doc('a.md', '# A', undefined, 'C:\\docs\\a.md');
    await boot();
    edit();
    press('Enter');
    const text = shown();
    backend.answers.open_dialog = () => held<unknown>().promise;
    $('open').click();
    await settle();
    answerConfirm('discard');
    await settle();
    backend.calls.length = 0;
    backend.events['close-requested']();
    expect(($('confirm') as HTMLDialogElement).open).toBe(true);
    answerConfirm(choice);
    if (choice === 'cancel') await settle();
    else await until(() => asked().includes('close_window'));
    expect(asked().includes('close_window')).toBe(choice !== 'cancel');
    expect(backend.calls.filter(({ command }) => command === 'save').map(({ args }) => args?.text)).toEqual(choice === 'save' ? [text] : []);
    (await import('./documents')).flushRender();
  });

  it('keeps the window editable if the host cannot close it', async () => {
    await boot();
    const { editor } = await import('./panes');
    backend.answers.close_window = async () => { throw new Error('could not close'); };
    backend.events['close-requested']();
    await until(() => $('banner').textContent?.includes('could not close') === true);
    expect(editor.locked).toBe(false);
  });

  it.each(['undo', 'open another document'])('rechecks the document if the user chooses to %s while closing', async (action) => {
    const lastRead = held<null>();
    backend.answers.open_pending = () => doc('a.md', '# A', undefined, 'C:\\docs\\a.md');
    backend.answers.mark_read = () => lastRead.promise;
    await boot();
    await until(() => asked().includes('mark_read'));
    backend.events['close-requested']();

    if (action === 'undo') {
      edit();
      press('Enter');
      expect(shown()).not.toBe('# A');
      press('z', { ctrlKey: true });
      expect(shown()).toBe('# A');
    } else {
      backend.answers.open_dialog = () => doc('b.md', '# B');
      $('open').click();
      await until(() => shown() === '# B');
    }
    lastRead.resolve(null);
    if (action === 'undo') await until(() => asked().includes('close_window'));
    else {
      // A second request should be allowed once the first one has been cancelled.
      await settle();
      expect(asked()).not.toContain('close_window');
      backend.events['close-requested']();
      await until(() => asked().includes('close_window'));
    }
    expect(($('confirm') as HTMLDialogElement).open).toBe(false);
    (await import('./documents')).flushRender();
  });
});

describe('a preview that crashed', () => {
  const crash = () => backend.events['preview-crashed']();
  const calls = () => sent.map(({ call }) => call);
  const withPath = { ...doc('a.md', '# A'), path: 'C:\\docs\\a.md' };
  const banner = () => ($('banner').hidden ? '' : $('banner').textContent!);
  const texts = () => sent.filter(({ call }) => call === 'setContent').map(({ args }) => args[0]);
  /** Typed text is drawn after 200 ms. */
  const longerThanTypingWaits = () => new Promise((resolve) => setTimeout(resolve, 300));

  it('comes back with the document, the search and the reading place', async () => {
    backend.answers.open_pending = () => withPath;
    backend.answers.workspace_state = () => ({ folder: null, error: null });
    await boot();
    fromPreview('renderComplete');
    fromPreview('readingPositionSaved', { base: withPath.baseUrl, anchors: [], ratio: 0.5 });
    (await import('./findbar')).openFind();
    ($('find') as HTMLInputElement).value = 'word';
    sent.length = 0;
    crash();
    expect(sent).toEqual([]);
    fromPreview('ready');
    expect(calls()).toEqual(expect.arrayContaining(['setBaseURL', 'setTheme', 'setContent', 'search']));
    expect(calls().indexOf('search')).toBeGreaterThan(calls().indexOf('setContent'));
    expect(sent).toContainEqual({ call: 'search', args: ['word', false] });
    fromPreview('renderComplete');
    expect(sent.at(-1)).toEqual({ call: 'restoreReadingPosition', args: [expect.objectContaining({ ratio: 0.5 })] });
    expect(banner()).toBe('');
  });

  it('gets one try from a change on disk, not another from the edit that brought it in', async () => {
    backend.answers.open_pending = () => withPath;
    await boot();
    const { preview } = await import('./panes');
    sent.length = 0;
    backend.answers.reload = () => ({ ...withPath, text: '# changed' });
    backend.events['document-changed']();
    await until(() => texts().length > 0);
    await longerThanTypingWaits();
    expect(texts()).toEqual(['# changed']);
    const { flushRender } = await import('./documents');
    flushRender();
    expect(texts(), 'nothing is left to draw before an export').toEqual(['# changed']);

    backend.answers.reload = () => ({ ...withPath, text: '# changed again' });
    backend.events['document-changed']();
    await settle();
    for (let i = 0; i < 4; i++) crash();
    expect(preview.isStopped).toBe(true);
    await longerThanTypingWaits();
    expect(preview.isStopped, 'nobody edited').toBe(true);
  });

  it('draws a document opened over a fresh edit once', async () => {
    await boot();
    const { editor } = await import('./panes');
    editor.update('# typed');
    sent.length = 0;
    backend.answers.open_dialog = () => doc('b.md', '# B');
    $('open').click();
    await settle();
    answerConfirm('discard');
    await until(() => texts().length > 0);
    await longerThanTypingWaits();
    expect(texts()).toEqual(['# B']);
  });

  it('is tried again for an edit that a Save As overtook', async () => {
    backend.answers.open_pending = () => withPath;
    await boot();
    const { saveAs } = await import('./documents');
    const { editor, preview } = await import('./panes');
    for (let i = 0; i < 4; i++) crash();
    editor.update('# typed');
    backend.answers.save_as = () => ({ ...withPath, name: 'b.md', path: 'C:\\docs\\b.md', text: '# typed' });
    await saveAs();
    expect(backend.calls.map(({ command }) => command)).toContain('save_as');
    expect(preview.isStopped, 'a save alone is no reason').toBe(true);
    await longerThanTypingWaits();
    expect(preview.isStopped).toBe(false);
  });

  it.each([
    ['after the file changed', async () => {
      backend.answers.reload = () => ({ ...withPath, text: '# changed' });
      for (let i = 0; i < 4; i++) crash();
      backend.events['document-changed']();
    }],
    ['after a crash', async () => crash()],
    ['with a document opened meanwhile', async () => { crash(); $('open').click(); }],
  ])('has the text on the page before it is exported or printed, %s', async (_when, load) => {
    backend.answers.open_pending = () => withPath;
    await boot();
    const { exportHTML, print } = await import('./output');
    sent.length = 0;
    await load();
    await settle();
    exportHTML();
    fromPreview('ready');
    const order = calls().filter((call) => ['setBaseURL', 'setMathOptions', 'setContent', 'getHTML', 'print'].includes(call));
    expect(order.at(-1)).toBe('getHTML');
    const [id, revision] = sent.filter(({ call }) => call === 'getHTML').at(-1)!.args;
    fromPreview('documentHTML', { id, revision, html: '' });
    await until(() => asked().includes('save_html'));
    print();
    const [printId, printRevision] = sent.filter(({ call }) => call === 'getHTML').at(-1)!.args;
    fromPreview('documentHTML', { id: printId, revision: printRevision, html: '' });
    expect(calls().at(-1)).toBe('print');
    for (const needed of ['setBaseURL', 'setMathOptions', 'setContent']) expect(order).toContain(needed);
  });

  it('stays away when it crashes over and over, until it is asked for', async () => {
    backend.answers.open_pending = () => withPath;
    backend.answers.reload = () => withPath;
    await boot();
    const { save, userReload } = await import('./documents');
    const stop = () => {
      for (let i = 0; i < 4; i++) {
        crash();
        fromPreview('ready');
      }
      crash();
      expect(banner()).toContain('The preview keeps crashing');
      sent.length = 0;
    };
    const drawn = () => {
      fromPreview('ready');
      return calls().filter((call) => call === 'setContent').length;
    };
    const { preview } = await import('./panes');
    stop();
    await save();
    expect(preview.isStopped, 'saving is no reason to draw').toBe(true);
    document.querySelector<HTMLElement>('#banner button')?.click();
    expect(preview.isStopped).toBe(false);
    expect(drawn()).toBe(1);
    stop();
    await userReload();
    expect(preview.isStopped).toBe(false);
    expect(drawn()).toBe(1);
    stop();
    // Another program changed the file, perhaps what the preview crashed on.
    backend.answers.reload = () => ({ ...withPath, text: '# fixed' });
    backend.events['document-changed']();
    await settle();
    expect(preview.isStopped).toBe(false);
    expect(drawn()).toBe(1);
    stop();
    $('open').click();
    await settle();
    expect(preview.isStopped).toBe(false);
    expect(drawn()).toBe(1);
  });

  it('is tried again when the text is edited, which may remove the cause', async () => {
    backend.answers.open_pending = () => withPath;
    await boot();
    const { editor, preview } = await import('./panes');
    for (let i = 0; i < 4; i++) {
      crash();
      fromPreview('ready');
    }
    crash();
    expect(preview.isStopped).toBe(true);
    sent.length = 0;
    editor.update('# without the cause');
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(preview.isStopped).toBe(false);
    expect(banner()).toBe('');
    fromPreview('ready');
    const drawn = sent.filter(({ call }) => call === 'setContent');
    expect(drawn).toEqual([{ call: 'setContent', args: ['# without the cause', undefined, expect.any(String)] }]);

    // A message that took the place of the one about the preview is not lost.
    for (let i = 0; i < 4; i++) crash();
    expect(preview.isStopped).toBe(true);
    const { report } = await import('./banner');
    report('the file changed');
    editor.update('# more');
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(preview.isStopped).toBe(false);
    expect(banner()).toContain('the file changed');
  });
});

it('finds a localized command by its English title without duplicating it', async () => {
  localStorage.setItem('language', 'zh-Hans');
  await boot();
  const { openPalette } = await import('./palette');
  openPalette();
  for (const query of ['Open File', '打开文件']) {
    typeIn('paletteInput', query);
    expect(document.querySelector('#paletteList')?.textContent).toContain('打开文件');
    const labels = [...document.querySelectorAll('#paletteList .palette-item span:first-child')];
    expect(labels.filter(label => label.textContent === '打开文件…')).toHaveLength(1);
  }
  // The visible GitHub Light theme precedes English-only matches like Settings.
  typeIn('paletteInput', 'g');
  expect(document.querySelector('#paletteList .palette-item')?.textContent).toContain('GitHub Light');
  expect(document.querySelector('#paletteList')?.textContent).toContain('设置');
});

it('the menus call printing by one name and lead to the help', async () => {
  await start('# A');
  backend.answers.new_document = () => doc('', '');
  $('exportButton').click();
  const labels = [...document.querySelectorAll('#exportMenu button')].map((button) => button.textContent);
  expect(labels.at(-1)).toBe($('menuPrint').textContent);
  $('appMenuButton').click();
  const help = $('menuHelp').textContent!;
  expect(help).toContain('quikan');
  $('menuHelp').click();
  await until(() => $('title').textContent!.includes(help));
  expect($('appMenu').hidden).toBe(true);
});

describe('help', () => {
  const helpFor = async (language: string) => {
    localStorage.setItem('language', language);
    backend.answers.new_document = () => doc('', '');
    backend.answers.workspace_state = () => ({ folder: null, error: null });
    await boot();
    sent.length = 0;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F1' }));
    const { editor } = await import('./panes');
    for (let i = 0; i < 50 && !editor.text.startsWith('# quikan'); i++) await settle();
    const drawn = sent.filter(({ call }) => call === 'setContent').map(({ args }) => args[0] as string);
    return { editor, title: $('title').textContent!, text: editor.text, drawn };
  };

  it('opens with F1, in Windows wording, and cannot be typed over', async () => {
    const { editor, title, text, drawn } = await helpFor('en');
    expect(title).toBe('quikan Help');
    expect(drawn).toContain(text);
    expect(text).toContain('**Ctrl+O**');
    expect(text).toContain('this PC');
    expect(text.match(/[⌘⌥⇧⌃]|<mac>|<!--|Check for Updates/g)).toBeNull();
    expect(editor.locked).toBe(true);
    const { isDirty } = await import('./documents');
    expect(isDirty()).toBe(false);
    // Another document is an ordinary one again.
    $('open').click();
    await settle();
    expect($('title').textContent).toBe('a.md');
    expect(editor.locked).toBe(false);
  });

  it.each(['zh-Hans', 'zh-TW'])('is in Chinese for %s', async (language) => {
    const { text, title } = await helpFor(language);
    expect(text).toContain('**Ctrl+O** 打开文件');
    expect(title).toContain('quikan');
    expect(title).not.toBe('quikan Help');
  });
});

describe('reopening the last document', () => {
  beforeEach(() => {
    localStorage.removeItem('reopenLast');
    backend.answers = { open_pending: () => null, open_last_file: () => doc('last.md', '# Last') };
  });

  it('opens it when the launch asked for nothing', async () => {
    await boot();
    await until(() => sent.some(({ call, args }) => call === 'setContent' && args[0] === '# Last'));
  });

  it('lists the recent files again when there was nothing to reopen', async () => {
    backend.answers.open_last_file = () => null;
    await boot();
    await until(() => asked().lastIndexOf('recent_files') > asked().indexOf('open_last_file'));
  });

  it('is not asked for when the setting is off, which the checkbox stores', async () => {
    localStorage.setItem('reopenLast', '0');
    await boot();
    await settle();
    expect(asked()).not.toContain('open_last_file');
    const box = $('setReopenLast') as HTMLInputElement;
    $('settings').click();
    expect(box.checked).toBe(false);
    box.click();
    expect(localStorage.getItem('reopenLast')).toBe('1');
  });

  it('is not asked for when the launch opened a document', async () => {
    backend.answers.open_pending = () => doc('a.md', '# A');
    await boot();
    await settle();
    expect(asked()).not.toContain('open_last_file');
  });

  it('offers Open Folder on the welcome page', async () => {
    backend.answers = { open_pending: () => null, open_last_file: () => null };
    await boot();
    $('welcomeOpenFolder').click();
    await until(() => asked().includes('workspace_open_dialog'));
  });
});

describe('links out of the app', () => {
  it.each([
    ['defaultApps', 'default_apps'],
    ['menuReleases', 'releases'],
  ])('%s asks Rust to open a page by name', async (id, page) => {
    await boot();
    $(id).click();
    await until(() => asked().includes('open_page'));
    expect(backend.calls).toContainEqual({ command: 'open_page', args: { page } });
  });

  it('says so where it can be seen when a page does not open', async () => {
    await boot();
    backend.answers.open_page = () => Promise.reject('open_page_failed');
    $('menuSettings').click();
    expect($('settings').hasAttribute('open')).toBe(true);
    $('defaultApps').click();
    await until(() => $('banner').textContent!.includes('Could not open the page.'));
    expect($('settings').hasAttribute('open')).toBe(false);
  });
});

describe('the sizes of the panes', () => {
  it('come back as stored, and inside their limits', async () => {
    localStorage.setItem('sidebarWidth', '9999');
    localStorage.setItem('editorShare', '33');
    await boot();
    const { style } = document.documentElement;
    expect([style.getPropertyValue('--sidebar-width'), style.getPropertyValue('--editor-share')]).toEqual(['400px', '33']);
    localStorage.removeItem('sidebarWidth');
    localStorage.removeItem('editorShare');
  });
});
