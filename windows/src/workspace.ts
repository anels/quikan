import { foldCase, fuzzy } from './fuzzy';
import type { Entry, Hit, SearchBatch, SearchDone } from './ipc';
import { searchPattern } from './text';

export interface Row {
  entry: Entry;
  depth: number;
}

/** The rows of the tree as shown: an expanded folder's children follow it once loaded.
 * `childrenOf` returns undefined while they are still being read. */
export function flattenTree(
  roots: Entry[],
  childrenOf: (path: string) => Entry[] | undefined,
  expanded: Set<string>,
): Row[] {
  const rows: Row[] = [];
  const visit = (entries: Entry[], depth: number) => {
    for (const entry of entries) {
      rows.push({ entry, depth });
      if (!entry.dir || !expanded.has(entry.path)) continue;
      const children = childrenOf(entry.path);
      if (children) visit(children, depth + 1);
    }
  };
  visit(roots, 0);
  return rows;
}

/** The folder a file is in, relative to the open one; empty at its root. */
export const folderOf = ({ path, name }: Entry) => path.slice(0, path.length - name.length).replace(/\/$/, '');

/** Quick open: subsequence match over the relative path, a hit in the name before one that
 * only matches folders. The empty query keeps the index order. */
export function filterFiles(files: Entry[], query: string): Entry[] {
  const q = foldCase(query.trim());
  if (!q) return files;
  const scored: { entry: Entry; score: number }[] = [];
  for (const entry of files) {
    if (!fuzzy(foldCase(entry.path), q)) continue;
    const name = foldCase(entry.name);
    const score = name.startsWith(q) ? 0 : name.includes(q) ? 1 : 2;
    scored.push({ entry, score });
  }
  return scored
    .sort((a, b) => a.score - b.score || a.entry.path.localeCompare(b.entry.path))
    .map((scored) => scored.entry);
}

/** Search hits grouped by file, in the order the files first arrived. */
export function groupHits(hits: Hit[]): { path: string; hits: Hit[] }[] {
  const groups = new Map<string, Hit[]>();
  for (const hit of hits) {
    const group = groups.get(hit.path);
    if (group) group.push(hit);
    else groups.set(hit.path, [hit]);
  }
  return [...groups].map(([path, grouped]) => ({ path, hits: grouped }));
}

/** Characters kept before the first match, so a narrow sidebar shows it. */
const LEAD = 6;

/** A found line in pieces, the matches of `query` apart from the text between them. */
export function hitParts(text: string, query: string): { text: string; match: boolean }[] {
  const source = searchPattern(query);
  if (!source) return text ? [{ text, match: false }] : [];
  const pattern = new RegExp(`(${source})`, 'iu');
  const at = text.search(pattern);
  // By character: an emoji takes two places in a string.
  const before = Array.from(text.slice(0, Math.max(at, 0)));
  const shown = before.length > LEAD ? '…' + before.slice(-LEAD).join('') + text.slice(at) : text;
  // Splitting on a group keeps what it matched, at the odd places.
  return shown.split(pattern).map((part, index) => ({ text: part, match: index % 2 === 1 })).filter((part) => part.text);
}

export type SearchEvent = SearchBatch | SearchDone;

/** Keeps the UI on the newest search: events can arrive before the invoke that started it
 * resolves, and an older search keeps streaming after a newer one began. */
export class SearchQueue {
  private request = 0;
  private generation = 0;
  private pending = false;
  private waiting: SearchEvent[] = [];

  /** Starts a request and returns its token; older requests are abandoned. */
  begin(): number {
    this.generation = 0;
    this.waiting = [];
    this.pending = true;
    return ++this.request;
  }

  reset(): void {
    this.request += 1;
    this.generation = 0;
    this.pending = false;
    this.waiting = [];
  }

  /** Takes the generation the invoke returned. Returns the events that arrived early for it,
   * or null when a newer request began meanwhile. */
  resolve(token: number, generation: number): SearchEvent[] | null {
    if (token !== this.request) return null;
    this.pending = false;
    this.generation = generation;
    const early = this.waiting.filter((event) => event.generation === generation);
    this.waiting = [];
    return early;
  }

  /** The invoke failed: nothing is buffered for it any more. False when a newer request began meanwhile. */
  fail(token: number): boolean {
    if (token !== this.request) return false;
    this.pending = false;
    this.waiting = [];
    return true;
  }

  /** An event from Rust, or null when it belongs to no current search. */
  accept(event: SearchEvent): SearchEvent | null {
    if (this.generation === 0) {
      // Before the invoke resolves the generation is unknown; keep them.
      if (this.pending) this.waiting.push(event);
      return null;
    }
    return event.generation === this.generation ? event : null;
  }
}
