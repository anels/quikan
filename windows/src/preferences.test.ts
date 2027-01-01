// @vitest-environment jsdom
// The settings dialog: what each control shows, stores and changes.
import { beforeAll, beforeEach, expect, it } from 'vitest';

import { $, backend, boot, sent, settle, start } from './testing/app';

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
  expect(['setFontSizeValue', 'setPageWidthValue'].map((id) => $(id).textContent)).toEqual(['20pt', '900px']);
});

it('labels the sliders as they move, and an unlimited width has none', () => {
  open();
  change('setFontSize', '21');
  change('setPageWidth', '940');
  expect(sent.at(-1)).toEqual({ call: 'setPageWidth', args: [940] });
  expect(['setFontSizeValue', 'setPageWidthValue'].map((id) => $(id).textContent)).toEqual(['21pt', '940px']);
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

const panes = () => ['general', 'appearance', 'markdown'].filter((name) => !$(`settings-${name}`).hidden);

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
