// @vitest-environment jsdom
// The settings dialog: what each control shows, stores and changes.
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { $, backend, boot, doc, edit, fromPreview, key, keyIn, press, sent, settle, shown, start, typeIn } from './testing/app';

const installed = [
  { name: 'Arial', monospaced: false }, { name: 'Consolas', monospaced: true },
  { name: 'Georgia', monospaced: false }, { name: 'Meiryo', monospaced: false },
];

beforeAll(async () => {
  await boot();
  backend.answers.list_fonts = () => installed;
  $('menuSettings').click();
  await settle();
});

const input = (id: string) => $(id) as HTMLInputElement;
const open = () => {
  $('appMenuButton').click();
  $('menuSettings').click();
};
/** Sets a control the way a user does, with the event its kind sends. */
const change = (id: string, value: string | boolean) => {
  if (typeof value === 'boolean') input(id).checked = value;
  else input(id).value = value;
  const live = $(id).tagName === 'INPUT' && typeof value === 'string';
  $(id).dispatchEvent(new Event(live ? 'input' : 'change'));
};

beforeEach(async () => {
  ($('settings') as HTMLDialogElement).open = false;
  localStorage.clear();
  await start('# A');
});

it.each([
  ['setLanguage', 'de', 'language', 'de', []],
  ['setAutoReload', false, 'autoReload', '0', []],
  ['setOpenMode', 'editor', 'openMode', 'editor', []],
  ['setReadingLineHeight', '1.9', 'readingLineHeight', '1.9', ['setReadingStyle']],
  ['setParagraphSpacing', 'compact', 'paragraphSpacing', 'compact', ['setReadingStyle']],
  ['setWrapCodeBlocks', true, 'wrapCodeBlocks', '1', ['setReadingStyle']],
  ['setRememberReadingPosition', false, 'rememberReadingPosition', '0', ['cancelReadingSave']],
  ['setEditorFont', 'Consolas', 'editorFont', 'Consolas', []],
  ['setSyncScrolling', false, 'syncScrolling', '0', ['setScrollSyncEnabled']],
  ['setLightTheme', 'one-light', 'lightTheme', 'one-light', ['setTheme']],
  ['setDarkTheme', 'nord', 'darkTheme', 'nord', ['setTheme']],
  ['setTheme', 'dracula', 'theme', 'dracula', ['setTheme']],
  ['setFontSize', '20', 'fontSize', '20', ['setFontSize']],
  ['setPageWidth', '900', 'pageWidth', '900', ['setPageWidth']],
  ['setPageWidthUnlimited', true, 'pageWidthUnlimited', '1', ['setPageWidth']],
  ['setBodyFont', 'Georgia', 'bodyFont', 'Georgia', ['setFonts']],
  ['setHeadingFont', 'Georgia', 'headingFont', 'Georgia', ['setFonts']],
  ['setCodeFont', 'Consolas', 'codeFont', 'Consolas', ['setFonts']],
  ['setPaper', 'a3', 'paper', 'a3', []],
  ['setMathBrackets', true, 'mathBrackets', '1', ['setMathOptions', 'setContent']],
  ['setFrontMatter', true, 'frontMatter', '1', ['setFrontMatterShown', 'setContent']],
])('%s set to %j is stored and applied', (id, value, key, stored, calls) => {
  open();
  change(id, value);
  expect(localStorage.getItem(key)).toBe(stored);
  expect([...new Set(sent.map(({ call }) => call))]).toEqual(expect.arrayContaining(calls));
  if (calls.length === 0) expect(sent).toEqual([]);
});

