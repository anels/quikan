// What changed in the open file since it was last read. Rust keeps the text last read, and the
// preview compares it with the text on disk and says when the reader has seen every change.
import { report } from './banner';
import { invoke, type Doc } from './ipc';
import { preview } from './panes';
import { getDoc } from './session';
import { settings } from './settings';

interface Texts { before: string; after: string }
/** `before` is the text last read, `after` the one on disk. `marks` are the two that the page
 * shows, which a save leaves alone, and `sent` is their id, or 0. */
interface Reading extends Texts { doc: number; path: string; seen: boolean; marks: Texts; sent: number }

let reading: Reading | null = null;
let tracking = 0;
// Names what the preview was sent, so that an answer about an older text is told apart.
let sends = 0;

// The host runs commands in parallel, and an older text must not land last.
let lastCall: Promise<unknown> = Promise.resolve();
function inTurn<T>(call: () => Promise<T>): Promise<T> {
  const next = lastCall.then(call);
  lastCall = next.catch(() => {});
  return next;
}

/** Resolves once every text is kept, or after a second: a slow disk must not hold the window. */
export const allKept = () => Promise.race([lastCall, new Promise((resolve) => setTimeout(resolve, 1000))]);

// Retire old host IDs only after all earlier last_read and mark_read calls have finished.
export function trimVisits(current: number, keep: number[]) {
  inTurn(() => invoke('retain_visits', { current, keep })).catch(console.warn);
}

function keep(id: number, text: string) {
  // Another window can have turned the setting off, and deleted every text, since this file was
  // opened. A failure costs marks the next time, nothing else.
  inTurn(async () => { if (settings.trackChanges) await invoke('mark_read', { id, text }); }).catch(console.warn);
}

export const hasChanges = () => reading !== null && reading.sent !== 0;

/** Sends the texts to the preview, always after the content they belong to. A page that is
 * still loading asks for them itself. */
export function sendChanges() {
  if (!reading || !preview.isReady) return;
  const { before, after } = reading.marks;
  if (before === after) {
    if (reading.sent !== 0) preview.call('setChanges', null);
    reading.sent = 0;
    return;
  }
  reading.sent = ++sends;
  preview.call('setChanges', { id: reading.sent, before, after });
}

/** A new text on disk, or a new text to compare it with. */
function compare(next: Omit<Reading, 'seen' | 'marks'>) {
  const { before, after } = next;
  reading = { ...next, seen: before === after, marks: { before, after } };
  if (reading.seen) keep(next.doc, after);
  sendChanges();
}

const startReading = (doc: Doc, path: string, before: string) =>
  compare({ doc: doc.id, path, before, after: doc.text, sent: 0 });

/** Called once the document is being drawn, which does not wait for the text last read. */
export async function trackOpened(opened: Doc | null) {
  const request = ++tracking;
  reading = null;
  if (!settings.trackChanges || !opened?.path) return;
  let before: string | null;
  try {
    before = await inTurn(() => invoke('last_read', { id: opened.id }));
  } catch (error) {
    console.warn(error);
    return;
  }
  // A reload or a save since then replaced the text, but not the id.
  const doc = getDoc();
  if (request !== tracking || reading || doc?.id !== opened.id || !settings.trackChanges) return;
  startReading(doc, opened.path, before ?? doc.text);
}

/** Another program wrote the open file. */
export function trackReloaded(doc: Doc) {
  if (!reading || reading.doc !== doc.id || reading.after === doc.text) return;
  compare({ ...reading, after: doc.text });
}

/** The open file was renamed or moved: the marks are still of it. */
export function trackMoved(from: string, to: string) {
  if (reading?.path === from) reading.path = to;
}

/** The reader's own text is read, but not what else is new and still waits to be seen. Without
 * a reading, the text last read is on its way or could not be read, and stays as it is. */
export function trackSaved(doc: Doc, savedAs = false) {
  if (reading && reading.path === doc.path) {
    reading.doc = doc.id;
    reading.after = doc.text;
    if (!reading.seen) return;
    reading.before = doc.text;
    keep(doc.id, doc.text);
  } else if (savedAs) {
    // The marks belong to the file it was.
    if (hasChanges()) preview.call('setChanges', null);
    reading = null;
    if (settings.trackChanges && doc.path) startReading(doc, doc.path, doc.text);
  }
}

export function changesSeen(id: number) {
  if (!reading || reading.seen || reading.sent !== id) return;
  reading.seen = true;
  keep(reading.doc, reading.after);
}

export function markRead() {
  if (!reading) return;
  compare({ ...reading, before: reading.after });
}

/** After the setting changed. Off also deletes every text kept. */
export function applyTrackChanges() {
  preview.call('setChanges', null);
  if (settings.trackChanges) {
    void trackOpened(getDoc());
    return;
  }
  reading = null;
  inTurn(() => invoke('forget_last_read')).catch(report);
}
