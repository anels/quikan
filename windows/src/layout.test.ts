// @vitest-environment jsdom
// Split, single-pane and sidebar layouts.
import { EditorView, type BlockInfo } from '@codemirror/view';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { $, boot, fromPreview, key, press, sent, shown, start, typeIn, until } from './testing/app';

beforeAll(boot);

describe('reading and editing layouts', () => {
  const resize = (width: number) => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    window.dispatchEvent(new Event('resize'));
  };
  const headings = [{ level: 1, title: 'A', anchor: 'a' }, { level: 2, title: 'B', anchor: 'b' }];

  it('keeps Alt-Up and Alt-Down at the editor boundary', async () => {
    await start('one\ntwo');
    const { editor } = await import('./panes');
    const { setEditing } = await import('./layout');
    const originalWidth = window.innerWidth;
    resize(600);
    setEditing(true);
    const content = document.querySelector('.cm-content')!;
    const arrow = (key: string) => content.dispatchEvent(new KeyboardEvent('keydown', { key, altKey: true, bubbles: true, cancelable: true }));
    editor.select(0, 0);
    arrow('ArrowUp');
    expect(document.body.classList.contains('editing')).toBe(true);
    arrow('ArrowDown');
    expect(shown()).toBe('two\none');
    arrow('ArrowDown');
    expect(document.body.classList.contains('editing')).toBe(true);
    resize(originalWidth);
  });

  it('opens the find bar from the menu', async () => {
    await start();
    expect($('findbar').hidden).toBe(true);
    $('appMenuButton').click();
    $('menuFind').click();
    expect($('appMenu').hidden).toBe(true);
    expect($('findbar').hidden).toBe(false);
    $('findClose').click();
  });

  it('prioritizes Open and exposes font reset as a keyboard button', () => {
    expect(document.querySelector('.welcome-actions .primary')).toBe($('welcomeOpen'));
    expect($('fontSizeValue').tagName).toBe('BUTTON');
    const initial = $('fontSizeValue').textContent;
    $('larger').click();
    expect($('fontSizeValue').textContent).not.toBe(initial);
    $('fontSizeValue').click();
    expect($('fontSizeValue').textContent).toBe(initial);
    expect(new Set(['smaller', 'fontSizeValue', 'larger'].map(id => $(id).getAttribute('aria-label'))).size).toBe(3);
  });

  it('keeps the welcome page off the sidebar, so a folder opened first can be used', () => {
    // It covers the area it lies in (position: absolute; inset: 0).
    expect($('welcome').parentElement).toBe($('preview').parentElement);
    expect($('welcome').parentElement!.contains($('sidebar'))).toBe(false);
  });

  it('hides empty outlines, preserves manual access and tracks the active section', async () => {
    await start();
    fromPreview('headingsExtracted', []);
    expect(document.body.classList.contains('no-sidebar')).toBe(true);
    $('sidebarToggle').click();
    expect(document.body.classList.contains('no-sidebar')).toBe(false);
    $('tabFiles').click();
    await start('No headings');
    fromPreview('headingsExtracted', []);
    expect(document.body.classList.contains('no-sidebar')).toBe(false);
    $('tabOutline').click();
    fromPreview('headingsExtracted', headings);
    fromPreview('currentHeadingChanged', 'b');
    expect(document.querySelector('.toc-title[aria-current]')?.textContent).toBe('B');
    fromPreview('currentHeadingChanged', 'a');
    expect(document.querySelectorAll('.toc-title[aria-current]')).toHaveLength(1);
    expect(document.querySelector('.toc-title[aria-current]')?.textContent).toBe('A');
  });

  it('names the theme menu entry like the setting it turns on', async () => {
    $('themeButton').click();
    expect($('themeMenu').querySelector('[data-theme="system"]')?.textContent).toContain('Follow System Appearance');
    $('themeButton').click();
  });

  it('says when a narrow window hides the preview, and shows it on a click', async () => {
    await start();
    resize(600);
    expect($('showPreview').hidden).toBe(true);
    $('edit').click();
    expect($('preview').hidden).toBe(true);
    expect($('showPreview').hidden).toBe(false);
    resize(1100);
    expect($('showPreview').hidden).toBe(true);
    resize(600);
    $('showPreview').click();
    expect($('preview').hidden).toBe(false);
    expect($('showPreview').hidden).toBe(true);
    expect(document.body.classList.contains('editing')).toBe(false);
    resize(1100);
  });

  it('starts each document with its whole outline, and says when a filter leaves nothing', async () => {
    const { t } = await import('./i18n');
    const titles = () => [...document.querySelectorAll('.toc-title')].map((title) => title.textContent);
    const filter = $('tocFilter') as HTMLInputElement;
    const type = (text: string) => typeIn('tocFilter', text);
    await start();
    fromPreview('headingsExtracted', headings);
    type('b');
    // The same document drawn again keeps the filter.
    fromPreview('headingsExtracted', headings);
    expect(titles()).toEqual(['A', 'B']);
    expect($('tocEmpty').hidden).toBe(true);
    type('nothing');
    expect(titles()).toEqual([]);
    expect($('tocEmpty').hidden).toBe(false);
    expect($('tocEmpty').textContent).toBe(t('searchEmpty'));
    await start('# C');
    expect(filter.value).toBe('');
    fromPreview('headingsExtracted', [{ level: 1, title: 'C', anchor: 'c' }]);
    expect(titles()).toEqual(['C']);
    expect($('tocEmpty').hidden).toBe(true);
    fromPreview('headingsExtracted', []);
    expect($('tocEmpty').textContent).toBe(t('noHeadings'));
  });

  it('takes the preview to the editor when it comes back beside it, not the other way round', async () => {
    await start(Array.from({ length: 50 }, (_, i) => `line ${i}`).join('\n'));
    const { editor } = await import('./panes');
    const calls = () => sent.filter(({ call }) => ['setScrollSyncEnabled', 'syncFromEditor'].includes(call));
    resize(1200);
    sent.length = 0;
    $('edit').click();
    // The editor has just opened: the preview has the place being read.
    expect(calls()).toEqual([{ call: 'setScrollSyncEnabled', args: [true] }]);
    resize(650);
    const at = vi.spyOn(EditorView.prototype, 'lineBlockAtHeight').mockReturnValue(
      { from: editor.text.indexOf('line 30'), top: 0, height: 20 } as BlockInfo);
    sent.length = 0;
    resize(1200);
    expect(calls()).toEqual([{ call: 'setScrollSyncEnabled', args: [true, true] }, { call: 'syncFromEditor', args: [30, 0] }]);
    at.mockRestore();
    $('edit').click();
  });

  /** The editor open beside the preview, in a window with no room for the sidebar too. */
  const splitEditor = async () => {
    await start('![Moon](ridge.svg)');
    fromPreview('headingsExtracted', headings);
    resize(800);
    $('edit').click();
  };
  const closeEditor = () => {
    $('edit').click();
    resize(1100);
  };

  it('makes room for a folder search beside a split editor', async () => {
    await splitEditor();
    expect(document.body.classList.contains('no-sidebar')).toBe(true);
    key('f', { ctrlKey: true, shiftKey: true });
    expect($('searchPane').hidden).toBe(false);
    expect(document.body.classList.contains('no-sidebar')).toBe(false);
    $('tabOutline').click();
    expect(document.body.classList.contains('no-sidebar')).toBe(false);
    closeEditor();
  });

  it('keeps the find query across the preview, the source and a narrow window', async () => {
    await splitEditor();
    key('f', { ctrlKey: true });
    const field = $('find') as HTMLInputElement;
    typeIn('find', 'ridge.svg');
    await until(() => $('findSource').textContent?.includes('1') ?? false);
    expect(sent).toContainEqual({ call: 'search', args: ['ridge.svg', true] });
    fromPreview('searchResultsChanged', { current: 0, total: 0 });
    expect($('findPreview').textContent).toContain('Preview 0');
    expect($('findSource').textContent).toContain('Source 1');
    $('findSource').click();
    expect(sent).toContainEqual({ call: 'search', args: ['ridge.svg', false, { highlightCurrent: false }] });
    $('findNext').click();
    expect(sent.some(message => message.call === 'searchNext')).toBe(false);
    expect($('replacebar').hidden).toBe(false);
    $('findPreview').click();
    $('findNext').click();
    expect(sent.some(message => message.call === 'searchNext')).toBe(true);
    expect($('replacebar').hidden).toBe(true);
    resize(520);
    expect($('preview').hidden).toBe(true);
    expect($('replacebar').hidden).toBe(false);
    expect(field.value).toBe('ridge.svg');
    expect(sent.at(-1)).toEqual({ call: 'setScrollSyncEnabled', args: [false] });
    document.querySelector<HTMLButtonElement>('.toc-title')!.click();
    expect(sent).toContainEqual({ call: 'scrollToAnchor', args: ['a', true] });
    expect($('preview').hidden).toBe(false);
    expect($('replacebar').hidden).toBe(true);
    expect(shown()).toBe('![Moon](ridge.svg)');
    $('findClose').click();
    closeEditor();
  });

  it('keeps the edited document through closing and opening the editor', async () => {
    await splitEditor();
    $('edit').click();
    $('edit').click();
    press('Enter');
    const edited = shown();
    expect(edited).not.toBe('![Moon](ridge.svg)');
    $('edit').click();
    $('edit').click();
    expect(shown()).toBe(edited);
    press('b', { ctrlKey: true });
    expect(shown()).toContain('\n****');
    $('edit').click();
    resize(1100);
    expect(document.body.classList.contains('no-sidebar')).toBe(false);
  });
});