it('shows what is stored', () => {
  const stored = {
    language: 'de', autoReload: '0', theme: 'nord', lightTheme: 'one-light', darkTheme: 'dracula', fontSize: '20', pageWidth: '900',
    pageWidthUnlimited: '0', bodyFont: 'Georgia', headingFont: 'Arial', codeFont: 'Consolas', mathBrackets: '1', frontMatter: '1',
  };
  for (const [key, value] of Object.entries(stored)) localStorage.setItem(key, value);
  open();
  expect(['setLanguage', 'setTheme', 'setLightTheme', 'setDarkTheme', 'setFontSize', 'setPageWidth', 'setBodyFont', 'setHeadingFont', 'setCodeFont']
    .map((id) => input(id).value)).toEqual(['de', 'nord', 'one-light', 'dracula', '20', '900', 'Georgia', 'Arial', 'Consolas']);
  expect(['setAutoReload', 'setFollowSystem', 'setPageWidthUnlimited', 'setMathBrackets', 'setFrontMatter'].map((id) => input(id).checked))
    .toEqual([false, false, false, true, true]);
  expect(['setFontSizeValue', 'setPageWidthValue'].map((id) => $(id).textContent)).toEqual(['20px', '900px']);
});

it('labels the sliders as they move, and an unlimited width has none', () => {
  open();
  change('setFontSize', '21');
  change('setPageWidth', '940');
  expect(sent.at(-1)).toEqual({ call: 'setPageWidth', args: [940] });
  expect(['setFontSizeValue', 'setPageWidthValue'].map((id) => $(id).textContent)).toEqual(['21px', '940px']);
  expect(input('setPageWidth').disabled).toBe(false);
  change('setPageWidthUnlimited', true);
  expect($('setPageWidthValue').textContent).toBe('');
  expect(input('setPageWidth').disabled).toBe(true);
  expect(sent.at(-1)).toEqual({ call: 'setPageWidth', args: [null] });
});

it('sends a chosen font before the fallbacks', () => {
  open();
  change('setBodyFont', 'Georgia');
  expect(sent.at(-1)).toEqual({ call: 'setFonts', args: [expect.objectContaining({ body: expect.stringMatching(/^"Georgia", /) })] });
});

it('swaps the light and dark choices for a single theme when it stops following the system', () => {
  open();
  expect([$('lightDark').hidden, $('fixedThemeRow').hidden]).toEqual([false, true]);
  change('setFollowSystem', false);
  expect(localStorage.getItem('theme')).toBe('github-light');
  expect([$('lightDark').hidden, $('fixedThemeRow').hidden]).toEqual([true, false]);
  expect(input('setTheme').value).toBe('github-light');
  change('setFollowSystem', true);
  expect(localStorage.getItem('theme')).toBe('system');
});

it('reverts the appearance to what it was when the dialog opened', () => {
  const chosen = {
    theme: 'nord', lightTheme: 'one-light', darkTheme: 'dracula', fontSize: '20', pageWidth: '900',
    pageWidthUnlimited: '1', bodyFont: 'Georgia', headingFont: 'Arial', codeFont: 'Consolas',
  };
  for (const [key, value] of Object.entries(chosen)) localStorage.setItem(key, value);
  open();
  change('setTheme', 'github-light');
  change('setFollowSystem', true);
  change('setLightTheme', 'github-light');
  change('setDarkTheme', 'github-dark');
  change('setFontSize', '12');
  change('setPageWidthUnlimited', false);
  change('setPageWidth', '500');
  for (const id of ['setBodyFont', 'setHeadingFont', 'setCodeFont']) change(id, 'Meiryo');
  change('setFrontMatter', true);
  sent.length = 0;
  $('revertAppearance').click();

  expect(Object.fromEntries(Object.keys(chosen).map((key) => [key, localStorage.getItem(key)]))).toEqual(chosen);
  expect(localStorage.getItem('frontMatter')).toBe('1');
  expect(sent).toEqual(expect.arrayContaining([
    { call: 'setTheme', args: ['nord', true] },
    { call: 'setFontSize', args: [20] },
    { call: 'setPageWidth', args: [null] },
    { call: 'setFonts', args: [expect.objectContaining({ body: expect.stringMatching(/^"Georgia", /) })] },
  ]));
  expect(['setTheme', 'setFontSize', 'setPageWidth', 'setBodyFont'].map((id) => input(id).value)).toEqual(['nord', '20', '900', 'Georgia']);
  expect($('fixedThemeRow').hidden).toBe(false);
});

it('reverts to the start of this visit, not of an earlier one', () => {
  open();
  change('setFontSize', '20');
  ($('settings') as HTMLDialogElement).open = false;
  open();
  change('setFontSize', '25');
  $('revertAppearance').click();
  expect(localStorage.getItem('fontSize')).toBe('20');
});

