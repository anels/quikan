// `loading` guards the editor while a replacement document is on its way.
import { $ } from './dom';
import { hideBanner, report, showBanner } from './banner';
import { allKept, trackOpened, trackMoved, trackReloaded, trackSaved, trimVisits } from './changes';
import { helpText } from './help';
import { resetOutline } from './sidebar';
import { recountSource } from './findbar';
import { getFolder, readFolderAgain } from './folderstate';
import { errorText, t } from './i18n';
import { invoke, type Doc } from './ipc';
import { setEditing, showPreview } from './layout';
import { clearHeadings } from './outline';
import { editor, preview } from './panes';
import { refreshRecentFiles } from './recentfiles';
import { isTop, moveReadingPosition, readingPositionFor, usablePlace, withReadingPositions, type RestorablePosition } from './readingposition';
import {
  advanceRevision, displayName, documentRevision, editRevision, getDoc, isEditing, isHelp, markHelp, readingHash, setDoc,
} from './session';
import { settings } from './settings';
import { wordCount } from './text';
import {
  dropFile, isHere, placeIn, recordMove, recordOpen, recordSaveAs, step, upcoming, visitIds, type Direction, type Visit,
} from './visits';

// Undo can match the old disk text while a different version is still being written.
let writing: { doc: Doc; text: string; done: Promise<unknown> } | null = null;
let lastTrim = 0;
let dirty = false;
let closing = false;
let closingWindow = false;
let saveNotice: { id: number; dismiss: () => void } | null = null;
let renderTimer = 0;
let pendingAnchor: string | null = null;
let pendingRestore: { place: RestorablePosition; hash: string; generation?: string } | null = null;
// A search result's line waits for the render it belongs to.
let pendingLine: number | null = null;
let loading = 0;
// Counts the documents asked for, so that a late answer does not undo a newer choice.
let openRequests = 0;
// The folder file behind the open document, to tell a jump from an open.
let folderFile: { folder: number | undefined; path: string; file: string } | null = null;
let changedWhileOpening = false;
let savingAs: { reload: boolean } | null = null;
let reloading: Promise<void> | null = null;
let reloadAgain = false;
// The reader asked: pictures may have changed as well, and a link may lead to another file.
let freshMedia = false;

export const isDirty = () => dirty;

function pendingReadingPlace(): RestorablePosition | null {
  if (!pendingRestore) return null;
  const { generation } = pendingRestore;
  if (generation !== undefined && (!settings.rememberReadingPosition || generation !== settings.readingGeneration)) return null;
  const { place, hash } = pendingRestore;
  if (!place.trusted || hash === readingHash(editor.text)) return place;
  // A newer layout can still recognize a block by content, but its old index may point elsewhere.
  const anchors = place.anchors.filter(({ key }) => key !== undefined);
  return anchors.length ? { ...place, anchors } : { ...place, trusted: false };
}

export function cancelReadingSave() {
  if (pendingRestore?.generation !== undefined) pendingRestore = null;
  preview.call('cancelReadingSave', settings.readingGeneration);
}

/** After the preview's page was lost, the next render goes back to where the reader was. */
export function restorePlace() {
  const doc = getDoc();
  // Keep a place still waiting for the render that the crash cut off.
  if (!settings.rememberReadingPosition || !doc?.path || pendingRestore) return;
  const hash = readingHash(editor.text);
  const generation = settings.readingGeneration;
  const place = readingPositionFor(doc, hash);
  if (place) pendingRestore = { place, hash, generation };
}

export function finishPreviewNavigation(revision: string | null) {
  if (!preview.isReady || revision !== documentRevision()) return;
  const anchor = pendingAnchor;
  const restore = anchor ? null : pendingReadingPlace();
  pendingAnchor = null;
  pendingRestore = null;
  if (anchor) preview.call('scrollToAnchor', anchor);
  else if (restore) preview.call('restoreReadingPosition', restore);
}

