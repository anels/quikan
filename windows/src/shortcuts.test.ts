// @vitest-environment jsdom
// Every keyboard shortcut, and the palette's hints for them.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { $, asked, backend, boot, doc, fromPreview, key, keyIn, press, sent, settle, start, typeIn, until } from './testing/app';

beforeAll(boot);

const size = () => Number($('fontSizeValue').textContent);
const calls = () => sent.map(({ call }) => call);
const dialogOpen = (id: string) => ($(id) as HTMLDialogElement).open;
const find = $.bind(null, 'findbar');

const ctrl = { ctrlKey: true };
const ctrlShift = { ctrlKey: true, shiftKey: true };
const ctrlAlt = { ctrlKey: true, altKey: true };

describe('with a document open', () => {
  beforeEach(async () => {
    localStorage.removeItem('sidebar');
    await start('one one');
    backend.answers.new_document = () => doc('', '');
    backend.answers.reload = () => doc('a.md', 'one one');
  });

  it.each([
    ['o', ctrl, 'open_dialog'],
    ['o', ctrlShift, 'workspace_open_dialog'],
    ['n', ctrl, 'new_document'],
    ['n', ctrlShift, 'new_document'],
    ['s', ctrl, 'save'],
    ['s', ctrlShift, 'save_as'],
    ['F5', {}, 'reload'],
    ['F5', ctrl, 'reload'],
    ['r', ctrl, 'reload'],
    ['r', ctrlShift, 'reload'],
  ])('%s %o asks the host to %s', async (name, init, command) => {
    expect(key(name, init)).toBe(false);
    await until(() => asked().includes(command));
  });

  it('Ctrl+Alt+P prints, and AltGr+P types', () => {
    expect(key('p', ctrlAlt)).toBe(false);
    expect(calls()).toEqual(['getHTML']);
    const [id, revision, onlyPrint] = sent[0].args;
    expect(onlyPrint).toBe(true);
    fromPreview('documentHTML', { id, revision, html: '' });
    expect(calls()).toEqual(['getHTML', 'print']);
    expect(key('p', { ...ctrlAlt, modifierAltGraph: true })).toBe(true);
    expect(calls()).toEqual(['getHTML', 'print']);
  });

  it('Alt with an arrow goes to the next or previous heading', () => {
    key('ArrowDown', { altKey: true });
    key('ArrowUp', { altKey: true });
    expect(sent).toEqual([{ call: 'scrollHeading', args: [1] }, { call: 'scrollHeading', args: [-1] }]);
  });

  it('Ctrl+E shows and hides the editor', () => {
    const editing = () => document.body.classList.contains('editing');
    key('e', ctrl);
    expect(editing()).toBe(true);
    key('e', ctrl);
    expect(editing()).toBe(false);
  });

  it('Ctrl+F finds, Ctrl+H replaces, F3 and Ctrl+G move, Escape closes', () => {
    key('f', ctrl);
    expect(find().hidden).toBe(false);
    typeIn('find', 'one');
    key('F3'); // searches at once, and that goes to the first match
    sent.length = 0;
    for (const [name, init] of [['F3', {}], ['F3', { shiftKey: true }], ['g', ctrl], ['g', ctrlShift]] as const) key(name, init);
    expect(calls().filter((call) => /Next|Previous/.test(call)))
      .toEqual(['searchNext', 'searchPrevious', 'searchNext', 'searchPrevious']);
    expect(key('Escape')).toBe(false);
    expect(find().hidden).toBe(true);
    expect(key('Escape')).toBe(true);
    key('h', ctrl);
    expect(find().hidden).toBe(false);
    key('Escape');
  });

  it('Ctrl+Shift+F searches the folder and Ctrl+Shift+L hides the sidebar', () => {
    key('f', ctrlShift);
    expect($('searchPane').hidden).toBe(false);
    expect(document.activeElement).toBe($('workspaceSearch'));
    key('l', ctrlShift);
    expect(document.body.classList.contains('no-sidebar')).toBe(true);
    key('f', ctrlShift);
    expect(document.body.classList.contains('no-sidebar')).toBe(false);
    // Plain Ctrl+L belongs to the web view.
    expect(key('l', ctrl)).toBe(true);
    $('tabOutline').click();
  });

  it('Ctrl with +, = and - zooms, and 0 resets', () => {
    const before = size();
    key('+', ctrlShift);
    key('=', ctrl);
    expect(size()).toBe(before + 2);
    key('-', ctrl);
    expect(size()).toBe(before + 1);
    key('0', ctrl);
    expect(size()).toBe(16);
  });

  it('Ctrl+Shift+P and Ctrl+Shift+E export, and the export menu lists PDF first', async () => {
    sent.length = 0;
    key('p', ctrlShift);
    key('E', ctrlShift);
    await until(() => calls().includes('getHTML'));
    expect(asked()).not.toContain('workspace_files');
    expect($('quickOpenOverlay').hidden).toBe(true);
    expect(document.body.classList.contains('editing')).toBe(false);
    $('exportButton').click();
    expect([...document.querySelectorAll('#exportMenu button')].map((item) => item.textContent)).toEqual(['Export as PDF…', 'Export as HTML…', 'Print…']);
    $('exportButton').click();
  });

  it('the buttons tell their keys', () => {
    expect(['sidebarToggle', 'back', 'forward', 'new', 'open', 'save', 'edit', 'larger', 'themeButton'].map((id) => $(id).title)).toEqual([
      'Toggle Sidebar (Ctrl+Shift+L)', 'Back (Alt+←)', 'Forward (Alt+→)', 'New File (Ctrl+N)', 'Open File… (Ctrl+O)',
      'Save (Ctrl+S)', 'Toggle Editor Mode (Ctrl+E)', 'Increase Font Size (Ctrl++)', 'Theme',
    ]);
    expect($('save').getAttribute('aria-label')).toBe('Save');
  });

  it('Ctrl+P opens quick open', () => {
    key('p', ctrl);
    expect($('quickOpenOverlay').hidden).toBe(false);
    keyIn('quickOpenInput', 'Escape');
  });

  // Russian: the key's own character is Cyrillic, its place is the Latin one.
  it.each([
    ['ы', 'KeyS', ctrl, 'save'],
    ['Ы', 'KeyS', ctrlShift, 'save_as'],
    ['щ', 'KeyO', ctrl, 'open_dialog'],
    ['к', 'KeyR', ctrl, 'reload'],
  ])('Ctrl+%s (%s) %o asks the host to %s', async (name, code, init, command) => {
    expect(key(name, { code, ...init })).toBe(false);
    await until(() => asked().includes(command));
  });

  it('opens the palette and the settings on a layout without Latin letters', () => {
    key('л', { code: 'KeyK', ...ctrl });
    expect($('paletteOverlay').hidden).toBe(false);
    keyIn('paletteInput', 'Escape');
    key('б', { code: 'Comma', ...ctrl });
    expect(dialogOpen('settings')).toBe(true);
    ($('settings') as HTMLDialogElement).open = false;
  });

  it('goes by the character where the layout has Latin letters', async () => {
    // Turkish F has ğ where E is on a US keyboard; Dvorak has o on KeyS and a comma on KeyW.
    expect(key('ğ', { code: 'KeyE', ...ctrl })).toBe(true);
    expect(document.body.classList.contains('editing')).toBe(false);
    key('o', { code: 'KeyS', ...ctrl });
    await settle();
    expect(asked()).toEqual(['open_dialog', 'recent_files']);
    key(',', { code: 'KeyW', ...ctrl });
    expect(dialogOpen('settings')).toBe(true);
    ($('settings') as HTMLDialogElement).open = false;
  });

  it('1 to 9 go to that heading while the outline is on screen and nothing is being typed', async () => {
    fromPreview('headingsExtracted', [
      { level: 1, title: 'Night', anchor: 'night' },
      { level: 2, title: 'Gear', anchor: 'gear' },
      { level: 1, title: 'Stars', anchor: 'stars' },
    ]);
    const jumps = () => sent.filter(({ call }) => call === 'scrollToAnchor').map(({ args }) => args);
    sent.length = 0;
    expect([key('3'), key('1')]).toEqual([false, false]);
    expect(jumps()).toEqual([['stars', true], ['night', true]]);

    // It counts the headings of the document, whatever the filter leaves.
    typeIn('tocFilter', 'stars');
    sent.length = 0;
    key('2');
    expect(jumps()).toEqual([['gear', true]]);
    typeIn('tocFilter', '');

    sent.length = 0;
    fromPreview('key', { key: '2', ctrlKey: false, shiftKey: false, altKey: false });
    expect(jumps()).toEqual([['gear', true]]);

    sent.length = 0;
    expect([key('0'), key('4'), key('2', { shiftKey: true }), key('2', { altKey: true })]).toEqual([true, true, true, true]);
    $('tocFilter').focus();
    expect(keyIn('tocFilter', '2')).toBe(true);
    $('tocFilter').blur();
    key('e', ctrl);
    document.querySelector<HTMLElement>('#editor .cm-content')!.focus();
    press('2');
    (document.activeElement as HTMLElement).blur();
    key('e', ctrl);
    $('tabFiles').click();
    expect(key('2')).toBe(true);
    $('tabOutline').click();
    $('sidebarToggle').click();
    expect(key('2')).toBe(true);
    $('sidebarToggle').click();
    expect(jumps()).toEqual([]);
    expect(key('2')).toBe(false);
  });

  it('zooms where the digit row types letters', () => {
    // Thai Kedmanee.
    const before = size();
    key('ช', { code: 'Equal', ...ctrl });
    expect(size()).toBe(before + 1);
    key('ข', { code: 'Minus', ...ctrl });
    expect(size()).toBe(before);
    key('ช', { code: 'Equal', ...ctrl });
    key('จ', { code: 'Digit0', ...ctrl });
    expect(size()).toBe(16);
  });

  // The web view's own reload would throw the unsaved text away.
  it.each(['paletteOverlay', 'quickOpenOverlay', 'settings', 'confirm'])('no key reloads the page behind %s', async (id) => {
    const show = (open: boolean) => {
      if (id.endsWith('Overlay')) $(id).hidden = !open;
      else ($(id) as HTMLDialogElement).open = open;
    };
    show(true);
    const reloads = [['F5', {}], ['F5', ctrl], ['r', ctrl], ['R', ctrlShift], ['к', { code: 'KeyR', ...ctrl }]] as const;
    expect(reloads.map(([name, init]) => key(name, init))).toEqual(reloads.map(() => false));
    expect(key('r')).toBe(true);
    show(false);
    await settle();
    expect(asked()).toEqual([]);
  });

  it.each([['b', {}], ['b', ctrl], ['n', {}], ['n', ctrlAlt], ['s', { altKey: true }], ['F4', {}]])('leaves %s %o alone', async (name, init) => {
    expect(key(name, init)).toBe(true);
    await settle();
    expect(asked()).toEqual([]);
  });

  it('shows the shortcut of each command in the palette', () => {
    key('e', ctrl);
    key('k', ctrl);
    const rows = [...document.querySelectorAll('#paletteList .palette-item')].map((row) => [...row.children].map((part) => part.textContent));
    expect(rows.filter(([, hint]) => hint)).toEqual([
      ['New File', 'Ctrl+N'], ['Open File…', 'Ctrl+O'], ['Open Folder…', 'Ctrl+Shift+O'], ['Go to File', 'Ctrl+P'],
      ['Next Section', 'Alt+↓'], ['Previous Section', 'Alt+↑'],
      ['Save', 'Ctrl+S'], ['Save As…', 'Ctrl+Shift+S'], ['Reload', 'F5'], ['Print…', 'Ctrl+Alt+P'],
      ['Export as HTML…', 'Ctrl+Shift+E'], ['Export as PDF…', 'Ctrl+Shift+P'],
      ['Toggle Editor Mode', 'Ctrl+E'], ['Toggle Sidebar', 'Ctrl+Shift+L'], ['Find', 'Ctrl+F'], ['Replace', 'Ctrl+H'],
      ['Increase Font Size', 'Ctrl++'], ['Decrease Font Size', 'Ctrl+-'], ['Reset Font Size', 'Ctrl+0'], ['Settings…', 'Ctrl+,'], ['quikan Help', 'F1'],
    ]);
    keyIn('paletteInput', 'Escape');
  });
});
