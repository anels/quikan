import { afterEach, describe, expect, it, vi } from 'vitest';
import { columnFor } from './i18n';

describe('columnFor', () => {
  it('maps each UI language to its column', () => {
    expect(columnFor('en')).toBe(0);
    expect(columnFor('zh-Hans')).toBe(1);
    expect(columnFor('zh-Hant')).toBe(6);
    expect(columnFor('zh-TW')).toBe(6);
    expect(columnFor('zh-HK')).toBe(6);
    expect(columnFor('zh-MO')).toBe(6);
    expect(columnFor('ja')).toBe(2);
    expect(columnFor('es-MX')).toBe(3);
    expect(columnFor('de-AT')).toBe(4);
    expect(columnFor('ko-KR')).toBe(5);
    // Only the exact language or a regional form of it: Konkani is not Korean,
    // Jamaican Creole is not Japanese.
    expect(columnFor('kok')).toBe(0);
    expect(columnFor('jam')).toBe(0);
  });

  it('falls back to English', () => {
    expect(columnFor('fr')).toBe(0);
    expect(columnFor('')).toBe(0);
  });
});

describe('a folder that takes no new files', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it.each(['en', 'zh-Hans', 'ja', 'es', 'de', 'ko', 'zh-Hant'])('sends the reader to Save As in %s', async (language) => {
    vi.stubGlobal('navigator', { language });
    vi.resetModules();
    const { errorText, english, t } = await import('./i18n');
    const message = errorText('folder_denies_new_files');
    expect(message).toContain(t('saveAs').replace('…', ''));
    if (language !== 'en') expect(message).not.toBe(english('folder_denies_new_files'));
  });
});
