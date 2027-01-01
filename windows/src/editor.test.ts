// @vitest-environment jsdom
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it, vi } from 'vitest';

import searchCases from '../../shared/fixtures/search-matches.json?raw';
import { Editor } from './editor';

afterEach(() => vi.restoreAllMocks());

// jsdom lays nothing out; the editor asks anyway.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
const newEditor = () => new Editor(document.body.appendChild(document.createElement('div')), () => {}, () => {});

describe('the source search', () => {
  const editor = newEditor();
  const replaced = (text: string, query: string, by: string) => {
    editor.load(text);
    const { total } = editor.search(query, false);
    editor.replaceAllWith(by);
    return [total, editor.text];
  };

  type Case = { name: string; text: string; query: string; ranges: [number, number][] };
  it.each((JSON.parse(searchCases) as { shared: Case[] }).shared)('agrees with the preview: $name', ({ text, query, ranges }) => {
    let expected = text;
    for (const [from, to] of [...ranges].reverse()) expected = expected.slice(0, from) + '§' + expected.slice(to);
    // The editor keeps every line end as a line feed.
    expect(replaced(text, query, '§')).toEqual([ranges.length, expected.replace(/\r\n?/g, '\n')]);
  });

  it('agrees with folder search on dotted I', () => {
    expect(replaced('İ\nI\nx', 'i', '§')).toEqual([1, 'İ\n§\nx']);
  });

  it('matches letters only, not their look-alikes', () => {
    expect(replaced('x² + 2, ② ﬁne ２', '2', 'X')).toEqual([1, 'x² + X, ② ﬁne ２']);
    expect(replaced('ﬁne fine', 'fi', 'X')).toEqual([1, 'ﬁne Xne']);
  });

  it('reaches the only match from inside it, both ways, and replaces it', () => {
    const at = () => editor.selection;
    for (const move of [() => editor.findNext(), () => editor.findPrevious(), () => editor.replaceCurrentWith('bye')]) {
      editor.load('say hello world');
      editor.select(6, 6);
      editor.search('hello', false);
      move();
      expect(at()).toEqual({ from: 4, to: 9 });
    }
    editor.replaceCurrentWith('bye');
    expect(editor.text).toBe('say bye world');
  });

  it('goes round in both directions', () => {
    editor.load('a b a b a');
    editor.search('a', false);
    const from = (move: () => void) => { move(); return editor.selection.from; };
    expect([1, 2, 3, 4].map(() => from(() => editor.findNext()))).toEqual([0, 4, 8, 0]);
    expect([1, 2, 3].map(() => from(() => editor.findPrevious()))).toEqual([8, 4, 0]);
    // Replacing goes on to the next one, and not into what it put there.
    editor.select(0, 1);
    editor.replaceCurrentWith('aa');
    expect([editor.text, editor.selection.from]).toEqual(['aa b a b a', 5]);
  });

  it('changes nothing in a locked editor', () => {
    editor.load('a a');
    editor.search('a', false);
    editor.locked = true;
    editor.replaceAllWith('b');
    editor.select(0, 1);
    editor.replaceCurrentWith('b');
    editor.locked = false;
    expect(editor.text).toBe('a a');
  });

  it('ticks no task in a locked editor', () => {
    editor.load('- [ ] one');
    editor.locked = true;
    editor.setTask(0, '- [ ] one', true);
    expect(editor.text).toBe('- [ ] one');
    editor.locked = false;
    editor.setTask(0, '- [ ] one', true);
    expect(editor.text).toBe('- [x] one');
  });

  it('takes about four times as long to find the previous match in four times the text', () => {
    // A fixed limit in milliseconds would fail on a busy machine. The best of three rounds counts.
    const time = (lines: number) => {
      editor.load('needle\n' + 'some words here\n'.repeat(lines));
      editor.search('needle', false);
      return Math.min(...[1, 2, 3].map(() => {
        editor.select(editor.text.length, editor.text.length);
        const started = performance.now();
        editor.findPrevious();
        const took = performance.now() - started;
        expect(editor.selection.from).toBe(0);
        return took;
      }));
    };
    expect(time(200_000)).toBeLessThan(8 * time(50_000) + 50);
  });

  it('inserts the replacement as typed', () => {
    expect(replaced('a.b axb', 'a.b', '$1 $& $$ \\n')).toEqual([1, '$1 $& $$ \\n axb']);
  });
});