export function editorChanged() {
  const doc = getDoc();
  if (!doc) return;
  advanceRevision();
  setDirty(editor.text !== doc.text || Boolean(doc.copy) || pendingUndo() !== null);
  window.clearTimeout(renderTimer);
  renderTimer = window.setTimeout(drawEdits, 200);
}

function drawEdits() {
  renderTimer = 0;
  if (preview.isStopped) {
    // The edit may have removed what the preview crashed on, as on the Mac. Its
    // 'ready' asks for the text; a crash on this try stops it again.
    hidePreviewStopped();
    preview.wake();
  } else {
    render();
  }
  updateStats();
  recountSource();
}

/** Sends the last edits, if they still wait to be drawn, before a call that uses the page. */
export function flushRender() {
  if (!renderTimer) return;
  window.clearTimeout(renderTimer);
  drawEdits();
}

function render() {
  // A search jump belongs to this render, never to an older one finishing late.
  preview.call('setContent', editor.text, pendingLine ?? undefined, documentRevision());
  pendingLine = null;
}

/** Draws the open document again, if there is one. */
export function redraw() {
  if (getDoc()) render();
}

function setDirty(value: boolean) {
  // Rust has to know: Windows asks it, not this page, whether it may shut down.
  if (value !== dirty) void invoke('set_unsaved', { reason: value ? t('blocksShutdown') : null });
  dirty = value;
  $<HTMLButtonElement>('save').disabled = !dirty;
  updateTitle();
}

export function updateTitle() {
  const doc = getDoc();
  const name = doc ? displayName(doc) : '';
  $('title').textContent = name + (dirty ? ' •' : '') + (doc?.readOnly ? ` (${t('readOnly')})` : '');
  // The first line is the button's name and key.
  $('edit').title = $('edit').title.split('\n')[0] + (doc?.readOnly ? `\n${t('readOnlyReason')}` : '');
}

function updateLock() {
  const doc = getDoc();
  editor.locked = closingWindow || loading > 0 || isHelp(doc) || doc?.readOnly === true;
}

let accessChecks = 0;

/** The file may have been locked or unlocked while another app was in front. */
export async function checkReadOnly() {
  const doc = getDoc();
  if (!doc?.name) return;
  const check = ++accessChecks;
  const readOnly = await invoke('read_only', { id: doc.id });
  if (readOnly === null || getDoc() !== doc || check !== accessChecks) return;
  doc.readOnly = readOnly;
  updateLock();
  updateTitle();
}

function updateStats() {
  const { words, readingMinutes } = wordCount(getDoc() ? editor.text : '');
  $('stats').textContent = getDoc()
    ? [words === 1 ? t('wordsOne') : t('words', words), readingMinutes > 0 ? t('readingTime', readingMinutes) : '']
      .filter(Boolean).join(' · ')
    : '';
}

/** Shows `next`. `opened` replaces whatever is open. `reloaded` and `saved` are the same document:
 * the editor keeps its cursor and undo history, and after a save its text, which may already be
 * ahead of the file. `visit` is what Back or Forward returns to. */
