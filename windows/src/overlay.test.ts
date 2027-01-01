// @vitest-environment jsdom
// The command palette and quick open.
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { $, answerConfirm, asked, backend, boot, edit, fromPreview, held, key, keyIn, press, settle, start, typeIn, until } from './testing/app';

beforeAll(boot);

describe('list overlays', () => {
  const rows = (list: string) => [...document.querySelectorAll<HTMLElement>(`#${list} .palette-item`)];
  const selectedIndex = (list: string) => rows(list).findIndex((row) => row.classList.contains('selected'));

  it('a shortcut typed in the preview obeys the same menus and dialogs as one typed in the window', async () => {
    await start('A');
    const closed = () => $('paletteOverlay').hidden;
    // With nothing open, a key forwarded from the preview works.
    expect(closed()).toBe(true);
    fromPreview('key', { key: 'k', ctrlKey: true });
    expect(closed()).toBe(false);
    // Behind an overlay or the settings, it does nothing.
    fromPreview('key', { key: ',', ctrlKey: true });
    expect(($('settings') as HTMLDialogElement).open).toBe(false);
    keyIn('paletteInput', 'Escape');
    key('p', { ctrlKey: true });
    expect($('quickOpenOverlay').hidden).toBe(false);
    fromPreview('key', { key: 'k', ctrlKey: true });
    expect(closed()).toBe(true);
    keyIn('quickOpenInput', 'Escape');
    key(',', { ctrlKey: true });
    expect(($('settings') as HTMLDialogElement).open).toBe(true);
    fromPreview('key', { key: 'k', ctrlKey: true });
    expect(closed()).toBe(true);
    ($('settings') as HTMLDialogElement).open = false;

    // Escape typed in the preview closes a menu.
    const { showThemeMenu } = await import('./menus');
    const { anyMenuOpen } = await import('./openmenus');
    showThemeMenu();
    expect(anyMenuOpen()).toBe(true);
    fromPreview('key', { key: 'Escape' });
    expect(anyMenuOpen()).toBe(false);

    // Behind the unsaved-changes question, nothing else may start.
    const { newDocument } = await import('./documents');
    edit();
    press('Enter');
    void newDocument();
    await settle();
    expect(($('confirm') as HTMLDialogElement).open).toBe(true);
    fromPreview('key', { key: 'k', ctrlKey: true });
    expect(closed()).toBe(true);
    // In the window, the web view must not act on the app's shortcuts itself (reload, print, find).
    for (const name of ['F5', 'F3']) expect(key(name), name).toBe(false);
    for (const name of ['r', 'p', 'f', 'g', 's', 'o', 'n']) expect(key(name, { ctrlKey: true }), name).toBe(false);
    expect($('quickOpenOverlay').hidden && $('findbar').hidden).toBe(true);
    // The keys of a text field are not the app's.
    for (const name of ['a', 'c', 'v', 'z']) expect(key(name, { ctrlKey: true }), name).toBe(true);
    expect(key('k', { ctrlKey: true })).toBe(true);
    expect(closed()).toBe(true);
    answerConfirm('cancel');
    await settle();
  });

  it('a click into the preview closes a menu', async () => {
    const { showThemeMenu } = await import('./menus');
    const { anyMenuOpen } = await import('./openmenus');
    showThemeMenu();
    // All that the window sees of a click in the frame.
    window.dispatchEvent(new Event('blur'));
    expect(anyMenuOpen()).toBe(false);
  });

  it('a click on the icon of a menu button closes its menu, and so does the find bar', async () => {
    await start('# A');
    const icon = document.querySelector('#appMenuButton svg')!;
    const click = () => {
      for (const name of ['pointerdown', 'click']) icon.dispatchEvent(new MouseEvent(name, { bubbles: true }));
    };
    click();
    expect($('appMenu').hidden).toBe(false);
    click();
    expect($('appMenu').hidden).toBe(true);
    click();
    key('f', { ctrlKey: true });
    expect($('findbar').hidden).toBe(false);
    expect($('appMenu').hidden).toBe(true);
    $('findClose').click();
  });

  it('the palette moves, filters, runs and closes', async () => {
    await start('# A');
    key('k', { ctrlKey: true });
    expect($('paletteOverlay').hidden).toBe(false);
    expect(document.activeElement).toBe($('paletteInput'));
    expect(selectedIndex('paletteList')).toBe(0);
    expect(rows('paletteList')[0].getAttribute('role')).toBe('option');
    keyIn('paletteInput', 'ArrowUp');
    expect(selectedIndex('paletteList')).toBe(0);
    keyIn('paletteInput', 'ArrowDown');
    expect(selectedIndex('paletteList')).toBe(1);
    expect(document.querySelectorAll('#paletteList .selected')).toHaveLength(1);
    const count = rows('paletteList').length;
    for (let i = 0; i < count + 5; i++) keyIn('paletteInput', 'ArrowDown');
    expect(selectedIndex('paletteList')).toBe(count - 1);

    // The query is trimmed and matched without case; a new query selects the first row.
    typeIn('paletteInput', '  TOGGLE SIDEBAR ');
    expect(rows('paletteList').map((row) => row.firstElementChild?.textContent)).toEqual(['Toggle Sidebar']);
    expect(rows('paletteList')[0].querySelector('.palette-hint')?.textContent).toBe('Ctrl+Shift+L');
    expect(selectedIndex('paletteList')).toBe(0);

    typeIn('paletteInput', 'zzqqxx');
    expect(rows('paletteList')).toHaveLength(0);
    expect(document.querySelector('#paletteList .palette-empty')?.textContent).toBe('No matching commands');
    keyIn('paletteInput', 'Enter');
    expect($('paletteOverlay').hidden).toBe(false);
    keyIn('paletteInput', 'Escape');
    expect($('paletteOverlay').hidden).toBe(true);

    // Opening again starts over; a click inside keeps it, one on the backdrop closes it.
    key('k', { ctrlKey: true });
    expect(($('paletteInput') as HTMLInputElement).value).toBe('');
    $('paletteInput').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect($('paletteOverlay').hidden).toBe(false);
    $('paletteOverlay').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect($('paletteOverlay').hidden).toBe(true);

    // Enter and a click both run the command and close the palette.
    const sidebar = document.body.classList.contains('no-sidebar');
    key('k', { ctrlKey: true });
    typeIn('paletteInput', 'toggle sidebar');
    keyIn('paletteInput', 'Enter');
    expect($('paletteOverlay').hidden).toBe(true);
    expect(document.body.classList.contains('no-sidebar')).toBe(!sidebar);
    key('k', { ctrlKey: true });
    typeIn('paletteInput', 'toggle sidebar');
    rows('paletteList')[0].click();
    expect($('paletteOverlay').hidden).toBe(true);
    expect(document.body.classList.contains('no-sidebar')).toBe(sidebar);
  });

  it('give the focus back where it was when they close', async () => {
    await start('# A');
    edit();
    const { editor } = await import('./panes');
    editor.focus();
    const inEditor = () => $('editor').contains(document.activeElement);
    for (const [shortcut, name] of [['k', 'palette'], ['p', 'quickOpen']]) {
      for (const close of [
        () => keyIn(`${name}Input`, 'Escape'),
        () => $(`${name}Overlay`).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })),
      ]) {
        key(shortcut, { ctrlKey: true });
        expect(document.activeElement).toBe($(`${name}Input`));
        close();
        expect(inEditor()).toBe(true);
      }
    }
    // A command that moves the focus itself keeps it.
    key('k', { ctrlKey: true });
    typeIn('paletteInput', 'find');
    rows('paletteList')[0].click();
    expect(document.activeElement).toBe($('find'));
    key('Escape');
  });

  it('keep the field focused when the list is pressed, so the keys go on working', async () => {
    await start('# A');
    key('k', { ctrlKey: true });
    const press = (target: Element) => target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    expect(press(rows('paletteList')[0])).toBe(false);
    expect(press($('paletteList'))).toBe(false);
    expect(press($('paletteInput'))).toBe(true);
    keyIn('paletteInput', 'Escape');
  });

  it('the palette scrolls its selection into view', async () => {
    await start('# A');
    const scrolled: string[] = [];
    Element.prototype.scrollIntoView = function () { scrolled.push(this.textContent!); };
    try {
      key('k', { ctrlKey: true });
      for (let i = 0; i < 14; i++) keyIn('paletteInput', 'ArrowDown');
      expect(scrolled.at(-1)).toBe(rows('paletteList')[14].textContent);
    } finally {
      // @ts-expect-error jsdom has no scrollIntoView of its own.
      delete Element.prototype.scrollIntoView;
      keyIn('paletteInput', 'Escape');
    }
  });

  it('quick open reads the files again, so one made since is found', async () => {
    await start('# A');
    const { setFolder } = await import('./folder');
    const file = (path: string) => ({ path, name: path, dir: false });
    const titles = () => rows('quickOpenList').map((row) => row.firstElementChild?.textContent);
    const status = () => document.querySelector('#quickOpenList .palette-empty')?.textContent;
    const reads: ReturnType<typeof held<unknown>>[] = [];
    backend.answers.workspace_children = () => [];
    backend.answers.workspace_files = () => {
      reads.push(held<unknown>());
      return reads.at(-1)!.promise;
    };
    setFolder({ name: 'notes', id: 98 });
    key('p', { ctrlKey: true });
    typeIn('quickOpenInput', 'md');
    expect(status(), 'the first read is still running').toBe('Searching…');
    expect(reads, 'one read at a time').toHaveLength(1);
    reads[0].resolve({ folder: 98, entries: [file('b.md'), file('c.md')] });
    await until(() => rows('quickOpenList').length > 0);
    keyIn('quickOpenInput', 'Escape');

    key('p', { ctrlKey: true });
    expect(titles(), 'what is known shows at once').toEqual(['b.md', 'c.md']);
    keyIn('quickOpenInput', 'ArrowDown');
    reads[1].resolve({ folder: 98, entries: ['a.md', 'b.md', 'c.md', 'd.md'].map(file) });
    await until(() => rows('quickOpenList').length === 4);
    expect(titles()).toEqual(['a.md', 'b.md', 'c.md', 'd.md']);
    expect(selectedIndex('quickOpenList'), 'the selection stays on its file').toBe(2);
    keyIn('quickOpenInput', 'Escape');

    // The selected file is gone.
    key('p', { ctrlKey: true });
    keyIn('quickOpenInput', 'ArrowDown');
    reads[2].resolve({ folder: 98, entries: ['a.md', 'c.md', 'd.md'].map(file) });
    await until(() => rows('quickOpenList').length === 3);
    expect(selectedIndex('quickOpenList')).toBe(0);
    keyIn('quickOpenInput', 'Escape');

    setFolder(null);
    backend.calls.length = 0;
    key('p', { ctrlKey: true });
    expect(status()).toBe('Open a folder to browse its Markdown files');
    expect(asked()).not.toContain('workspace_files');
    keyIn('quickOpenInput', 'Escape');
  });

  it('quick open shows a window of matches and opens the chosen file', async () => {
    await start('# A');
    const { replaceFolder, setFolderFiles } = await import('./folderstate');
    key('p', { ctrlKey: true });
    expect(document.querySelector('#quickOpenList .palette-empty')?.textContent).toBe('Open a folder to browse its Markdown files');
    keyIn('quickOpenInput', 'Escape');
    expect($('quickOpenOverlay').hidden).toBe(true);

    replaceFolder({ name: 'notes', id: 99 });
    const names = Array.from({ length: 250 }, (_, i) => `f${String(i).padStart(3, '0')}.md`);
    setFolderFiles(names.map((name) => ({ path: `dir/${name}`, name, dir: false })));
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    try {
      key('p', { ctrlKey: true });
      expect(document.activeElement).toBe($('quickOpenInput'));
      expect(rows('quickOpenList')).toHaveLength(100);
      expect(rows('quickOpenList')[0].firstElementChild?.textContent).toBe('f000.md');
      expect(rows('quickOpenList')[0].querySelector('.palette-hint')?.textContent).toBe('dir');
      expect(rows('quickOpenList').map((row) => row.getAttribute('aria-selected')).filter((v) => v === 'true')).toHaveLength(1);
      expect(rows('quickOpenList')[0].getAttribute('aria-selected')).toBe('true');
      expect(scrolled).toHaveBeenLastCalledWith({ block: 'nearest' });
      keyIn('quickOpenInput', 'ArrowUp');
      expect(selectedIndex('quickOpenList')).toBe(0);
      for (let i = 0; i < 120; i++) keyIn('quickOpenInput', 'ArrowDown');
      // Selection 120 shows rows 70 to 169.
      expect(rows('quickOpenList')[0].firstElementChild?.textContent).toBe('f070.md');
      expect(rows('quickOpenList')[selectedIndex('quickOpenList')].firstElementChild?.textContent).toBe('f120.md');
      for (let i = 0; i < 200; i++) keyIn('quickOpenInput', 'ArrowDown');
      expect(rows('quickOpenList').at(-1)?.classList.contains('selected')).toBe(true);
      expect(rows('quickOpenList').at(-1)?.firstElementChild?.textContent).toBe('f249.md');

      typeIn('quickOpenInput', 'nothing-like-this');
      expect(document.querySelector('#quickOpenList .palette-empty')?.textContent).toBe('No matching files');
      keyIn('quickOpenInput', 'Enter');
      expect($('quickOpenOverlay').hidden).toBe(false);
      $('quickOpenOverlay').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      expect($('quickOpenOverlay').hidden).toBe(true);

      key('p', { ctrlKey: true });
      typeIn('quickOpenInput', 'f007');
      keyIn('quickOpenInput', 'Enter');
      expect($('quickOpenOverlay').hidden).toBe(true);
      await settle();
      expect(backend.calls).toContainEqual({ command: 'open_workspace_file', args: { path: 'dir/f007.md', folder: 99 } });
    } finally {
      replaceFolder(null);
      // @ts-expect-error jsdom has no scrollIntoView of its own.
      delete Element.prototype.scrollIntoView;
    }
    // 320 key presses that each draw 100 rows take jsdom about 5 s.
  }, 20_000);

  it('keep the keys when Tab is pressed, so Escape still closes them', () => {
    key('k', { ctrlKey: true });
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    $('paletteInput').dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(true);
    keyIn('paletteInput', 'Escape');
    expect($('paletteOverlay').hidden).toBe(true);
  });
});