const panes = () => ['general', 'appearance', 'reading', 'editor', 'markdown'].filter((name) => !$(`settings-${name}`).hidden);

it('opens on the tab used last', () => {
  open();
  expect(panes()).toEqual(['general']);
  document.querySelector<HTMLElement>('.settings-tab[data-tab="markdown"]')!.click();
  expect(panes()).toEqual(['markdown']);
  ($('settings') as HTMLDialogElement).open = false;
  open();
  expect(panes()).toEqual(['markdown']);
});

it('opens on the first tab when the stored one does not exist', () => {
  localStorage.setItem('settingsTab', 'fonts');
  open();
  expect(panes()).toEqual(['general']);
});

it('offers the installed fonts, the monospaced ones first for code', async () => {
  open();
  await settle();
  const names = (id: string) => [...($(id) as HTMLSelectElement).options].map((option) => option.value);
  expect(names('setBodyFont')).toEqual(['', 'Arial', 'Consolas', 'Georgia', 'Meiryo']);
  expect(names('setCodeFont')).toEqual(['', 'Consolas', 'Arial', 'Georgia', 'Meiryo']);
});

it('keeps a chosen font that is no longer installed', async () => {
  localStorage.setItem('bodyFont', 'Gone Sans');
  open();
  await settle();
  expect(input('setBodyFont').value).toBe('Gone Sans');
  expect(localStorage.getItem('bodyFont')).toBe('Gone Sans');
});

it('groups the code fonts, and lists a chosen one once', async () => {
  localStorage.setItem('codeFont', 'Consolas');
  open();
  await settle();
  const groups = [...$('setCodeFont').querySelectorAll('optgroup')]
    .map((part) => [part.label, [...part.children].map((option) => option.textContent)]);
  expect(groups).toEqual([['Monospaced', ['Consolas']], ['Other fonts', ['Arial', 'Georgia', 'Meiryo']]]);
  expect([...(input('setCodeFont') as unknown as HTMLSelectElement).options].filter((option) => option.value === 'Consolas')).toHaveLength(1);
});

it('shows a font installed since the last opening, and keeps the list when listing fails', async () => {
  backend.answers.list_fonts = () => [...installed, { name: 'Zed Mono', monospaced: true }];
  open();
  await settle();
  const names = () => [...(input('setBodyFont') as unknown as HTMLSelectElement).options].map((option) => option.value);
  expect(names()).toContain('Zed Mono');
  ($('settings') as HTMLDialogElement).open = false;
  backend.answers.list_fonts = () => { throw 'no DirectWrite'; };
  open();
  await settle();
  expect(names()).toContain('Zed Mono');
  expect($('banner').textContent).toContain('no DirectWrite');
});

it('selects the installed spelling of a name typed in another case', async () => {
  localStorage.setItem('bodyFont', 'georgia');
  backend.answers.list_fonts = () => installed;
  open();
  await settle();
  expect(input('setBodyFont').value).toBe('Georgia');
  expect([...(input('setBodyFont') as unknown as HTMLSelectElement).options]).toHaveLength(installed.length + 1);
  expect(localStorage.getItem('bodyFont')).toBe('georgia');
});

it('navigates all five tabs with the keyboard, with a single tab stop', () => {
  open();
  for (const name of ['appearance', 'reading', 'editor', 'markdown', 'general']) {
    keyIn(document.activeElement!.id, 'ArrowRight');
    expect(panes()).toEqual([name]);
    expect(document.activeElement).toBe($('tab-' + name));
    expect(document.querySelectorAll('.settings-tab[tabindex="0"]')).toHaveLength(1);
    expect(document.activeElement?.getAttribute('aria-selected')).toBe('true');
  }
  expect($('settings-reading').contains($('setTrackChanges'))).toBe(true);
  expect($('settings-markdown').contains($('setPaper'))).toBe(true);
});