function show(next: Doc, how: 'opened' | 'reloaded' | 'saved' = 'opened', visit?: Visit) {
  advanceRevision();
  setDoc(next);
  document.body.classList.add('has-doc');
  // One way: a document is replaced, never closed.
  for (const control of document.querySelectorAll<HTMLButtonElement>('[data-needs-document]')) control.disabled = false;
  for (const control of document.querySelectorAll<HTMLButtonElement>('[data-needs-file]')) control.disabled = !next.path;
  if (how === 'opened') {
    editor.load(next.text);
    resetOutline();
    clearHeadings();
  } else if (how === 'reloaded') {
    editor.update(next.text);
  }
  updateLock();
  // The text is drawn below, so an edit still waiting has nothing left to draw,
  // `update` above included. A save does not wake a stopped preview, so there the
  // edit goes on waiting to do it.
  if (how !== 'saved' && renderTimer) {
    window.clearTimeout(renderTimer);
    renderTimer = 0;
    recountSource();
  }
  setDirty(editor.text !== next.text || Boolean(next.copy));
  hideBanner();
  updateStats();
  if (how === 'opened') {
    const mode = settings.openMode;
    setEditing(!isHelp(next) && (mode === 'editor' || (mode === 'last' && settings.lastEditing)));
    if (visit || next.anchor) showPreview();
    if (pendingLine !== null && isEditing()) editor.scrollToLine(pendingLine - 1);
  }
  // Only a plain open restores; a reload or save keeps the reader where they are, or
  // where the open still waits to take them, and a search hit has its own line to show.
  if (how === 'opened') {
    pendingAnchor = next.anchor;
    pendingRestore = null;
  }
  if (visit ? !isTop(visit.place) : how === 'opened' && next.path && pendingLine === null && settings.rememberReadingPosition) {
    const hash = readingHash(next.text);
    const generation = visit ? undefined : settings.readingGeneration;
    const place = visit ? placeIn(visit, next.text) : readingPositionFor(next, hash);
    if (place) pendingRestore = { place, hash, generation };
  }
  if (how !== 'reloaded') void refreshRecentFiles();
  // The file may have changed in what the preview crashed on; a save brings nothing new.
  if (how !== 'saved') preview.wake();
  if (how === 'opened') preview.call('newDocument');
  preview.call('setBaseURL', next.baseUrl);
  // Until the frame is ready, its 'ready' handler does the first draw.
  if (preview.isReady) render();
  if (how === 'opened') void trackOpened(next);
  else if (how === 'reloaded') trackReloaded(next);
  else trackSaved(next, true);
  // Batch retirements so ordinary navigation needs no extra round trip.
  if (next.id - lastTrim >= 64) {
    lastTrim = next.id;
    trimVisits(next.id, visitIds());
  }
}

// Only a write that can invalidate an apparently clean buffer delays switching.
function pendingUndo() {
  return writing && writing.doc === getDoc() && editor.text === writing.doc.text && editor.text !== writing.text
    ? writing.done : null;
}

/** Resolves true when an action may replace the current document. */
async function confirmDiscard(): Promise<boolean> {
  const doc = getDoc();
  for (let pending = pendingUndo(); pending; pending = pendingUndo()) {
    await pending;
    if (getDoc() !== doc) return false;
  }
  if (savingAs || closingWindow) return false;
  if (!dirty) return true;
  const choice = await askAboutEdits();
  return choice === 'discard' || (choice === 'save' && await save());
}

async function askAboutEdits(): Promise<string> {
  const dialog = $<HTMLDialogElement>('confirm');
  if (dialog.open) return 'cancel';
  dialog.returnValue = 'cancel';
  $('confirmFile').textContent = displayName(getDoc()!);
  dialog.showModal();
  await new Promise((resolve) => dialog.addEventListener('close', resolve, { once: true }));
  // The dialog gives the focus back to the button that asked, not to the text being written.
  if (dialog.returnValue === 'cancel' && isEditing()) editor.focus();
  return dialog.returnValue;
}

/** A close approval covers one editor version, even while the reading history drains. */
export async function closeDocument(): Promise<void> {
  // A file that is slow to open must not keep the window open.
  if (closing || savingAs) return;
  closing = true;
  let id = getDoc()?.id;
  const hasEdits = () => {
    const doc = getDoc();
    // A copy is nowhere but here until it is saved.
    return !!doc && (editor.text !== doc.text || Boolean(doc.copy));
  };
  // Another document that arrives meanwhile ends the request: the answer was not about that one.
  const stillHere = () => getDoc()?.id === id && !savingAs;
  try {
    while (stillHere()) {
      const pending = pendingUndo();
      if (pending) {
        await pending;
        continue;
      }
      let approved = editRevision;
      if (hasEdits()) {
        const choice = await askAboutEdits();
        if (choice === 'cancel' || !stillHere()) return;
        if (approved !== editRevision) continue;
        if (choice === 'save') {
          let saved = false;
          await save(undefined, (document) => {
            id = document.id;
            saved = true;
          });
          if (!saved || !stillHere()) return;
          if (hasEdits()) continue;
          approved = editRevision;
        } else if (choice !== 'discard') return;
      }

      await allKept();
      if (!stillHere()) return;
      if (pendingUndo() || (approved !== editRevision && hasEdits())) continue;

      // No edits or document replacements may start after the final check.
      closingWindow = true;
      updateLock();
      try {
        await invoke('close_window');
      } finally {
        // A file that was being read may have arrived since.
        closingWindow = false;
        updateLock();
      }
      return;
    }
  } catch (error) {
    report(error);
  } finally {
    closing = false;
  }
}

