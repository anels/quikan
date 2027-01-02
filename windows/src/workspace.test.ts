import { describe, expect, it } from 'vitest';
import quickOpenCases from '../../shared/fixtures/quick-open.json?raw';
import type { Entry, Hit } from './ipc';
import { filterFiles, flattenTree, groupHits, hitParts, SearchQueue } from './workspace';

const file = (path: string): Entry => ({ path, name: path.split('/').pop()!, dir: false });
const dir = (path: string): Entry => ({ path, name: path.split('/').pop()!, dir: true });

describe('flattenTree', () => {
  const roots = [dir('notes'), file('readme.md'), dir('empty')];

  it('puts the children of an expanded folder after it, nested by depth', () => {
    const children = new Map<string, Entry[]>([
      ['notes', [file('notes/a.md'), dir('notes/deep')]],
      ['notes/deep', [file('notes/deep/b.md')]],
    ]);
    const rows = flattenTree(roots, (path) => children.get(path), new Set(['notes', 'notes/deep']));
    expect(rows.map((row) => [row.entry.path, row.depth])).toEqual([
      ['notes', 0],
      ['notes/a.md', 1],
      ['notes/deep', 1],
      ['notes/deep/b.md', 2],
      ['readme.md', 0],
      ['empty', 0],
    ]);
  });

  it('shows an expanded folder whose contents are still loading without children', () => {
    const rows = flattenTree(roots, () => undefined, new Set(['notes']));
    expect(rows.map((row) => row.entry.path)).toEqual(['notes', 'readme.md', 'empty']);
  });

  it('hides the children of a collapsed folder', () => {
    const children = new Map<string, Entry[]>([['notes', [file('notes/a.md')]]]);
    const rows = flattenTree(roots, (path) => children.get(path), new Set());
    expect(rows.map((row) => row.entry.path)).toEqual(['notes', 'readme.md', 'empty']);
  });
});

describe('filterFiles', () => {
  // The Mac runs the same cases against FolderIndex.ranked.
  const { cases } = JSON.parse(quickOpenCases) as { cases: { name: string; query: string; files: string[]; expected: string[] }[] };
  it.each(cases)('$name', ({ query, files, expected }) => {
    expect(filterFiles(files.map(file), query).map((entry) => entry.path)).toEqual(expected);
  });

  it('finds a Greek name whatever sigma ends the query', () => {
    const greek = [file('ΟΔΟΣ.md'), file('ΟΔΟΣΑ.md')];
    for (const query of ['ΟΔΟΣ', 'οδος', 'οδοσ']) expect(filterFiles(greek, query)).toEqual(greek);
  });

  it('finds a name whether its accents are stored with the letter or after it', () => {
    const files = ['r\u00e9sum\u00e9.md', 're\u0301sume\u0301.md', 'resume.md'].map(file);
    for (const query of ['r\u00e9s', 're\u0301s', 'R\u00c9S', 'RE\u0301S']) {
      expect(filterFiles(files, query), query).toEqual(expect.arrayContaining(files.slice(0, 2)));
      expect(filterFiles(files, query), query).toHaveLength(2);
    }
  });
});

describe('groupHits', () => {
  it('groups by file in arrival order', () => {
    const hit = (path: string, line: number): Hit => ({ path, line, text: 'x', matches: 1 });
    expect(groupHits([hit('b.md', 1), hit('a.md', 2), hit('b.md', 3)])).toEqual([
      { path: 'b.md', hits: [hit('b.md', 1), hit('b.md', 3)] },
      { path: 'a.md', hits: [hit('a.md', 2)] },
    ]);
  });
});

describe('SearchQueue', () => {
  const batch = (generation: number) => ({ generation, hits: [] });

  it('replays early events of the resolved generation only', () => {
    const queue = new SearchQueue();
    const token = queue.begin();
    expect(queue.accept(batch(7))).toBeNull();
    expect(queue.accept(batch(3))).toBeNull();
    expect(queue.resolve(token, 7)).toEqual([batch(7)]);
    expect(queue.accept(batch(7))).toEqual(batch(7));
    expect(queue.accept(batch(3))).toBeNull();
  });

  it('never lets an older request land in a newer one', () => {
    const queue = new SearchQueue();
    const first = queue.begin();
    queue.accept(batch(1));
    const second = queue.begin();
    expect(queue.resolve(first, 1)).toBeNull();
    expect(queue.accept(batch(1))).toBeNull();
    expect(queue.resolve(second, 2)).toEqual([]);
    expect(queue.accept(batch(2))).toEqual(batch(2));
  });

  it('buffers nothing after a failure or a reset', () => {
    const queue = new SearchQueue();
    const token = queue.begin();
    queue.fail(token);
    expect(queue.accept(batch(1))).toBeNull();
    expect(queue.resolve(token, 1)).toEqual([]);
    queue.begin();
    queue.reset();
    expect(queue.accept(batch(2))).toBeNull();
  });
});

describe('hitParts', () => {
  it('highlights the original text across tabs and spaces', () => {
    expect(hitParts('a alpha\t  beta.', 'alpha beta')).toEqual([
      { text: 'a ', match: false }, { text: 'alpha\t  beta', match: true }, { text: '.', match: false },
    ]);
  });

  it('marks every match, whatever its case', () => {
    expect(hitParts('- [ ] Red headlamp, HEADLAMP', 'headlamp')).toEqual([
      { text: '…] Red ', match: false }, { text: 'headlamp', match: true },
      { text: ', ', match: false }, { text: 'HEADLAMP', match: true },
    ]);
  });

  it('cuts a long start, so the first match is on screen', () => {
    expect(hitParts('Do not forget to pack the **red headlamp**.', 'headlamp')).toEqual([
      { text: '…**red ', match: false }, { text: 'headlamp', match: true }, { text: '**.', match: false },
    ]);
  });

  it('does not cut a character in half', () => {
    expect(hitParts('ab😀12345needle', 'needle')[0].text).toBe('…😀12345');
  });

  it('takes the query as text, and shows a line it does not find there whole', () => {
    expect(hitParts('a.b axb', 'a.b')).toEqual([{ text: 'a.b', match: true }, { text: ' axb', match: false }]);
    expect(hitParts('a much longer line than fits', 'zzz')).toEqual([{ text: 'a much longer line than fits', match: false }]);
  });
});
