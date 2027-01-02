// Paths here are always relative to the open folder; Rust resolves them.
import { $, el } from './dom';
import { report } from './banner';
import { openedAs, openFolderFile, openFolderWindow } from './documents';
import { getFolder, getFolderFiles, isCurrentFolder, onReadAgain, replaceFolder, setFolderFiles } from './folderstate';
import { refreshFolderSearch, resetFolderSearch } from './foldersearch';
import { errorText, t } from './i18n';
import { invoke, type Entry, type Folder, type RecentFolder } from './ipc';
import { refreshQuickOpen } from './quickopen';
import { onDocument } from './session';
import { settings } from './settings';
import { showSidebarTab } from './sidebar';
import { replaceRows, treeRow } from './treerow';
import { filterFiles, flattenTree, folderOf, type Row } from './workspace';

const treeChildren = new Map<string, Entry[]>();
const treeExpanded = new Set<string>();
const folderReads = new Map<string, number>();
let rootError: string | null = null;
let listError: string | null = null;
/** The title buttons on screen, by path. */
const fileTitles = new Map<string, HTMLElement>();
// The open document's path in the tree, and the last time Rust was asked for it.
let openPlace: string | null = null;
let placeAsked = 0;
// The folder whose file list is being read, and whether to read it once more.
let listing: number | undefined;
let listAgain = false;
// Nobody asked for the walk under way, so its error is not shown.
let listQuiet = false;
// The folder being read because the window got the focus.
let refreshing: number | undefined;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export async function openFolder() {
  try {
    const next = await invoke('workspace_open_dialog');
    if (next) setFolder(next);
  } catch (error) {
    report(error);
  }
}

export function closeFolder() {
  setFolder(null);
  void invoke('workspace_close').catch(report);
}

/** Shows `next` as the open folder, or none. The tree and quick open start
 * over. `reveal` is false for a folder restored at launch, which must not
 * reopen the sidebar or overwrite the saved tab. */
export function setFolder(next: Folder | null, reveal = true) {
  replaceFolder(next);
  treeChildren.clear();
  treeExpanded.clear();
  folderReads.clear();
  rootError = listError = null;
  resetFolderSearch();
  $('folderHeader').hidden = next === null;
  $('fileFilter').hidden = next === null;
  $<HTMLInputElement>('fileFilter').value = '';
  $('folderName').textContent = next?.name ?? '';
  $('filesEmpty').textContent = t('noFolder');
  refreshQuickOpen();
  $('recentFolders').replaceChildren();
  renderTree();
  void loadRecentFolders();
  if (!next) return;
  if (reveal) {
    // Opening a folder is a request to see it.
    settings.sidebar = true;
    document.body.classList.remove('no-sidebar');
  }
  // Only an explicit open makes the tree the saved tab.
  showSidebarTab('files', reveal);
  void loadChildren('');
  void loadFolderFiles();
  void markOpenFile();
}

/** Marks the open document in the tree. Only Rust can tell where a file that
 * a dialog or a drop opened is. */
async function markOpenFile() {
  const asked = ++placeAsked;
  // Rust knows only where the file really is, not the linked folder it was opened in.
  const place = getFolder() ? openedAs() ?? await invoke('workspace_place').catch(() => null) : null;
  if (asked !== placeAsked) return;
  if (openPlace !== null) fileTitles.get(openPlace)?.removeAttribute('aria-current');
  openPlace = place;
  if (place !== null) fileTitles.get(place)?.setAttribute('aria-current', 'true');
}
onDocument(() => void markOpenFile());

let recentFolders: RecentFolder[] = [];

/** The folders to go to from here. The open one is the most recent. */
export const getRecentFolders = () => (getFolder() ? recentFolders.slice(1) : recentFolders);

/** Reads the folders opened before, and shows them when none is open. Names only: the
 * paths stay in Rust, which reopens one by its ID. */
export async function loadRecentFolders() {
  recentFolders = await invoke('workspace_recent').catch(() => null) ?? [];
  // A folder may have opened while the list was read.
  const shown = getFolder() ? [] : recentFolders;
  $('recentFolders').replaceChildren(...(shown.length === 0 ? [] : [
    el('div', { className: 'recent-title', textContent: t('recentFolders') }),
    ...shown.map(({ id, name }) => {
      const button = el('button', { className: 'recent-folder', textContent: name, title: name });
      button.onclick = () => void openRecentFolder(id);
      return button;
    }),
  ]));
}

export async function openRecentFolder(id: number) {
  try {
    setFolder(await invoke('workspace_open_recent', { id }));
  } catch (error) {
    report(error);
  }
}

/** Reads a folder's children into the tree ('' is the root). Only the latest read of a path may
 * write: an older one may answer after the folder was replaced, or collapsed and expanded again.
 * `failed` runs for a read that may still write; without it the tree stays as it is. `quiet` is
 * for a read the user did not ask for: its error is not shown. */