// The host runs commands in parallel, so two writes in flight could land in
// either order. Each save starts once the one before has finished.
let lastSave: Promise<unknown> = Promise.resolve();

export function save(confirmation?: number, onSaved?: (document: Doc) => void): Promise<boolean> {
  // Untitled goes straight to Save As, which turns away a second press while
  // its dialog is open; queued, that press would open the dialog again.
  const asked = getDoc();
  if (asked?.name === '') return saveAs(onSaved);
  const next = lastSave.then(() => saveNow(asked, confirmation, onSaved));
  lastSave = next.catch(() => {});
  return next;
}

async function saveNow(asked: Doc | null, confirmation?: number, onSaved?: (document: Doc) => void): Promise<boolean> {
  // Rust takes the bytes of a reload as what the next save may replace, so a
  // save must not start before the reload has settled whose text wins.
  while (reloading) await reloading;
  const doc = getDoc();
  // A queued save is for the document it was asked for, not one opened since.
  // A reload replaces the object but keeps the id.
  if (!doc || doc.id !== asked?.id || (loading && !closing) || savingAs || closingWindow) return false;
  if (!doc.name) return saveAs(onSaved);
  const text = editor.text;
  try {
    const done = invoke('save', { id: doc.id, text, confirmation });
    writing = { doc, text, done: done.catch(() => {}) };
    await done;
    readFolderAgain('saved');
    if (getDoc() === doc) doc.text = text;
  } catch (error) {
    if (getDoc() !== doc) return false;
    const message = String(error);
    const version = /^conflict:(\d+)$/.exec(message)?.[1];
    const saveCopy = () => { if (getDoc() === doc) void saveAs(); };
    let dismiss: () => void;
    if (version) {
      dismiss = showBanner(`${t('conflict')} ${t('conflictChoices', t('overwrite'), t('saveAs'))}`, [
        ['overwrite', () => { if (getDoc() === doc) void save(Number(version)); }],
        ['saveAs', saveCopy], ['cancel', () => {}],
      ]);
    } else if (message === 'conflict' || message === 'cannot_coordinate') {
      dismiss = showBanner(errorText(message), [['saveAs', saveCopy], ['cancel', () => {}]]);
    } else {
      dismiss = showBanner(errorText(error), [['cancel', () => {}]]);
    }
    saveNotice = { id: doc.id, dismiss };
    return false;
  } finally {
    writing = null;
    // Success advances the baseline. A failed write leaves it where it was.
    if (getDoc() === doc) setDirty(editor.text !== doc.text);
  }
  if (getDoc() !== doc) return false;
  if (saveNotice?.id === doc.id) {
    saveNotice.dismiss();
    saveNotice = null;
  }
  trackSaved(doc);
  onSaved?.(doc);
  return !dirty;
}

export async function saveAs(onSaved?: (saved: Doc) => void): Promise<boolean> {
  const doc = getDoc();
  // Save As can target the file that is still being written.
  while (writing && writing.doc === doc) {
    await writing.done;
    if (getDoc() !== doc) return false;
  }
  if (!doc || (loading && !closing) || savingAs || reloading || closingWindow) return false;
  const text = editor.text;
  const operation = { reload: false };
  savingAs = operation;
  let failure: string | undefined;
  try {
    const saved = await invoke('save_as', {
      id: doc.id, text, suggested: doc.name || doc.copy || 'Untitled.md',
      prompt: { title: t('replaceExisting'), overwrite: t('overwrite'), cancel: t('cancel') },
    });
    if (saved) readFolderAgain('saved as');
    if (!saved || getDoc() !== doc) return false;
    recordSaveAs(doc, saved);
    show(saved, 'saved');
    if (saved.text === text) onSaved?.(saved);
    // The host rereads the file, which may already differ from the submitted snapshot.
    return !dirty && editor.text === text;
  } catch (error) {
    failure = String(error);
    return false;
  } finally {
    savingAs = null;
    // The dialog may have held back a change to the old file, or a save to the new one.
    const { reload: deferred } = operation;
    const id = getDoc()?.id;
    if (deferred && !dirty) await reload();
    // Each queued read replaces the document object but keeps the session ID.
    if (getDoc()?.id === id) {
      if (deferred && dirty) showFileChanged(failure);
      else if (failure !== undefined) report(failure);
    }
  }
}

