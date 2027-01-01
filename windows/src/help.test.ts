import { describe, expect, it, vi } from 'vitest';

import { forWindows } from './help';

describe('the help text for Windows', () => {
  it('takes the Windows half of a marked passage', () => {
    expect(forWindows('Press <mac>**⌘O**</mac><!--win:**Ctrl+O**-->. <mac>Mac only.</mac><!--win:-->End.'))
      .toBe('Press **Ctrl+O**. End.');
  });

  it('has the line ends the editor keeps, however the files were checked out', () => {
    expect(forWindows('a\r\nb\rc\n')).toBe('a\nb\nc\n');
  });

  it.each([
    ['en-US', '# quikan Help', 'Keep my changes', 'Reload from disk', 'Mark as Read'],
    ['zh-CN', '# quikan 帮助', '保留我的修改', '重新载入磁盘版本', '标为已读'],
  ])('shows the shipped Windows help in %s', async (language, title, ...actions) => {
    vi.stubGlobal('navigator', { language });
    vi.resetModules();
    try {
      const { helpText } = await import('./help');
      const text = helpText();
      expect(text.startsWith(title + '\n')).toBe(true);
      for (const action of ['Alt+←', 'Alt+→', 'Ctrl+Z', 'Ctrl+Shift+S', 'F7', ...actions]) {
        expect(text).toContain(action);
      }
      expect(text).not.toMatch(/[⌘⌥⇧⌃]|<mac>|<!--win:/);
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});