it('resets only the selected page and keeps privacy, history and language', () => {
  open();
  change('setOpenMode', 'last');
  change('setLanguage', 'de');
  change('setReopenLast', false);
  change('setAutoReload', false);
  change('setPaper', 'a3');
  change('setMathBrackets', true);
  change('setRememberReadingPosition', false);
  localStorage.setItem('trackChanges', '0');
  localStorage.setItem('readingPositions', '{}');
  change('setParagraphSpacing', 'relaxed');
  change('setReadingLineHeight', '2');
  change('setWrapCodeBlocks', true);
  fromPreview('ready');
  expect(sent).toContainEqual({ call: 'setReadingStyle', args: [{ lineHeight: 2, paragraphSpacing: 'relaxed', wrapCodeBlocks: true }] });
  expect($('restoreDefaults').textContent).toBe('Reset Open Mode and Auto-Reload');
  $('restoreDefaults').click();
  expect(input('setOpenMode').value).toBe('reading');
  expect(input('setAutoReload').checked).toBe(true);
  expect(input('setReopenLast').checked).toBe(false);
  expect(input('setLanguage').value).toBe('de');
  expect(input('setParagraphSpacing').value).toBe('relaxed');
  $('tab-reading').click();
  expect($('restoreDefaults').textContent).toBe('Reset Layout and Outline');
  $('restoreDefaults').click();
  expect(sent.at(-1)).toEqual({ call: 'setReadingStyle', args: [{ lineHeight: 1.6, paragraphSpacing: 'normal', wrapCodeBlocks: false }] });
  expect(input('setTrackChanges').checked).toBe(false);
  expect(input('setRememberReadingPosition').checked).toBe(false);
  expect(localStorage.getItem('readingPositions')).toBe('{}');
  expect(input('setPaper').value).toBe('a3');
  $('tab-markdown').click();
  expect($('restoreDefaults').textContent).toBe('Reset This Tab');
  $('restoreDefaults').click();
  expect(input('setPaper').value).toBe('');
  expect(input('setMathBrackets').checked).toBe(false);
});

it('changes global themes without removing the toolbar override, even on reset', async () => {
  const { currentTheme } = await import('./settings');
  const pick = (id: string) => {
    $('themeButton').click();
    document.querySelector<HTMLButtonElement>(`#themeMenu [data-theme="${id}"]`)!.click();
  };
  pick('dracula');
  expect(localStorage.getItem('theme')).toBeNull();
  open();
  $('tab-appearance').click();
  expect($('windowThemeNote').hidden).toBe(false);
  change('setFollowSystem', false);
  expect(input('setTheme').value).toBe('github-light');
  change('setTheme', 'nord');
  expect(currentTheme().id).toBe('dracula');
  $('restoreDefaults').click();
  expect(input('setFollowSystem').checked).toBe(true);
  expect(currentTheme().id).toBe('dracula');
  $('settingsClose').click();
  pick('settings');
  expect(currentTheme().id).toBe('github-light');
});

it('updates the inherited editor size when switching panes', () => {
  open();
  $('tab-appearance').click();
  change('setFontSize', '25');
  $('tab-editor').click();
  expect(input('setEditorFontSize').disabled).toBe(true);
  expect(input('setEditorFontSize').value).toBe('25');
  expect($('setEditorFontSizeValue').textContent).toBe('25px');
  change('setFollowReadingSize', false);
  change('setEditorFontSize', '18');
  change('setFollowReadingSize', true);
  expect($('setEditorFontSizeValue').textContent).toBe('25px');
});

it('keeps unsaved text, selection and undo through live editor settings', async () => {
  const { editor } = await import('./panes');
  edit();
  press('Enter');
  editor.select(1, 3);
  open();
  change('setEditorFontSize', '20');
  change('setEditorWordWrap', false);
  expect(document.querySelector('.cm-lineWrapping')).toBeNull();
  expect(editor.selection).toMatchObject({ from: 1, to: 3 });
  expect(editor.text).toBe('\n# A');
  $('settingsClose').click();
  press('z', { ctrlKey: true });
  expect(editor.text).toBe('# A');
});