/** The name typed for the file, or `null` when the reader gave none. */
async function askForName(current: string): Promise<string | null> {
  const dialog = $<HTMLDialogElement>('rename');
  const field = $<HTMLInputElement>('renameName');
  if (dialog.open) return null;
  dialog.returnValue = 'cancel';
  field.value = current;
  dialog.showModal();
  field.focus();
  // The extension is usually kept, so typing replaces only what is before it.
  const end = current.lastIndexOf('.');
  field.setSelectionRange(0, end > 0 ? end : current.length);
  $('renameCancel').onclick = () => dialog.close('cancel');
  await new Promise((resolve) => dialog.addEventListener('close', resolve, { once: true }));
  if (isEditing()) editor.focus();
  return dialog.returnValue === 'ok' && field.value !== current ? field.value : null;
}

export async function renameDocument() {
  const doc = getDoc();
  if (!doc?.path) return;
  const name = await askForName(doc.name);
  if (name !== null) await relocate(doc.id, (id) => invoke('rename_document', { id, name }));
}

export function moveDocument() {
  const doc = getDoc();
  if (doc?.path) void relocate(doc.id, (id) => invoke('move_document', { id }));
}

/** Moves the open file. The text stays as it is, saved or not. */
async function relocate(id: number, move: (id: number) => Promise<Doc | null>) {
  // A save still being written would go to the old path.
  while (writing && writing.doc === getDoc()) await writing.done;
  // A reload under way would drop the typed name without a word.
  while (reloading) await reloading;
  const doc = getDoc();
  if (doc?.id !== id || loading || savingAs || reloading || closingWindow) return;
  // As for Save As: saves and change reports wait until the file has its new name.
  const operation = { reload: false };
  savingAs = operation;
  let failure: string | undefined;
  try {
    const moved = await move(id);
    if (!moved?.path || getDoc()?.id !== id) return;
    if (settings.rememberReadingPosition) {
      const generation = settings.readingGeneration;
      const destination = moved.path;
      void withReadingPositions(() => {
        if (!settings.rememberReadingPosition || generation !== settings.readingGeneration) return;
        moveReadingPosition(doc.path!, destination);
        if (doc.readingPath && moved.readingPath) moveReadingPosition(doc.readingPath, moved.readingPath);
      }).catch(console.warn);
    }
    recordMove(doc.path!, moved.path);
    trackMoved(doc.path!, moved.path);
    show(moved, 'saved');
    readFolderAgain('saved as');
  } catch (error) {
    failure = String(error);
  } finally {
    savingAs = null;
    if (operation.reload && !dirty) await reload();
    if (getDoc()?.id === id) {
      if (operation.reload && dirty) showFileChanged(failure);
      else if (failure !== undefined) report(failure);
    }
  }
}

/** The host may report a dropped file while a save question owns the window. */
export function openPending() {
  if ($<HTMLDialogElement>('confirm').open || savingAs || closingWindow) {
    showBanner(t('openAfterSaveQuestion'), [['ok', () => {}]]);
    return;
  }
  // The name being typed was for the document this replaces.
  if ($<HTMLDialogElement>('rename').open) $<HTMLDialogElement>('rename').close('cancel');
  void open('open_pending');
}

export function open(command: 'open_dialog' | 'open_pending' | 'open_last_file') {
  return replaceDocument(() => invoke(command));
}

