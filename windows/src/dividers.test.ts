// @vitest-environment jsdom
// The dividers beside the sidebar and between the editor and the preview.
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { $, boot, edit, keyIn, start } from './testing/app';

const capture = vi.fn();

beforeAll(async () => {
  await boot();
  await start('# A\n\n## B');
  HTMLElement.prototype.setPointerCapture = capture;
  $('sidebar').getBoundingClientRect = () => new DOMRect(100, 0, 230, 600);
  $('documentArea').getBoundingClientRect = () => new DOMRect(200, 0, 1000, 600);
  edit();
});

const pointer = (id: string, type: string, clientX = 0, button = 0) =>
  $(id).dispatchEvent(new MouseEvent(type, { clientX, button, bubbles: true, cancelable: true }));
const css = (name: string) => document.documentElement.style.getPropertyValue(name);
const now = (id: string) => $(id).getAttribute('aria-valuenow');

describe('the dividers', () => {
  it('starts at the sizes of the Mac app', () => {
    expect([css('--sidebar-width'), css('--editor-share')]).toEqual(['230px', '45']);
  });

  it('drags the sidebar between 180 and 400 px and keeps the width', () => {
    pointer('sidebarDivider', 'pointerdown', 330);
    expect(document.body.classList.contains('resizing')).toBe(true);
    // Captured for the moves over the preview; the focus stays where the reader types.
    expect(capture).toHaveBeenCalled();
    expect(document.activeElement).not.toBe($('sidebarDivider'));
    pointer('sidebarDivider', 'pointermove', 400);
    expect(css('--sidebar-width')).toBe('300px');
    pointer('sidebarDivider', 'pointermove', 1000);
    expect(css('--sidebar-width')).toBe('400px');
    pointer('sidebarDivider', 'pointermove', 10);
    expect(css('--sidebar-width')).toBe('180px');
    pointer('sidebarDivider', 'pointerup');
    expect(document.body.classList.contains('resizing')).toBe(false);
    expect(localStorage.getItem('sidebarWidth')).toBe('180');
    pointer('sidebarDivider', 'pointermove', 300);
    expect(css('--sidebar-width')).toBe('180px');
  });

  it('drags the split as a share of the document area', () => {
    pointer('editorDivider', 'pointerdown', 650);
    pointer('editorDivider', 'pointermove', 800);
    expect([css('--editor-share'), now('editorDivider')]).toEqual(['60', '60']);
    pointer('editorDivider', 'pointermove', 2000);
    expect(css('--editor-share')).toBe('80');
    pointer('editorDivider', 'lostpointercapture');
    expect(localStorage.getItem('editorShare')).toBe('80');
    expect(document.body.classList.contains('resizing')).toBe(false);
  });

  it('ignores any button but the main one', () => {
    pointer('sidebarDivider', 'pointerdown', 230, 2);
    expect(document.body.classList.contains('resizing')).toBe(false);
  });

  it('ends a drag that the system cancels', () => {
    pointer('sidebarDivider', 'pointerdown', 330);
    pointer('sidebarDivider', 'pointercancel');
    expect(document.body.classList.contains('resizing')).toBe(false);
  });

  it('leaves Tab, and the keys of Back and Forward, alone', () => {
    const before = css('--sidebar-width');
    const passes = (name: string, init: KeyboardEventInit = {}) =>
      $('sidebarDivider').dispatchEvent(new KeyboardEvent('keydown', { key: name, cancelable: true, ...init }));
    expect(passes('Tab')).toBe(true);
    expect(passes('ArrowLeft', { altKey: true })).toBe(true);
    expect(passes('ArrowRight', { ctrlKey: true })).toBe(true);
    expect(css('--sidebar-width')).toBe(before);
    expect(passes('ArrowRight')).toBe(false);
  });

  it('steps from the width on screen in a narrow window', () => {
    const wide = window.innerWidth;
    keyIn('sidebarDivider', 'End');
    window.innerWidth = 600;
    keyIn('sidebarDivider', 'ArrowLeft');
    expect(css('--sidebar-width')).toBe('290px');
    keyIn('sidebarDivider', 'End');
    expect(css('--sidebar-width')).toBe('300px');
    window.innerWidth = wide;
  });

  it('moves with the arrow keys, Home and End', () => {
    keyIn('sidebarDivider', 'Home');
    keyIn('sidebarDivider', 'ArrowRight');
    expect(css('--sidebar-width')).toBe('190px');
    keyIn('sidebarDivider', 'End');
    keyIn('sidebarDivider', 'ArrowLeft');
    expect(css('--sidebar-width')).toBe('390px');
    keyIn('editorDivider', 'Home');
    keyIn('editorDivider', 'ArrowRight');
    expect(css('--editor-share')).toBe('22');
    expect(localStorage.getItem('editorShare')).toBe('22');
  });
});