it('applies editor preferences across documents without changing the preview font', async () => {
  open();
  $('tab-editor').click();
  change('setEditorFont', 'Consolas');
  change('setFollowReadingSize', false);
  change('setEditorFontSize', '23');
  change('setEditorWordWrap', false);
  expect(localStorage.getItem('editorFontSize')).toBe('23');
  expect($('editor').style.getPropertyValue('--editor-font')).toMatch(/^"Consolas"/);
  expect($('editor').style.getPropertyValue('--editor-size')).toBe('23px');
  expect($('setEditorFontSizeValue').textContent).toBe('23px');
  expect(sent).toEqual([]);
  $('settingsClose').click();
  await start('next');
  expect(document.querySelector('.cm-lineWrapping')).toBeNull();
  open();
  $('restoreDefaults').click();
  expect(document.querySelector('.cm-lineWrapping')).not.toBeNull();
  expect(input('setFollowReadingSize').checked).toBe(true);
  expect(input('setEditorFontSize').disabled).toBe(true);
  expect($('editor').style.getPropertyValue('--editor-size')).toBe('');
});

it('keeps tasks editable with both directions of scroll sync off', async () => {
  await start('- [ ] task');
  const { editor } = await import('./panes');
  edit();
  open();
  change('setSyncScrolling', false);
  $('settingsClose').click();
  expect(sent.at(-1)).toEqual({ call: 'setScrollSyncEnabled', args: [false, false, true] });
  const scroll = vi.spyOn(editor, 'scrollToLine');
  editor.reportScroll();
  fromPreview('scrollSync', { line: 0 });
  expect(scroll).not.toHaveBeenCalled();
  expect(sent.map(({ call }) => call)).not.toContain('syncFromEditor');
  scroll.mockRestore();
  fromPreview('taskToggled', { line: 0, text: '- [ ] task', checked: true });
  expect(shown()).toBe('- [x] task');
});

it('limits digit shortcuts to outline headings while Find names deeper sections', async () => {
  await start('# A\n### Hidden\ncat\n## B');
  fromPreview('headingsExtracted', [
    { level: 1, title: 'A', anchor: 'a' }, { level: 3, title: 'Hidden', anchor: 'h' }, { level: 2, title: 'B', anchor: 'b' },
  ]);
  open();
  change('setOutlineMaxLevel', '2');
  $('settingsClose').click();
  expect($('toc').textContent).toBe('AB');
  typeIn('tocFilter', 'hidden');
  expect($('toc').textContent).toBe('AHidden');
  typeIn('tocFilter', '');
  key('2');
  expect(sent.at(-1)).toEqual({ call: 'scrollToAnchor', args: ['b', true] });
  key('f', { ctrlKey: true });
  typeIn('find', 'cat');
  await settle();
  keyIn('find', 'Enter');
  fromPreview('searchResultsChanged', { current: 1, total: 1, heading: 'h' });
  expect($('findSection').textContent).toBe('· Hidden');
  key('Escape');
});

it('confirms clearing saved places and cancels pending restores, including in other windows', async () => {
  const documents = await import('./documents');
  const { saveReadingPosition } = await import('./readingposition');
  const confirm = $('confirmClearPositions') as HTMLDialogElement;
  const path = '/a.md';
  saveReadingPosition(path, 'hash', { anchors: [], ratio: 0.6 });
  const file = doc('a.md', '# A', undefined, path);
  backend.answers.open_dialog = () => file;
  await documents.open('open_dialog');
  open();
  $('clearReadingPositions').click();
  expect(confirm.open).toBe(true);
  confirm.close('cancel');
  expect(localStorage.getItem('readingPositions')).toContain(path);
  $('clearReadingPositions').click();
  $('confirmClear').click();
  expect(localStorage.getItem('readingPositions')).toBeNull();
  expect(backend.calls.map(({ command }) => command)).not.toContain('forget_last_read');
  expect(sent.at(-1)?.call).toBe('cancelReadingSave');
  fromPreview('renderComplete');
  expect(sent.map(({ call }) => call)).not.toContain('restoreReadingPosition');
  const generation = localStorage.getItem('readingGeneration');
  expect(generation).toBeTruthy();
  const save = { base: file.baseUrl, anchors: [], ratio: 0.8 };
  fromPreview('readingPositionSaved', save);
  expect(localStorage.getItem('readingPositions')).toBeNull();
  fromPreview('ready');
  expect(sent).toContainEqual({ call: 'cancelReadingSave', args: [generation] });
  sent.length = 0;
  localStorage.setItem('readingGeneration', 'new');
  window.dispatchEvent(new StorageEvent('storage', { key: 'readingGeneration', newValue: 'new' }));
  expect(sent).toEqual([{ call: 'cancelReadingSave', args: ['new'] }]);
  fromPreview('readingPositionSaved', { ...save, generation });
  expect(localStorage.getItem('readingPositions')).toBeNull();
  fromPreview('readingPositionSaved', { ...save, generation: 'new' });
  expect(localStorage.getItem('readingPositions')).toContain(path);
});