export async function openRecentFile(id: number): Promise<boolean> {
  const opened = await replaceDocument(() => invoke('open_recent_file', { id }));
  // Rust drops a file that is gone, which moves the ones after it.
  if (!opened) await refreshRecentFiles();
  return opened;
}

/** A file of the folder tree, search or quick open, in a window of its own. */
export function openFolderWindow(path: string) {
  void invoke('open_workspace_window', { path, folder: getFolder()?.id ?? null }).catch(report);
}

/** An unsaved copy of the document, edits and all, in a new window. */
export function duplicateDocument() {
  const doc = getDoc();
  if (!doc) return;
  const full = doc.name || doc.copy || '';
  const dot = full.lastIndexOf('.');
  const [base, extension] = dot > 0 ? [full.slice(0, dot), full.slice(dot)] : [full || t('untitled'), '.md'];
  void invoke('duplicate_window', { id: doc.id, text: editor.text, name: t('copyName', base) + extension }).catch(report);
}

export function openFolderFile(path: string, line?: number) {
  const request = ++openRequests;
  const folder = getFolder()?.id ?? null;
  const sameFolder = () => folder === (getFolder()?.id ?? null);
  const jump = () => {
    if (line !== undefined) {
      // With only the editor on screen the page has no place to report, so Back leaves the document.
      preview.callWithText('scrollToLine', line, true);
      if (isEditing()) editor.scrollToLine(line - 1);
    }
  };
  const open = () => replaceDocument(
    () => sameFolder() ? invoke('open_workspace_file', { path, folder }) : Promise.resolve(null), path, line,
  );
  // Opening the open file again would reread it over unsaved text.
  const file = loading ? null : getDoc()?.path;
  if (!file) return open();
  if (openedAs() === path) {
    jump();
    return Promise.resolve();
  }
  // Opened by a dialog, a drop or the command line: only Rust can tell.
  return invoke('workspace_is_open_document', { path, folder }).catch(() => false)
    .then((same): unknown => {
      if (request !== openRequests || !sameFolder()) return undefined;
      return same && getDoc()?.path === file ? jump() : open();
    });
}

/** F1: the help page takes the place of the document, after asking about unsaved changes. */
export async function showHelp() {
  await replaceDocument(helpPage);
}

async function helpPage(): Promise<Doc> {
  const page = await invoke('new_document');
  markHelp(page.id);
  return { ...page, text: helpText() };
}

/**
 * The restored place the page goes to once it is drawn. Until then it is at its top, which is not a
 * place the reader left. A heading that a link named is not kept for a reader who leaves that soon.
 */
const arriving = () => {
  const place = pendingReadingPlace();
  return place && usablePlace(place);
};

/** Alt+Left and Alt+Right: the place the reader was before, in this document or another. */
export async function goTo(direction: Direction) {
  const visit = upcoming(direction);
  // A second press while the first still loads would take the same step again.
  if (!visit || loading) return;
  if (isHere(visit)) {
    showPreview();
    step(direction, visit, arriving());
    const place = placeIn(visit, editor.text);
    // What still waits for a render would take the reader away again.
    pendingAnchor = null;
    pendingRestore = preview.isReady || isTop(place) ? null : { place, hash: readingHash(editor.text) };
    preview.call('returnToPlace', place);
    return;
  }
  const ask = async () => {
    try {
      return await (visit.help ? helpPage() : invoke('open_visited', { id: visit.id }));
    } catch (error) {
      // Skip missing or unsupported files, but keep a visit after a transient I/O error.
      if (error === 'not_a_readable_file' || error === 'not_utf8' || error === 'too_large') dropFile(visit);
      throw error;
    }
  };
  await replaceDocument(ask, undefined, undefined, { direction, visit });
}

export async function newDocument() {
  if (!(await replaceDocument(() => invoke('new_document')))) return;
  setEditing(true);
  editor.focus();
}

/** Shows the document `ask` answers with, and tells whether there was one. `path` is its place in
 * the open folder, `line` where to scroll, `going` set by Back and Forward. The editor is locked
 * meanwhile: input accepted in flight would be lost on arrival. */