async function loadChildren(path: string, failed?: () => void, quiet = false) {
  const current = getFolder()?.id;
  const read = (folderReads.get(path) ?? 0) + 1;
  folderReads.set(path, read);
  const stale = () => !isCurrentFolder(current) || folderReads.get(path) !== read;
  try {
    const children = await invoke('workspace_children', { path });
    if (stale()) return;
    // Drawing the same rows again would lose the focus, and a click under way.
    if ((path !== '' || rootError === null) && same(treeChildren.get(path), children)) return;
    treeChildren.set(path, children);
    if (path === '') rootError = null;
  } catch (error) {
    if (stale()) return;
    if (path === '') {
      const text = errorText(error);
      if (quiet && text === rootError) return;
      rootError = text;
    }
    if (!quiet) {
      failed?.();
      report(error);
    }
    if (path !== '' && (!failed || quiet)) return;
  }
  renderTree();
}

/** One walk at a time. `again` asks for another when the one under way may have missed a file.
 * `quiet` is as for `loadChildren`, and ends when someone asks for the list meanwhile. */
async function loadFolderFiles(again = false, quiet = false) {
  const current = getFolder()?.id;
  if (listing === current) {
    listAgain ||= again;
    listQuiet &&= quiet;
    return;
  }
  listing = current;
  listQuiet = quiet;
  do {
    listAgain = false;
    await readFolderFiles(current);
  } while (listAgain && listing === current);
  if (listing === current) listing = undefined;
}

/** Reads folders of the tree again, without a word when one is gone. */
const loadAgain = (paths: Iterable<string>) =>
  Promise.all([...paths].map((path) => loadChildren(path, undefined, true)));

onReadAgain((reason) => {
  if (reason === 'focused') return void refreshFolder();
  if (reason !== 'asked') refreshFolderSearch();
  if (reason === 'saved') return;
  if (reason === 'saved as') void loadAgain(folderReads.keys());
  else if (rootError !== null) void loadChildren('');
  void loadFolderFiles(reason === 'saved as');
});

/** One at a time, so that returning to the window often does not pile up reads of a slow share. */
async function refreshFolder() {
  const current = getFolder()?.id;
  if (refreshing === current) return;
  refreshing = current;
  // A folder read for the first time reports its own error, so that read is left alone.
  const known = new Set(rootError === null ? treeChildren.keys() : ['', ...treeChildren.keys()]);
  await Promise.all([loadAgain(known), loadFolderFiles(false, true)]);
  if (refreshing === current) refreshing = undefined;
}

async function readFolderFiles(current: number | undefined) {
  try {
    const list = await invoke('workspace_files');
    // A list read from the folder that was open before this one is dropped.
    if (!list || list.folder !== current || !isCurrentFolder(current)) return;
    if (listError === null && same(getFolderFiles(), list.entries)) return;
    listError = null;
    setFolderFiles(list.entries);
    renderTree();
    refreshQuickOpen();
  } catch (error) {
    if (!isCurrentFolder(current)) return;
    const text = errorText(error);
    if (listQuiet && text === listError) return;
    if (!getFolderFiles()) setFolderFiles([]);
    refreshQuickOpen();
    listError = text;
    renderTree();
    if (!listQuiet) report(error);
  }
}

/** More rows than anyone reads, and few enough to draw at every key. */
const MAX_FILTERED = 200;

export function renderTree() {
  $('filesOpen').hidden = getFolder() !== null;
  fileTitles.clear();
  if (!getFolder()) {
    $('fileTree').replaceChildren();
    $('filesEmpty').hidden = false;
    return;
  }
  const query = $<HTMLInputElement>('fileFilter').value.trim();
  const found = query ? filterFiles(getFolderFiles() ?? [], query) : [];
  const rows: Row[] = query
    ? found.slice(0, MAX_FILTERED).map((entry) => ({ entry, depth: 0 }))
    : flattenTree(treeChildren.get('') ?? [], (path) => treeChildren.get(path), treeExpanded);
  replaceRows($('fileTree'), rows.map((row) => fileRow(row, query !== '')));
  const isCut = found.length > rows.length;
  $('filesEmpty').hidden = rows.length > 0 && !isCut;
  if (isCut) {
    $('filesEmpty').textContent = t('searchTruncated');
  } else if (rows.length === 0) {
    $('filesEmpty').textContent = query
      ? listError ?? (getFolderFiles() ? t('noFiles') : t('searching'))
      : rootError ?? (treeChildren.has('') ? t('emptyFolder') : t('searching'));
  }
}

function fileRow({ entry, depth }: Row, showsFolder: boolean): HTMLElement {
  const toggle = () => void toggleFolder(entry.path);
  const { row, title } = treeRow({
    key: entry.path,
    depth,
    title: entry.name,
    tooltip: entry.path,
    detail: showsFolder ? folderOf(entry) : '',
    fold: entry.dir ? { expanded: treeExpanded.has(entry.path), onToggle: toggle } : undefined,
    onClick: entry.dir ? toggle : (event) => {
      if (event.ctrlKey) openFolderWindow(entry.path);
      else void openFolderFile(entry.path);
    },
  });
  fileTitles.set(entry.path, title);
  if (entry.path === openPlace) title.setAttribute('aria-current', 'true');
  return row;
}

async function toggleFolder(path: string) {
  if (treeExpanded.has(path)) {
    treeExpanded.delete(path);
    renderTree();
    return;
  }
  treeExpanded.add(path);
  renderTree();
  // Read on expand; the first read is cached until the folder is read again.
  if (!treeChildren.has(path)) await loadChildren(path, () => treeExpanded.delete(path));
}