it('rejects a saved restore when a remote clear precedes its storage event', async () => {
  const { open: openFile } = await import('./documents');
  const { saveReadingPosition } = await import('./readingposition');
  saveReadingPosition('/a.md', 'hash', { anchors: [], ratio: 0.6 });
  backend.answers.open_dialog = () => doc('a.md', '# A', undefined, '/a.md');
  await openFile('open_dialog');
  localStorage.removeItem('readingPositions');
  localStorage.setItem('readingGeneration', 'cleared');
  fromPreview('renderComplete');
  expect(sent.map(({ call }) => call)).not.toContain('restoreReadingPosition');
});

it('rechecks the generation after a queued save acquires the position lock', async () => {
  const file = doc('a.md', '# A', undefined, '/a.md');
  backend.answers.open_dialog = () => file;
  const documents = await import('./documents');
  await documents.open('open_dialog');
  const lock = vi.spyOn(navigator.locks, 'request');
  let queued: () => void = () => { throw new Error('no queued save'); };
  lock.mockImplementationOnce(async (_name, callback) => { queued = callback as () => void; });
  try {
    const save = { base: file.baseUrl, anchors: [], ratio: 0.5 };
    fromPreview('readingPositionSaved', save);
    open();
    $('clearReadingPositions').click();
    $('confirmClear').click();
    expect(lock.mock.calls.map(([name]) => name)).toEqual(['readingPositions', 'readingPositions']);
    queued();
    expect(localStorage.getItem('readingPositions')).toBeNull();
    fromPreview('readingPositionSaved', { ...save, generation: localStorage.getItem('readingGeneration') });
    expect(localStorage.getItem('readingPositions')).toContain('/a.md');
  } finally {
    lock.mockRestore();
  }
});

it('does not reuse an old confirmation when the dialog reopens while waiting for the lock', () => {
  open();
  localStorage.setItem('readingPositions', 'stored');
  const dialog = $('confirmClearPositions') as HTMLDialogElement;
  const lock = vi.spyOn(navigator.locks, 'request');
  let queued: () => void = () => { throw new Error('no queued clear'); };
  lock.mockImplementationOnce(async (_name, callback) => { queued = callback as () => void; });
  try {
    $('clearReadingPositions').click();
    $('confirmClear').click();
    dialog.close('cancel');
    $('clearReadingPositions').click();
    queued();
    expect(dialog.open).toBe(true);
    expect(localStorage.getItem('readingPositions')).toBe('stored');
    $('confirmClear').click();
    expect(localStorage.getItem('readingPositions')).toBeNull();
  } finally {
    lock.mockRestore();
  }
});

it('keeps a failed clear visible and retryable when cancellation cannot be stored', async () => {
  open();
  $('clearReadingPositions').click();
  const store = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new DOMException('Full', 'QuotaExceededError'); });
  try {
    $('confirmClear').click();
    await settle();
    expect(($('confirmClearPositions') as HTMLDialogElement).open).toBe(true);
    expect($('clearPositionsError').textContent).toContain('Full');
    $('confirmClear').click();
    expect(($('confirmClearPositions') as HTMLDialogElement).open).toBe(false);
    expect(localStorage.getItem('readingGeneration')).toBeTruthy();
  } finally {
    store.mockRestore();
  }
});

it('frees space for cancellation when clearing a full position store', () => {
  open();
  localStorage.setItem('readingPositions', 'stored');
  const set = Storage.prototype.setItem;
  const store = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
    if (key === 'readingGeneration' && this.getItem('readingPositions')) throw new DOMException('Full', 'QuotaExceededError');
    set.call(this, key, value);
  });
  try {
    $('clearReadingPositions').click();
    $('confirmClear').click();
    expect(localStorage.getItem('readingPositions')).toBeNull();
    expect(localStorage.getItem('readingGeneration')).toBeTruthy();
  } finally {
    store.mockRestore();
  }
});

