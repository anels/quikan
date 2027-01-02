import type { Doc } from './ipc';

/** `at` is the block's index; `key`, the block's whole text, is kept only without it. */
export interface ReadingAnchor { key?: string; signature?: string; at?: number; nth: number; ratio: number }
export interface SavedPosition { anchors: ReadingAnchor[]; ratio: number }
export type RestorablePosition = SavedPosition & { trusted: boolean };

/** The top of the page, which is the default. */
export const isTop = (place: SavedPosition) => place.anchors.length === 0 && place.ratio <= 0;

/** Anchors mean something only on the text they were saved with. */
export const usablePlace = (place: RestorablePosition): SavedPosition =>
  ({ anchors: place.trusted ? place.anchors : [], ratio: place.ratio });

interface Stored { hash: string; anchors: ReadingAnchor[]; ratio: number; at: number }

const STORE = 'readingPositions';
// All windows share the same read-modify-write store. A clear must also exclude in-flight saves.
export async function withReadingPositions(action: () => void) {
  await navigator.locks.request(STORE, action);
}

export const clearReadingPositions = () => localStorage.removeItem(STORE);
const LIMIT = 200;

// A small 32-bit hash (FNV-1a): enough to tell a changed document from an
// unchanged one, cheap enough to run whenever the preview reports.
export function digest(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

function read(): Record<string, Stored> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORE) ?? '{}');
    return typeof parsed === 'object' && parsed !== null ? parsed as Record<string, Stored> : {};
  } catch {
    return {};
  }
}

export function saveReadingPosition(path: string, hash: string, position: SavedPosition, legacyPath = path) {
  const all = read();
  const migrated = legacyPath !== path && Object.hasOwn(all, legacyPath);
  if (migrated) delete all[legacyPath];
  // Nothing to remember at the top, and an older place goes.
  if (isTop(position)) {
    if (!(path in all) && !migrated) return;
    delete all[path];
  } else {
    // Indexed anchors keep the signature instead of the block's source text.
    const anchors = position.anchors.map(({ key, ...anchor }) =>
      (Number.isInteger(anchor.at) ? anchor : { key, ...anchor }));
    all[path] = { hash, anchors, ratio: position.ratio, at: Date.now() };
  }
  const paths = Object.keys(all);
  if (paths.length > LIMIT) {
    paths.sort((a, b) => all[a].at - all[b].at)
      .slice(0, paths.length - LIMIT)
      .forEach((old) => delete all[old]);
  }
  try {
    localStorage.setItem(STORE, JSON.stringify(all));
  } catch (error) {
    // A full store loses this one position, nothing else.
    console.warn(error);
  }
}

/** For a file renamed or moved: its place goes with it. */
export function moveReadingPosition(from: string, to: string) {
  const all = read();
  if (from === to || !Object.hasOwn(all, from)) return;
  all[to] = all[from];
  delete all[from];
  try {
    localStorage.setItem(STORE, JSON.stringify(all));
  } catch (error) {
    console.warn(error);
  }
}

/** The saved place for path, trusted only when the text still has the same hash. */
export function readingPosition(path: string, hash: string): RestorablePosition | null {
  const saved = read()[path];
  if (!saved || !Array.isArray(saved.anchors)) return null;
  const anchors = saved.anchors.filter((a) => (typeof a?.key === 'string' || Number.isInteger(a?.at))
    && typeof a.nth === 'number' && typeof a.ratio === 'number');
  return {
    trusted: saved.hash === hash,
    anchors,
    ratio: typeof saved.ratio === 'number' ? saved.ratio : 0,
  };
}

export function readingPositionFor(document: Doc, hash: string): RestorablePosition | null {
  const canonical = document.readingPath ? readingPosition(document.readingPath, hash) : null;
  if (canonical || !document.path || document.path === document.readingPath) return canonical;
  return readingPosition(document.path, hash);
}
