import { $ } from './dom';
import { t } from './i18n';
import { hideMenus } from './openmenus';
import { editor, preview } from './panes';
import { getDoc, isEditing } from './session';

type SearchTarget = 'preview' | 'editor';
let searchTarget: SearchTarget = 'preview';

const findBar = $('findbar');
const findInput = $<HTMLInputElement>('find');
const replaceBar = $('replacebar');
const replaceInput = $<HTMLInputElement>('replace');

export const isFindOpen = () => !findBar.hidden;

type Count = { current: number; total: number; heading?: string };
let source: Count | undefined;
let rendered: Count | undefined;

/** The outline's side of the match: marks the section of this anchor and returns its title. */
let showSection = (_anchor: string): string | undefined => undefined;
export const connectSections = (show: typeof showSection) => { showSection = show; };

function showMatches() {
  const split = isEditing() && !$('preview').hidden && !!findInput.value;
  $('findTargets').hidden = !split;
  $('matches').hidden = split;
  const active = searchTarget === 'editor' ? source : rendered;
  const count = (result?: Count) => {
    if (!result) return '';
    if (result === active && result.current > 0) return result.current + '/' + result.total;
    return String(result.total);
  };
  if (split) {
    $('findSource').textContent = t('source') + ' ' + count(source);
    $('findPreview').textContent = t('preview') + ' ' + count(rendered);
    $('findSource').setAttribute('aria-pressed', String(searchTarget === 'editor'));
    $('findPreview').setAttribute('aria-pressed', String(searchTarget === 'preview'));
  } else {
    $('matches').textContent = !findInput.value || !active ? '' : active.total ? count(active) : t('noMatches');
  }
  // The section of the preview's current match, which the outline follows too.
  const anchor = searchTarget === 'preview' ? rendered?.heading : undefined;
  const title = showSection(anchor ?? '');
  $('findSection').hidden = !title;
  $('findSection').textContent = title ? '· ' + title : '';
  $('findSection').title = title ?? '';
  updateButtons();
}

/** A query still waiting for its search can be moved to and replaced, whatever the last one found. */
function updateButtons() {
  const none = !findInput.value || (!searchPending && (searchTarget === 'editor' ? source : rendered)?.total === 0);
  for (const id of ['findPrev', 'findNext', 'replaceOne', 'replaceAll']) {
    const button = $<HTMLButtonElement>(id);
    // A disabled button drops the focus, and the keys of the find bar with it.
    if (none && document.activeElement === button) findInput.focus();
    button.disabled = none;
  }
}

/** For another document: the preview's last match and its section were the old one's. */
export function forgetMatch() {
  rendered = undefined;
  showMatches();
}

export function previewMatchesChanged(current: number, total: number, heading?: string) {
  if (findBar.hidden) return;
  rendered = { current, total, heading };
  showMatches();
}

function target(pane: SearchTarget) {
  searchTarget = pane;
  replaceBar.hidden = pane !== 'editor';
  runSearch(findInput.value);
  findInput.focus();
}

$('findSource').onclick = () => target('editor');
$('findPreview').onclick = () => target('preview');

export function openFind(withReplace = false) {
  if (!getDoc()) return;
  hideMenus();
  const keep = !findBar.hidden && document.activeElement === findInput;
  findBar.hidden = false;
  const useEditor = isEditing() && (withReplace || $('preview').hidden || editor.hasFocus);
  // Replace starts with the selected text, unless that is blank or spans lines.
  if (withReplace && useEditor && editor.hasFocus && !editor.locked) {
    const { from, to } = editor.selection;
    const selected = editor.text.slice(from, to);
    if (selected.trim() && !selected.includes('\n')) findInput.value = selected;
  }
  target(useEditor ? 'editor' : keep ? searchTarget : 'preview');
  findInput.select();
}

function runSearch(query: string, select = true) {
  searchPending = false;
  window.clearTimeout(searchTimer);
  rendered = undefined;
  source = undefined;
  if (!query) {
    preview.call('clearSearch');
    editor.clearSearch();
  } else {
    if (isEditing()) source = editor.search(query, select && searchTarget === 'editor');
    if (!$('preview').hidden) {
      // While the editor is the target, the preview marks its matches but no current one.
      if (searchTarget === 'editor') preview.call('search', query, false, { highlightCurrent: false });
      else preview.call('search', query, select);
    }
  }
  showMatches();
}

export function refreshSearchLayout() {
  if (findBar.hidden) return;
  if (!isEditing()) searchTarget = 'preview';
  if ($('preview').hidden) searchTarget = 'editor';
  replaceBar.hidden = searchTarget !== 'editor';
  runSearch(findInput.value, false);
}

/** Leaves the query of a folder search result for Ctrl+F. An open find bar marks it at once. */
export function useFolderHit(query: string) {
  findInput.value = query;
  if (!findBar.hidden) runSearch(query, false);
}

export function recountSource() {
  if (findBar.hidden || !isEditing() || !findInput.value || searchPending) return;
  source = editor.search(findInput.value, false);
  showMatches();
}

let searchTimer = 0;
let searchPending = false;

/** Waits like the macOS app's asTypedDebounce, so a keystroke burst scans once. */
function scheduleSearch() {
  searchPending = true;
  window.clearTimeout(searchTimer);
  searchTimer = window.setTimeout(() => runSearch(findInput.value), 150);
  updateButtons();
}

/** Applies a pending typed query without moving, before a move acts on it. */
function flushSearch() {
  if (searchPending) runSearch(findInput.value, false);
}

export function moveMatch(step: 1 | -1) {
  if (!findInput.value) return;
  if (searchPending && step > 0) {
    // The search itself goes to a match.
    runSearch(findInput.value);
    return;
  }
  flushSearch();
  if (searchTarget === 'editor') {
    if (step > 0) editor.findNext();
    else editor.findPrevious();
    recountSource();
  } else {
    preview.call(step > 0 ? 'searchNext' : 'searchPrevious');
  }
}

export function closeFind() {
  if (findBar.contains(document.activeElement)) {
    if (searchTarget === 'editor') editor.focus();
    else $('preview').focus();
  }
  findBar.hidden = true;
  replaceBar.hidden = true;
  runSearch('');
}

/** Searches the preview for what the outline's filter did not find among the headings. */
export function findInDocument(query: string) {
  // Not openFind, which would search for the old query first and move the preview to it.
  hideMenus();
  findBar.hidden = false;
  findInput.value = query;
  target('preview');
  findInput.select();
}

findInput.addEventListener('input', scheduleSearch);
findInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    moveMatch(event.shiftKey ? -1 : 1);
  } else if (event.key === 'Escape') {
    event.preventDefault();
    closeFind();
  }
});
$('findPrev').onclick = () => moveMatch(-1);
$('findNext').onclick = () => moveMatch(1);
$('findClose').onclick = closeFind;
/** Replaces in the visible editor only, with the latest typed query. */
function replaceWith(replace: (text: string) => void) {
  if (!findInput.value || !isEditing() || searchTarget !== 'editor') return;
  flushSearch();
  replace(replaceInput.value);
  recountSource();
}
$('replaceOne').onclick = () => replaceWith((text) => editor.replaceCurrentWith(text));
$('replaceAll').onclick = () => replaceWith((text) => editor.replaceAllWith(text));
