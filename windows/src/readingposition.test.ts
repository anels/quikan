import { beforeEach, describe, expect, it, vi } from 'vitest';
import { digest, readingPosition, readingPositionFor, saveReadingPosition } from './readingposition';

// localStorage in the test environment, like the shell's own store.
function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
  };
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'localStorage', { value: memoryStorage(), configurable: true });
});

describe('reading position', () => {
  it('shares the host spelling across opens without merging case-sensitive names', () => {
    const path = 'C:\\Notes\\README.md';
    const canonical = 'C:\\Notes\\Readme.md';
    const distinct = 'C:\\Notes\\readme.md';
    const doc = { id: 1, name: 'README.md', text: 'one', baseUrl: '', readOnly: false, anchor: null, path, readingPath: canonical };
    saveReadingPosition(path, 'hash', { anchors: [], ratio: 0.2 });
    expect(readingPositionFor(doc, 'hash')?.ratio).toBe(0.2);
    saveReadingPosition(canonical, 'hash', { anchors: [], ratio: 0.4 }, path);
    expect(readingPosition(path, 'hash')).toBeNull();
    expect(readingPositionFor({ ...doc, path: canonical }, 'hash')?.ratio).toBe(0.4);
    expect(readingPositionFor({ ...doc, path: distinct, readingPath: distinct }, 'hash')).toBeNull();
  });

  it('keeps the last place per file and trusts only the same text', () => {
    saveReadingPosition('a.md', digest('one'), { anchors: [{ key: 'k', nth: 0, ratio: 0.5 }], ratio: 0.4 });
    expect(readingPosition('a.md', digest('one'))).toEqual({ trusted: true, anchors: [{ key: 'k', nth: 0, ratio: 0.5 }], ratio: 0.4 });
    expect(readingPosition('a.md', digest('two'))?.trusted).toBe(false);
    expect(readingPosition('b.md', digest('one'))).toBeNull();
  });

  it('drops the top of the page and malformed anchors', () => {
    saveReadingPosition('a.md', 'h', { anchors: [], ratio: 0 });
    expect(readingPosition('a.md', 'h')).toBeNull();
    localStorage.setItem('readingPositions', JSON.stringify({
      'a.md': { hash: 'h', anchors: [{ key: 1 }, { key: 'k', nth: 1, ratio: 0.2 }], ratio: 0.3, at: 0 },
    }));
    expect(readingPosition('a.md', 'h')?.anchors).toEqual([{ key: 'k', nth: 1, ratio: 0.2 }]);
  });

  it('caps the store at 200 files, oldest first', () => {
    for (let i = 0; i < 205; i++) {
      saveReadingPosition(`f${i}.md`, 'h', { anchors: [{ key: 'k', nth: 0, ratio: 0 }], ratio: 0.1 });
    }
    const all = JSON.parse(localStorage.getItem('readingPositions') ?? '{}') as Record<string, unknown>;
    expect(Object.keys(all).length).toBe(200);
    expect(all['f0.md']).toBeUndefined();
    expect(all['f204.md']).toBeDefined();
    // By the time of the place, not by when the file was first opened.
    vi.spyOn(Date, 'now').mockReturnValueOnce(Date.now() + 1000).mockReturnValueOnce(Date.now() + 2000);
    saveReadingPosition('f5.md', 'h', { anchors: [], ratio: 0.2 });
    saveReadingPosition('new.md', 'h', { anchors: [], ratio: 0.2 });
    expect(readingPosition('f5.md', 'h')?.ratio).toBe(0.2);
    expect(readingPosition('f6.md', 'h')).toBeNull();
  });
});

describe('returning to the top', () => {
  it('forgets the older place', () => {
    saveReadingPosition('a.md', 'h', { anchors: [], ratio: 0.3 });
    saveReadingPosition('a.md', 'h', { anchors: [], ratio: 0 });
    expect(readingPosition('a.md', 'h')).toBeNull();
  });
});

describe('large blocks', () => {
  it('are stored by index, not by their text', () => {
    const anchors = [{ key: 'x'.repeat(100_000), at: 2, nth: 0, ratio: 0.5 }];
    saveReadingPosition('a.md', 'h', { anchors, ratio: 0.4 });
    expect(localStorage.getItem('readingPositions')!.length).toBeLessThan(200);
    expect(readingPosition('a.md', 'h')?.anchors).toEqual([{ at: 2, nth: 0, ratio: 0.5 }]);
  });

  it('and a full store do not throw', () => {
    localStorage.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); };
    expect(() => saveReadingPosition('a.md', 'h', { anchors: [], ratio: 0.3 })).not.toThrow();
  });
});