it('displays and clears all source hits, including the current one', async () => {
  const root = document.body.appendChild(document.createElement('div'));
  const editor = new Editor(root, () => {}, () => {});
  editor.load('foo bar foo bar foo');
  expect(editor.search('foo', true).total).toBe(3);
  await Promise.resolve();
  expect(root.querySelectorAll('.cm-quikan-search-hit')).toHaveLength(3);
  expect(root.querySelector('.cm-quikan-search-current')?.textContent).toBe('foo');
  editor.findNext();
  await Promise.resolve();
  expect(root.querySelectorAll('.cm-quikan-search-hit')[1].classList.contains('cm-quikan-search-current')).toBe(true);
  editor.clearSearch();
  await Promise.resolve();
  expect(root.querySelectorAll('.cm-quikan-search-hit')).toHaveLength(0);
});

it('searches the text again after an edit, not when only the cursor moves', async () => {
  const editor = newEditor();
  editor.load('foo bar foo');
  const scans = vi.spyOn(String.prototype, 'matchAll');
  editor.search('foo', false);
  for (const at of [1, 2, 3]) {
    editor.select(at, at);
    await Promise.resolve();
  }
  editor.findNext();
  expect(scans).toHaveBeenCalledTimes(1);
  editor.update('foo bar foo foo');
  await Promise.resolve();
  expect(editor.search('foo', false).total).toBe(3);
  expect(editor.search('bar', false).total).toBe(1);
  expect(scans).toHaveBeenCalledTimes(3);
});

it('leaves the keys of the app\'s own search and sidebar to the app', () => {
  const editor = newEditor();
  editor.load('a a');
  const content = [...document.querySelectorAll('.cm-content')].at(-1)!;
  for (const init of [{ key: 'f' }, { key: 'g' }, { key: 'L', shiftKey: true }]) {
    const press = new KeyboardEvent('keydown', { ctrlKey: true, bubbles: true, cancelable: true, ...init });
    content.dispatchEvent(press);
    expect(press.defaultPrevented, init.key).toBe(false);
  }
  expect(document.querySelector('.cm-search')).toBeNull();
});

it('follows the preview through a line that wraps over many rows', () => {
  const editor = newEditor();
  editor.load('a long line\nshort');
  // jsdom lays nothing out: the first line takes 400 px, the second 20.
  vi.spyOn(EditorView.prototype, 'lineBlockAt').mockImplementation((at) =>
    (at < 12 ? { top: 0, height: 400 } : { top: 400, height: 20 }) as ReturnType<EditorView['lineBlockAt']>);
  const scroller = [...document.querySelectorAll('.cm-scroller')].at(-1)!;
  const scrolled = (line: number) => { editor.scrollToLine(line); return scroller.scrollTop; };

  expect([0, 0.5, 0.9, 1, 1.5].map(scrolled)).toEqual([0, 200, 360, 400, 410]);
  // Past either end: the start of the first or last line.
  expect([-3.5, 7.5].map(scrolled)).toEqual([0, 400]);
});

it('goes on to the line once the heights above it are measured', async () => {
  const editor = newEditor();
  editor.load('a\nb\nc');
  // Estimated, then measured a little better with every look.
  const tops = [1000, 400, 410];
  vi.spyOn(EditorView.prototype, 'lineBlockAt').mockImplementation(() =>
    ({ top: tops.length > 1 ? tops.shift() : tops[0], height: 40 }) as ReturnType<EditorView['lineBlockAt']>);
  const scroller = [...document.querySelectorAll('.cm-scroller')].at(-1)!;
  editor.scrollToLine(1.5);
  expect(scroller.scrollTop).toBe(1020);
  await vi.waitFor(() => expect(scroller.scrollTop).toBe(430));
  // The reader's own scroll afterwards stays.
  scroller.scrollTop = 5;
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(scroller.scrollTop).toBe(5);
});
