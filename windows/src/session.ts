// What is open, and whether the editor is on screen. Owned here so the find
// bar, the commands and the preview can read it without importing the module
// that changes it (documents.ts), which would make an import cycle.

import { t } from './i18n';
import type { Doc } from './ipc';
import { digest } from './readingposition';
import { settings } from './settings';

// Bracket math changes the number of blocks even when the text is identical.
const layoutKey = () => settings.mathBrackets ? 'math:' : '';
export const readingHash = (text: string) => layoutKey() + digest(text);
export let editRevision = 0;
export function advanceRevision() { editRevision++; }

// The old frame can finish the same text after the replacement frame has started.
let previewGeneration = 0;
export function advancePreviewGeneration() { previewGeneration++; }
export const documentRevision = () => `${layoutKey()}${editRevision}:${previewGeneration}`;

let doc: Doc | null = null;
let editing = false;
// The help page is a document without a file, like a new one, told apart by its id.
// It gets a new one each time it is shown.
const help = new Set<number>();

export const getDoc = () => doc;

/** The name shown for a document; a new one has none yet. */
export const displayName = (d: Doc) => d.name || d.copy || t(isHelp(d) ? 'help' : 'untitled');

/** True for the help page, which is read and copied from but not edited. */
export const isHelp = (d: Doc | null) => d !== null && help.has(d.id);

export function markHelp(id: number) {
  help.add(id);
}

const watchers: (() => void)[] = [];

/** Calls `run` after each open, save under a new name, or reload. */
export function onDocument(run: () => void) {
  watchers.push(run);
}

export function setDoc(next: Doc) {
  doc = next;
  for (const run of watchers) run();
}

export const isEditing = () => editing;

/** Only records the flag; layout.ts#setEditing also updates the page. */
export function recordEditing(value: boolean) {
  editing = value;
}