it('opens files in the requested mode and remembers only manual changes', async () => {
  const { isEditing } = await import('./session');
  const { newDocument, open: openFile, reload, saveAs } = await import('./documents');
  open();
  change('setOpenMode', 'editor');
  $('settingsClose').click();
  expect(isEditing()).toBe(false);
  const file = doc('test.md', 'hello');
  backend.answers.open_dialog = () => file;
  await openFile('open_dialog');
  expect(isEditing()).toBe(true);
  expect(localStorage.getItem('lastEditing')).toBeNull();
  $('edit').click();
  backend.answers.reload = () => ({ ...file, text: 'new text' });
  await reload();
  expect(isEditing()).toBe(false);
  backend.answers.save_as = () => doc('saved.md', 'new text');
  await saveAs();
  expect(isEditing()).toBe(false);
  open();
  change('setOpenMode', 'last');
  $('settingsClose').click();
  backend.answers.new_document = () => doc('', '');
  await newDocument();
  expect(isEditing()).toBe(true);
  await start();
  expect(isEditing()).toBe(false);
  $('edit').click();
  await start();
  expect(isEditing()).toBe(true);
});

it('leaves stored positions untouched when disabled and still honors anchors and Back', async () => {
  const { open: openFile, goTo } = await import('./documents');
  const { saveReadingPosition } = await import('./readingposition');
  const path = '/article.md';
  saveReadingPosition(path, 'hash', { anchors: [], ratio: 0.6 });
  const before = localStorage.getItem('readingPositions');
  const file = doc('article.md', '# Title', undefined, path);
  backend.answers.open_dialog = () => file;
  await openFile('open_dialog');
  open();
  change('setRememberReadingPosition', false);
  $('settingsClose').click();
  fromPreview('renderComplete');
  fromPreview('readingPositionSaved', { base: file.baseUrl, anchors: [], ratio: 0.8 });
  await openFile('open_dialog');
  fromPreview('renderComplete');
  expect(sent.map(({ call }) => call)).not.toContain('restoreReadingPosition');
  expect(localStorage.getItem('readingPositions')).toBe(before);
  backend.answers.open_dialog = () => ({ ...file, anchor: 'title' });
  await openFile('open_dialog');
  fromPreview('renderComplete');
  expect(sent.at(-1)).toEqual({ call: 'scrollToAnchor', args: ['title'] });
  fromPreview('jumped', { base: file.baseUrl, anchors: [], ratio: 0.25 });
  await goTo('back');
  expect(sent.at(-1)).toMatchObject({ call: 'returnToPlace', args: [{ ratio: 0.25 }] });
});

it('applies global reading and editing changes from another window', () => {
  const update = (key: string, newValue: string) => {
    localStorage.setItem(key, newValue);
    window.dispatchEvent(new StorageEvent('storage', { key, newValue }));
  };
  fromPreview('headingsExtracted', [{ level: 3, title: 'Deep', anchor: 'h' }]);
  update('mathBrackets', '1');
  expect(sent.at(-2)?.call).toBe('setMathOptions');
  update('frontMatter', '1');
  expect(sent.at(-2)?.call).toBe('setFrontMatterShown');
  update('outlineMaxLevel', '2');
  expect($('toc').textContent).toBe('');
  expect($('tocFilter').hidden).toBe(false);
  expect($('tocFind').hidden).toBe(true);
  typeIn('tocFilter', 'deep');
  expect($('toc').textContent).toBe('Deep');
  update('paragraphSpacing', 'compact');
  expect(sent.at(-1)).toMatchObject({ call: 'setReadingStyle', args: [{ paragraphSpacing: 'compact' }] });
  update('editorFontSize', '21');
  expect($('editor').style.getPropertyValue('--editor-size')).toBe('21px');
  edit();
  update('syncScrolling', '0');
  expect(sent.at(-1)).toEqual({ call: 'setScrollSyncEnabled', args: [false, false, true] });
});
