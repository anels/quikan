import { describe, expect, it } from 'vitest';
import { headingLevel, insertLink, toggleHeading, toggleWrapper, wordCount, type Edit } from './text';
import wordCases from '../../shared/fixtures/word-count.json?raw';
import formatCases from '../../shared/fixtures/markdown-format.json?raw';

const apply = (text: string, e: Edit) => text.slice(0, e.from) + e.insert + text.slice(e.to);

describe('wordCount', () => {
  it('counts CJK characters and Latin words', () => {
    expect(wordCount('hello 世界, 3 times')).toEqual({ words: 5, readingMinutes: 1 });
    expect(wordCount('— … 。')).toEqual({ words: 0, readingMinutes: 0 });
  });
});

describe('formatting', () => {
  it('toggles headings without touching the next line', () => {
    expect(headingLevel('#tag')).toBeNull();
    expect(apply('a\nb', toggleHeading('a\nb', 0, 2, 2))).toBe('## a\nb');
    expect(apply('## a', toggleHeading('## a', 0, 0, 2))).toBe('a');
    expect(apply('# a', toggleHeading('# a', 0, 0, 3))).toBe('### a');
    expect(apply('x\n', toggleHeading('x\n', 2, 2, 1))).toBe('x\n# ');
  });
  it('wraps, unwraps, and undoes on a second press', () => {
    expect(apply('a b', toggleWrapper('**', 'a b', 2, 3))).toBe('a **b**');
    expect(apply('**b**', toggleWrapper('**', '**b**', 0, 5))).toBe('b');
    const once = toggleWrapper('*', '', 0, 0);
    expect(once).toMatchObject({ insert: '**', anchor: 1 });
    expect(apply('**', toggleWrapper('*', '**', 1, 1))).toBe('');
  });
  it('never deletes a closing marker at the end of the text', () => {
    expect(apply('**bold**', toggleWrapper('**', '**bold**', 8, 8))).toBe('**bold******');
    expect(apply('*it*', toggleWrapper('*', '*it*', 4, 4))).toBe('*it***');
  });
  it('unwraps on a second press over the same selection', () => {
    const first = toggleWrapper('**', 'b', 0, 1);
    const once = apply('b', first);
    expect(apply(once, toggleWrapper('**', once, first.anchor, first.head))).toBe('b');
    // Italic on bold text adds a level instead of taking one away.
    expect(apply('**b**', toggleWrapper('*', '**b**', 2, 3))).toBe('***b***');
  });
  it('keeps a bare cursor where it was when making a heading', () => {
    expect(toggleHeading('Title', 5, 5, 2)).toMatchObject({ anchor: 8, head: 8 });
    expect(toggleHeading('## Title', 8, 8, 2)).toMatchObject({ anchor: 5, head: 5 });
    expect(toggleHeading('', 0, 0, 1)).toMatchObject({ anchor: 2, head: 2 });
  });
});

// quikanTests runs the same files against the Mac code.
describe('shared cases', () => {
  it('counts words like the Mac app', () => {
    for (const c of JSON.parse(wordCases)) {
      expect(wordCount(c.text.repeat(c.repeat)), c.name).toEqual({ words: c.words, readingMinutes: c.minutes });
    }
  });
  it('formats like the Mac app', () => {
    const cases = JSON.parse(formatCases);
    for (const c of cases.headingLevel) expect(headingLevel(c.line), JSON.stringify(c.line)).toBe(c.level);
    for (const c of [...cases.toggleHeading, ...cases.toggleWrapper]) {
      const edit = c.marker ? toggleWrapper(c.marker, c.text, c.from, c.to) : toggleHeading(c.text, c.from, c.to, c.level);
      expect(apply(c.text, edit), c.name).toBe(c.expected);
      expect([edit.anchor, edit.head], c.name).toEqual(c.selection);
    }
    for (const c of cases.insertLink) {
      const edit = insertLink(c.text, c.from, c.to);
      expect(apply(c.text, edit), c.name).toBe(c.expected);
      expect([edit.anchor, edit.head], c.name).toEqual(c.selection);
    }
  });
});
