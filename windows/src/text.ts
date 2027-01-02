// Pure text logic, ported from the macOS app: `WordCount` (StatusBarView.swift)
// and `MarkdownFormat` (MarkdownFormatting.swift).

const CJK = /[\u3040-\u30ff\u31b0-\u31bf\u31f0-\u31ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7a3\uf900-\ufaff\uff66-\uff9d\u{20000}-\u{2fa1f}]/gu;

export function wordCount(text: string): { words: number; readingMinutes: number } {
  const cjk = text.match(CJK)?.length ?? 0;
  const latin = text.replace(CJK, '').split(/\p{White_Space}+/u).filter((run) => /[\p{Alphabetic}\p{N}]/u.test(run)).length;
  const minutes = latin / 220 + cjk / 300;
  return { words: latin + cjk, readingMinutes: minutes > 0 ? Math.max(1, Math.ceil(minutes)) : 0 };
}

export interface Edit {
  from: number;
  to: number;
  insert: string;
  /** Selection in the new text. */
  anchor: number;
  head: number;
}

export function headingLevel(line: string): number | null {
  const match = /^(#{1,6})(?:[ \t]|$)/.exec(line);
  return match ? match[1].length : null;
}

/** Lines already at `level` drop their marker; the others are retargeted. */
export function toggleHeading(text: string, from: number, to: number, level: number): Edit {
  const start = from === 0 ? 0 : text.lastIndexOf('\n', from - 1) + 1;
  // A selection that ends right after a newline does not include the next line.
  const last = to > from ? to - 1 : to;
  const newline = text.indexOf('\n', last);
  const end = newline === -1 ? text.length : newline;
  const insert = text.slice(start, end).split('\n').map((line) => {
    const existing = headingLevel(line);
    // Only the one blank that adding a marker inserts: the others are the line's indentation.
    const body = existing === null ? line : line.slice(existing + 1);
    return existing === level ? body : `${'#'.repeat(level)} ${body}`;
  }).join('\n');
  // A selection stays selected; a bare cursor stays put, or typing would replace the line.
  if (to > from) return { from: start, to: end, insert, anchor: start, head: start + insert.length };
  const caret = Math.max(start, from + insert.length - (end - start));
  return { from: start, to: end, insert, anchor: caret, head: caret };
}

function run(text: string, at: number, step: 1 | -1, char: string): number {
  let count = 0;
  for (let i = step < 0 ? at - 1 : at; text[i] === char; i += step) count++;
  return count;
}

/** Makes the selection a link's text, or adds an empty link; the cursor waits in the part still missing. */
export function insertLink(text: string, from: number, to: number): Edit {
  const caret = to > from ? to + 3 : from + 1;
  return { from, to, insert: `[${text.slice(from, to)}]()`, anchor: caret, head: caret };
}

const markerRuns = (text: string, char: string) => text.split(new RegExp(`[^${char}]+`)).map((part) => part.length);

/** Whether the markers at both ends of `content` belong to two spans, one that ends in it and one that begins in it. */
function joinsTwoSpans(content: string, char: string, holds: (count: number) => boolean, markersAreSelected: boolean): boolean {
  // CommonMark's flanking rule: which side of a run its text is on.
  const faces = (near: string, far: string) => /\S/.test(near) && (!/[\p{P}\p{S}]/u.test(near) || !/[^\s\p{P}\p{S}]/u.test(far));
  const runs = [...content.matchAll(new RegExp(`(?<=(.?))[${char}]+(?=(.?))`, 'gsu'))].filter(([run]) => holds(run.length))
    .map(([, before, after]) => ({ opens: faces(after, before), closes: faces(before, after) }));
  const first = runs[0], last = runs.at(-1);
  if (runs.length < 2 || !first.closes || !last!.opens) return false;
  // Runs between letters can be either, so these two can be one span. Around a selection the markers are then more
  // likely those of the last press.
  return markersAreSelected || !first.opens || !last!.closes;
}

/** Wraps or unwraps `marker`; pressing the shortcut twice undoes it. */
export function toggleWrapper(marker: string, text: string, from: number, to: number): Edit {
  const m = marker.length;
  // A run of three is bold and italic; "**" is only bold, so it holds no "*".
  const holds = (count: number) => count === m || count === 3;
  if (to > from) {
    const selected = text.slice(from, to);
    const inner = selected.slice(m, -m);
    const inside = selected.length >= 2 * m && holds(Math.min(run(text, from, 1, marker[0]), run(text, to, -1, marker[0])));
    const outside = holds(Math.min(run(text, from, -1, marker[0]), run(text, to, 1, marker[0])));
    const alternate = '_'.repeat(m);
    // "**" at one end with another "**" inside is a bold span: no "*" of it is an outer one.
    const endsInBold = marker === '*' && inside && markerRuns(inner, '*').includes(2) &&
      (run(text, from, 1, '*') === 2 || run(text, to, -1, '*') === 2);
    if ((endsInBold || markerRuns(selected, marker[0]).filter(holds).length >= 4) &&
        text.slice(from - m, from) === alternate && text.slice(to, to + m) === alternate) {
      return { from: from - m, to: to + m, insert: selected, anchor: from - m, head: to - m };
    }
    // Alternate delimiters preserve two existing spans instead of joining their markers.
    if ((marker === '*' || marker === '**') && (inside || outside) &&
        (endsInBold || joinsTwoSpans(inside ? inner : selected, marker[0], holds, inside))) {
      const start = inside ? from : from - m;
      const end = inside ? to : to + m;
      return { from: start, to: end, insert: alternate + text.slice(start, end) + alternate, anchor: start + m, head: end + m };
    }
    if (inside) {
      return { from, to, insert: inner, anchor: from, head: from + inner.length };
    }
    // The first press leaves the markers just outside the selection.
    if (outside) {
      return { from: from - m, to: to + m, insert: selected, anchor: from - m, head: to - m };
    }
    return { from, to, insert: marker + selected + marker, anchor: from + m, head: to + m };
  }
  if (holds(Math.min(run(text, from, -1, marker[0]), run(text, from, 1, marker[0])))) {
    return { from: from - m, to: from + m, insert: '', anchor: from - m, head: from - m };
  }
  return { from, to: from, insert: marker + marker, anchor: from + m, head: from + m };
}

/** `text` as a pattern that matches only itself. */
const escapeRegExp = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');

/**
 * The pattern a typed search query stands for, or '' when it is blank: the rules of `findMatches` in
 * quikan-search.js. A run of whitespace may cross one line end, but not a blank line.
 */
export function searchPattern(query: string): string {
  const words = query.trim().split(/\s+/).map(escapeRegExp);
  return words.join('(?:[^\\S\\r\\n]*(?:\\r\\n|\\r|\\n)[^\\S\\r\\n]*|[^\\S\\r\\n]+)');
}
