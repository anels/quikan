// The open folder and its flat file list. Owned here so quick open and folder
// search can read them without importing folder.ts, which drives both.
import type { Entry, Folder } from './ipc';

let folder: Folder | null = null;
let folderFiles: Entry[] | undefined;

export const getFolder = () => folder;
/** Undefined until the list is read. */
export const getFolderFiles = () => folderFiles;

/** True while the folder with this id (as read before an await) is still open. */
export const isCurrentFolder = (id: number | undefined) => folder?.id === id;

export function replaceFolder(next: Folder | null) {
  folder = next;
  folderFiles = undefined;
}

export function setFolderFiles(entries: Entry[]) {
  folderFiles = entries;
}

/** Why the folder is read again. `saved as` may have added a file; `saved` only changed the text of one. */
type Reason = 'asked' | 'focused' | 'saved' | 'saved as';
let readAgain: (reason: Reason) => void = () => {};
/** folder.ts reads the folder; the modules it imports ask for that through here. */
export const onReadAgain = (run: typeof readAgain) => { readAgain = run; };
export const readFolderAgain = (reason: Reason = 'asked') => { if (folder) readAgain(reason); };
