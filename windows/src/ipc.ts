// The contract with the Rust host: every command, every event, and the shapes
// they carry. ipc.test.ts compares the names and fields with the Rust source.
import { invoke as tauriInvoke } from '@tauri-apps/api/core';
import { listen as tauriListen } from '@tauri-apps/api/event';

/** `Document` in session.rs. */
export interface Doc {
  id: number;
  name: string;
  text: string;
  baseUrl: string;
  readOnly: boolean;
  anchor: string | null;
  /** The file behind the document, if any; per-file state keys on it. */
  path?: string | null;
  /** The host's canonical path, for reading history. */
  readingPath?: string | null;
  /** For an unsaved copy of another document: the name saving it suggests. */
  copy?: string | null;
}

export interface Font {
  name: string;
  monospaced: boolean;
}

export interface Folder {
  name: string;
  id: number;
}

export interface RecentFolder {
  id: number;
  name: string;
}

export interface RecentFile {
  id: number;
  name: string;
  /** The name of the folder it is in. */
  folder: string;
}

export interface WorkspaceState {
  folder: Folder | null;
  error: string | null;
}

/** A file or folder in the open folder. `path` is relative to it. */
export interface Entry {
  path: string;
  name: string;
  dir: boolean;
}

export interface FileList {
  folder: number;
  entries: Entry[];
}

export interface Hit {
  path: string;
  line: number;
  text: string;
  /** How many matches start on this line. */
  matches: number;
}

export interface SearchBatch {
  generation: number;
  hits: Hit[];
}

export interface SearchDone {
  generation: number;
  count: number;
  truncated: boolean;
}

/** What Rust did with a clicked link; see `Followed` in session.rs. */
export type Followed = { kind: 'elsewhere' | 'open' | 'missing' } | { kind: 'here'; anchor: string | null };

interface ReplacementPrompt { title: string; overwrite: string; cancel: string }

interface Commands {
  list_fonts(): Font[];
  open_workspace_window(args: { path: string; folder: number | null }): void;
  duplicate_window(args: { id: number; text: string; name: string }): void;
  open_pending(): Doc | null;
  open_dialog(): Doc | null;
  /** `id` is one the file had when it was open before. */
  retain_visits(args: { current: number; keep: number[] }): void;
  open_visited(args: { id: number }): Doc | null;
  reload(args: { id: number; fresh: boolean }): Doc | null;
  new_document(): Doc;
  save(args: { id: number; text: string; confirmation?: number }): void;
  save_as(args: { id: number; text: string; suggested: string; prompt: ReplacementPrompt }): Doc | null;
  save_html(args: { html: string; suggested: string }): string | null;
  save_pdf(args: { html: string; suggested: string; paper: string }): string | null;
  default_paper(): string;
  /** Opens the file exported last, or shows it in its folder. */
  open_export(args: { inFolder: boolean }): void;
  rename_document(args: { id: number; name: string }): Doc | null;
  move_document(args: { id: number }): Doc | null;
  open_page(args: { page: 'default_apps' | 'releases' }): void;
  media_data_url(args: { path: string }): string | null;
  follow_link(args: { href: string }): Followed;
  renderer_url(): string;
  close_window(): void;
  keep_mine(args: { id: number }): void;
  /** `null` when it cannot be told, as for a file out of reach. */
  read_only(args: { id: number }): boolean | null;
  set_unsaved(args: { reason: string | null }): void;
  last_read(args: { id: number }): string | null;
  mark_read(args: { id: number; text: string }): void;
  forget_last_read(): void;
  recent_files(): RecentFile[];
  open_recent_file(args: { id: number }): Doc | null;
  open_last_file(): Doc | null;
  clear_recent_files(): void;
  workspace_open_dialog(): Folder | null;
  workspace_close(): void;
  workspace_state(): WorkspaceState;
  workspace_recent(): RecentFolder[];
  workspace_open_recent(args: { id: number }): Folder;
  workspace_children(args: { path: string }): Entry[];
  workspace_is_open_document(args: { path: string; folder: number | null }): boolean;
  workspace_place(): string | null;
  workspace_files(): FileList | null;
  workspace_search(args: { query: string }): number;
  open_workspace_file(args: { path: string; folder: number | null }): Doc | null;
}

interface Events {
  'document-changed': null;
  'open-requested': null;
  'close-requested': null;
  'window-focused': null;
  'preview-crashed': null;
  'workspace-opened': Folder;
  'workspace-open-failed': string;
  'workspace-search-batch': SearchBatch;
  'workspace-search-done': SearchDone;
}

export const invoke = <Name extends keyof Commands>(command: Name, ...[args]: Parameters<Commands[Name]>) =>
  tauriInvoke<ReturnType<Commands[Name]>>(command, args);

export const listen = <Name extends keyof Events>(event: Name, run: (event: { payload: Events[Name] }) => void) =>
  tauriListen<Events[Name]>(event, run);
