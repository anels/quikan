import { $, el } from './dom';
import { openFolderFile, openFolderWindow } from './documents';
import { report } from './banner';
import { useFolderHit } from './findbar';
import { getFolder } from './folderstate';
import { t } from './i18n';
import { invoke, type Hit, type SearchBatch, type SearchDone } from './ipc';
import { groupHits, hitParts, SearchQueue, type SearchEvent } from './workspace';

const searchQueue = new SearchQueue();
let searchHits: Hit[] = [];
// What the hits were found with: the field may already hold the next query.
let searchedFor = '';
let searchDone: SearchDone | null = null;
/** The same search runs again after a save. The results on screen stay until it is done. */
let refreshing = false;
let folderSearchTimer = 0;
let folderSearchRenderTimer = 0;

/** Another folder is open, or none. What was typed is looked for in the new one. */
export function resetFolderSearch() {
  searchQueue.reset();
  refreshing = false;
  searchHits = [];
  searchDone = null;
  const input = $<HTMLInputElement>('workspaceSearch');
  if (!getFolder()) input.value = '';
  if (input.value.trim()) void startFolderSearch();
  else renderSearch();
}

export function refreshFolderSearch() {
  if ($<HTMLInputElement>('workspaceSearch').value.trim()) void startFolderSearch(true);
}

export function scheduleFolderSearch() {
  window.clearTimeout(folderSearchTimer);
  folderSearchTimer = window.setTimeout(() => void startFolderSearch(), 200);
}

function applySearchEvent(event: SearchEvent) {
  if ('hits' in event) {
    searchHits.push(...event.hits);
  } else {
    searchDone = event;
  }
}

/** Applies an event from Rust unless it belongs to an older search. */
function receive(payload: SearchEvent, repaint: () => void) {
  const accepted = searchQueue.accept(payload);
  if (!accepted) return;
  applySearchEvent(accepted);
  repaint();
}

export const searchBatchReceived = (payload: SearchBatch) => receive(payload, scheduleSearchRender);
export const searchDoneReceived = (payload: SearchDone) => receive(payload, renderSearch);

async function startFolderSearch(refresh = false) {
  const query = $<HTMLInputElement>('workspaceSearch').value.trim();
  searchHits = [];
  searchedFor = query;
  // Only complete results are worth keeping on screen.
  refreshing = refresh && (refreshing || searchDone !== null);
  searchDone = null;
  const token = searchQueue.begin();
  renderSearch();
  if (!getFolder()) return;
  try {
    const generation = await invoke('workspace_search', { query });
    const early = searchQueue.resolve(token, generation);
    // A newer request owns the pane now.
    if (!early) return;
    for (const event of early) applySearchEvent(event);
    renderSearch();
  } catch (error) {
    if (!searchQueue.fail(token)) return;
    report(error);
    // What the search before found is still on screen, and stays.
    if (refreshing) return;
    // No event will come: stop saying "Searching…".
    searchDone = { generation: 0, count: 0, truncated: false };
    renderSearch();
  }
}

/** Batches arrive per file; repaint at most every 100 ms. */
function scheduleSearchRender() {
  if (folderSearchRenderTimer) return;
  folderSearchRenderTimer = window.setTimeout(() => {
    folderSearchRenderTimer = 0;
    renderSearch();
  }, 100);
}

/** The status line when there are no results to list, or null when there are. */
function statusWithoutResults(): string | null {
  if (!getFolder()) return t('noFolder');
  if ($<HTMLInputElement>('workspaceSearch').value.trim() === '') return '';
  if (!searchDone && searchHits.length === 0) return t('searching');
  return null;
}

const summary = (matches: number, files: number) => t(
  'searchSummary',
  matches === 1 ? t('searchHitsOne') : t('searchHits', matches),
  files === 1 ? t('searchFilesOne') : t('searchFiles', files),
);

function renderSearch() {
  if (refreshing && !searchDone) return;
  const status = $('searchStatus');
  const results = $('searchResults');
  $('searchOpen').hidden = getFolder() !== null;
  $('searchSaved').hidden = !getFolder() || $<HTMLInputElement>('workspaceSearch').value.trim() === '';
  const alone = statusWithoutResults();
  if (alone !== null) {
    status.textContent = alone;
    results.replaceChildren();
    return;
  }
  const groups = groupHits(searchHits);
  status.textContent = searchHits.length === 0 && searchDone
    ? t('searchEmpty')
    : summary(searchHits.reduce((sum, hit) => sum + hit.matches, 0), groups.length) + (searchDone?.truncated ? ` · ${t('searchTruncated')}` : '');
  const rows: HTMLElement[] = [];
  const query = searchedFor;
  for (const group of groups) {
    const name = group.path.split('/').pop() || group.path;
    rows.push(el('div', { className: 'search-file', textContent: name, title: group.path }));
    for (const hit of group.hits) {
      const row = el('div', { className: 'search-hit' });
      row.append(el('span', { className: 'search-line', textContent: String(hit.line) }));
      const text = el('span', { className: 'search-text' });
      text.append(...hitParts(hit.text, query).map((part) => (part.match ? el('mark', { textContent: part.text }) : part.text)));
      row.append(text);
      row.onclick = (event) => {
        if (event.ctrlKey) return openFolderWindow(hit.path);
        useFolderHit(query);
        void openFolderFile(hit.path, hit.line);
      };
      rows.push(row);
    }
  }
  results.replaceChildren(...rows);
}
