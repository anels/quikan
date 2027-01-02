// @vitest-environment jsdom
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

let settings: typeof import('./settings').settings;

beforeAll(async () => {
  window.matchMedia = () => ({ matches: false, addEventListener() {} }) as unknown as MediaQueryList;
  ({ settings } = await import('./settings'));
});

beforeEach(() => localStorage.clear());

describe('settings', () => {
  it('have their defaults when nothing is stored', () => {
    expect(settings.theme).toBe('system');
    expect(settings.lightTheme).toBe('github-light');
    expect(settings.darkTheme).toBe('github-dark');
    expect(settings.fontSize).toBe(16);
    expect(settings.pageWidth).toBe(760);
    expect(settings.pageWidthUnlimited).toBe(false);
    expect(settings.sidebar).toBe(true);
    expect(settings.sidebarTab).toBe('outline');
    expect(settings.autoReload).toBe(true);
    expect(settings.mathBrackets).toBe(false);
    expect(settings.frontMatter).toBe(false);
    expect(settings.bodyFont).toBe('');
    expect(settings.headingFont).toBe('');
    expect(settings.codeFont).toBe('');
    expect(settings.settingsTab).toBe('general');
    expect(settings.language).toBe('system');
  });

  it('store flags as 1 and 0, and read anything else as the default', () => {
    settings.sidebar = false;
    settings.mathBrackets = true;
    expect(localStorage.getItem('sidebar')).toBe('0');
    expect(localStorage.getItem('mathBrackets')).toBe('1');
    expect(settings.sidebar).toBe(false);
    expect(settings.mathBrackets).toBe(true);
    localStorage.setItem('autoReload', 'yes');
    localStorage.setItem('pageWidthUnlimited', 'yes');
    expect(settings.autoReload).toBe(true);
    expect(settings.pageWidthUnlimited).toBe(false);
  });

  it('clamp the font size without rounding and round the page width', () => {
    settings.fontSize = 12.5;
    expect(localStorage.getItem('fontSize')).toBe('12.5');
    settings.fontSize = 2;
    expect(settings.fontSize).toBe(10);
    settings.fontSize = 99;
    expect(settings.fontSize).toBe(32);
    settings.pageWidth = 900.6;
    expect(localStorage.getItem('pageWidth')).toBe('901');
    settings.pageWidth = 100;
    expect(settings.pageWidth).toBe(480);
    settings.pageWidth = 5000;
    expect(settings.pageWidth).toBe(1400);
    // A stored value that is not a number, or zero, reads as the default.
    localStorage.setItem('fontSize', 'big');
    localStorage.setItem('pageWidth', '0');
    expect(settings.fontSize).toBe(16);
    expect(settings.pageWidth).toBe(760);
  });

  it('bounds stored reading and editor values and falls back on unknown modes', () => {
    localStorage.setItem('openMode', 'other');
    localStorage.setItem('paragraphSpacing', 'other');
    localStorage.setItem('outlineMaxLevel', '12');
    localStorage.setItem('editorFontSize', '-1');
    localStorage.setItem('readingLineHeight', '1.739');
    expect(settings.openMode).toBe('reading');
    expect(settings.paragraphSpacing).toBe('normal');
    expect(settings.outlineMaxLevel).toBe(6);
    expect(settings.editorFontSize).toBe(10);
    expect(settings.readingLineHeight).toBe(1.7);
    settings.editorFontSize = 0;
    expect(settings.editorFontSize).toBe(0);
    settings.readingLineHeight = 12;
    expect(settings.readingLineHeight).toBe(2);
  });

  it('read an unknown tab as the first one', () => {
    settings.sidebarTab = 'files';
    expect(settings.sidebarTab).toBe('files');
    localStorage.setItem('sidebarTab', 'bookmarks');
    localStorage.setItem('settingsTab', 'fonts');
    expect(settings.sidebarTab).toBe('outline');
    expect(settings.settingsTab).toBe('general');
  });

  it('store text as given', () => {
    settings.theme = 'nord';
    settings.bodyFont = 'Georgia';
    expect(localStorage.getItem('theme')).toBe('nord');
    expect(settings.bodyFont).toBe('Georgia');
  });
});