async function replaceDocument(
  ask: () => Promise<Doc | null>, path?: string, line?: number, going?: { direction: Direction; visit: Visit },
): Promise<boolean> {
  openRequests++;
  if (!(await confirmDiscard()) || closingWindow) return false;
  loading++;
  updateLock();
  // Another folder may be opened before the answer comes.
  const folder = getFolder()?.id;
  try {
    const next = await ask();
    // A big document read first can arrive after a small one opened since. Ids only grow.
    if (!next || next.id < (getDoc()?.id ?? 0)) return false;
    pendingLine = line ?? null;
    folderFile = path !== undefined && next.path ? { folder, path, file: next.path } : null;
    if (going) step(going.direction, going.visit, arriving());
    else recordOpen(next, arriving());
    show(next, 'opened', going?.visit);
    return true;
  } catch (error) {
    report(error);
    return false;
  } finally {
    loading--;
    updateLock();
    if (!loading && changedWhileOpening) {
      changedWhileOpening = false;
      fileChanged(true);
    }
  }
}

/** The open document's place in the folder, when it was opened by that. */
export const openedAs = () =>
  (folderFile?.folder === getFolder()?.id && folderFile?.file === getDoc()?.path ? folderFile?.path : undefined);

export function fileChanged(autoReload: boolean) {
  if (closingWindow) return;
  // Rust may already be at the next document, which this change is about.
  if (loading && autoReload) changedWhileOpening = true;
  if (!getDoc()?.name || (!dirty && !autoReload)) return;
  if (dirty && !savingAs) showFileChanged();
  else void reload();
}

function showFileChanged(failure?: string) {
  const message = [failure === undefined ? '' : errorText(failure), t('changed'), t('changedChoices', t('reload'), t('keep'))]
    .filter(Boolean).join(' ');
  showBanner(message, [['reload', () => void reload(true)], ['keep', () => {}]]);
}

export async function reload(fresh = false) {
  freshMedia ||= fresh;
  if (savingAs) {
    savingAs.reload = true;
    return;
  }
  reloadAgain = true;
  // One read at a time, or the first would look like typing to the second.
  if (reloading) return;
  reloading = readUntilCurrent();
  await reloading;
}

async function readUntilCurrent() {
  do {
    reloadAgain = false;
    await readAgain();
    // A change reported meanwhile is read too, but never over unsaved text.
  } while (reloadAgain && !dirty);
  // What the reader asked for ends here, done or not: the next reload may be an automatic one.
  freshMedia = false;
  reloading = null;
}

async function readAgain() {
  const current = getDoc();
  if (!current?.name) return;
  const before = editor.text;
  try {
    const fresh = freshMedia;
    freshMedia = false;
    const next = await invoke('reload', { id: current.id, fresh });
    // Another document may have taken this one's place while it was read.
    if (!next || getDoc() !== current || next.id !== current.id || closingWindow) return;
    if (editor.text !== before) {
      // Typed while the file was being read: those words win until the user says.
      await invoke('keep_mine', { id: current.id });
      if (getDoc() === current) showFileChanged();
      return;
    }
    // Back to the file as it was last read, so that Ctrl+Z brings back only the
    // text given up here, on top of what another program has written since.
    if (dirty) editor.update(current.text, true);
    show(next, 'reloaded');
  } catch (error) {
    report(error);
  }
}

/** Tells that the preview stopped, with a way to draw it again. */
export function showPreviewStopped() {
  showBanner(t('previewCrashed'), [['reloadDocument', () => preview.wake()], ['cancel', () => {}]]);
}

/** Another message that took its place stays: it may ask about the file. */
function hidePreviewStopped() {
  if ($('banner').firstChild?.textContent === t('previewCrashed')) hideBanner();
}

/** Ctrl+R: like reload, after asking about unsaved changes. */
export async function userReload() {
  // Without a file there is nothing to go back to, whatever the answer.
  if (!getDoc()?.name || !(await confirmDiscard()) || closingWindow) return;
  preview.wake();
  await reload(true);
}
