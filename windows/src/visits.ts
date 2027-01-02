// Back and Forward: the places the reader left, in documents and inside one.
// Rust alone knows the paths it opens, so a visit names its file by the id the
// file had here.
import { $ } from './dom';
import type { Doc } from './ipc';
import { editor, preview } from './panes';
import { readingPositionFor, usablePlace, type RestorablePosition, type SavedPosition } from './readingposition';
import { settings } from './settings';
import { documentRevision, getDoc, isHelp, readingHash } from './session';

export type Direction = 'back' | 'forward';

export interface Visit {
  id: number;
  path: string | null;
  help: boolean;
  /** Of the text on screen then: on another text the blocks no longer mean the same. */
  hash: string;
  place: SavedPosition;
  /** The question to the page that this visit's exact place answers. */
  capture: number;
}

const LIMIT = 100;
const TOP: SavedPosition = { anchors: [], ratio: 0 };
const visits: Record<Direction, Visit[]> = { back: [], forward: [] };
let captures = 0;

/** The visit the open document has now. `place` is where the reader is, when known. */
function current(place: SavedPosition | null): Visit | null {
  const doc = getDoc();
  if (!doc) return null;
  const hash = readingHash(editor.text);
  const capture = ++captures;
  // Until the page answers, and if it never does, the last place it reported counts.
  const saved = !place && doc.path && settings.rememberReadingPosition ? readingPositionFor(doc, hash) : null;
  const last = saved && usablePlace(saved);
  if (!place && preview.isReady && !$('preview').hidden) preview.call('capturePlace', capture, documentRevision());
  return { id: doc.id, path: doc.path ?? null, help: isHelp(doc), hash, place: place ?? last ?? TOP, capture };
}

export function placeCaptured(capture: number, place: SavedPosition) {
  const visit = [...visits.back, ...visits.forward].find((v) => v.capture === capture);
  if (visit) visit.place = { anchors: place.anchors, ratio: place.ratio };
}

/** True when `visit` is of the document `doc`. A file gets a new id each time it is opened. */
function isOf(visit: Visit, doc: Doc): boolean {
  if (visit.help || isHelp(doc)) return visit.help && isHelp(doc);
  return visit.path !== null ? visit.path === doc.path : visit.id === doc.id;
}

/** True when `visit` only needs the page to scroll. */
export function isHere(visit: Visit): boolean {
  const doc = getDoc();
  return doc !== null && isOf(visit, doc);
}

function showArrows() {
  for (const direction of ['back', 'forward'] as const) $<HTMLButtonElement>(direction).disabled = visits[direction].length === 0;
}

function dropWhere(gone: (visit: Visit) => boolean) {
  for (const direction of ['back', 'forward'] as const) visits[direction] = visits[direction].filter((v) => !gone(v));
  showArrows();
}

/** Forgets each place in the visit's file. */
export function dropFile({ id, path }: Visit) {
  dropWhere((visit) => (path !== null ? visit.path === path : visit.id === id));
}

function push(direction: Direction, visit: Visit | null) {
  if (!visit) return;
  visits[direction].push(visit);
  if (visits[direction].length > LIMIT) visits[direction].shift();
  showArrows();
}

/** The reader jumped to another place of the open document and left `place`. */
export function recordJump(place: SavedPosition) {
  visits.forward.length = 0;
  push('back', current(place));
}

/** Nothing can bring back a document without a file once another one is shown. */
function dropUntitled() {
  const doc = getDoc();
  if (!doc || doc.path || isHelp(doc)) return;
  dropWhere((visit) => isOf(visit, doc));
}

/** Called just before `next` takes the open document's place. */
export function recordOpen(next: Doc, place: SavedPosition | null) {
  const visit = current(place);
  if (!visit || isOf(visit, next)) return;
  visits.forward.length = 0;
  push('back', visit);
  dropUntitled();
}

export const visitIds = () => [...new Set([...visits.back, ...visits.forward].map(visit => visit.id))];

export const upcoming = (direction: Direction) => visits[direction].at(-1);

/** Called just before the app goes to `visit`: the place left now is on the other side. */
export function step(direction: Direction, visit: Visit, place: SavedPosition | null) {
  const other = direction === 'back' ? 'forward' : 'back';
  const at = visits[direction].indexOf(visit);
  // A jump made while the file was loading is on top of its visit, and is passed as well.
  const passed = at < 0 ? [] : visits[direction].splice(at).slice(1);
  push(other, current(place));
  for (const jump of passed.reverse()) push(other, jump);
  if (!isHere(visit)) dropUntitled();
  showArrows();
}

/** A document saved under a new name: a place in one that had no file is now in `saved`. */
export function recordSaveAs(old: Doc, saved: Doc) {
  if (old.path || !saved.path) return;
  for (const visit of [...visits.back, ...visits.forward]) {
    if (visit.id === old.id && !visit.help) Object.assign(visit, { id: saved.id, path: saved.path });
  }
}

/** A file renamed or moved: the places in it are found under its new path. */
export function recordMove(from: string, to: string) {
  for (const visit of [...visits.back, ...visits.forward]) {
    if (visit.path === from) visit.path = to;
  }
}

/** The visit's place in `text`, for the page to go to. On text changed since, a block is still
 * found by its own text, but not by its index alone. */
export function placeIn({ hash, place: { anchors, ratio } }: Visit, text: string): RestorablePosition {
  return { trusted: true, ratio, anchors: hash === readingHash(text) ? anchors : anchors.filter(({ key }) => key !== undefined) };
}
