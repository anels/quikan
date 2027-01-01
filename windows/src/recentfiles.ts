// The files opened before. Rust keeps their paths; a file is reopened by its
// place in this list.
import { invoke, type RecentFile } from './ipc';

let files: RecentFile[] = [];

export const getRecentFiles = () => files;

/** Asks Rust again: every open, and a file found missing, changes the list. */
export async function refreshRecentFiles() {
  files = await invoke('recent_files').catch(() => null) ?? [];
}
