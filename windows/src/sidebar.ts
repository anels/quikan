import { $ } from './dom';
import { settings } from './settings';

let pinned = false;
let hasHeadings = false;

export function updateSidebar(headings = hasHeadings) {
  hasHeadings = headings;
  const compact = window.innerWidth < 700 || (document.body.classList.contains('editing') && window.innerWidth < 1050);
  const hideOutline = !$('outlinePane').hidden && (!hasHeadings || compact) && !pinned;
  const visible = settings.sidebar && !hideOutline;
  document.body.classList.toggle('no-sidebar', !visible);
  $('sidebarToggle').setAttribute('aria-expanded', String(visible));
}

export function resetOutline() {
  pinned = false;
  updateSidebar(false);
}

export function showSidebarTab(tab: typeof settings.sidebarTab, persist = true) {
  if (persist) {
    settings.sidebarTab = tab;
    if (tab === 'outline') pinned = true;
  }
  const tabs = [['tabOutline', 'outline'], ['tabFiles', 'files'], ['tabSearch', 'search']] as const;
  for (const [id, name] of tabs) {
    $(id).classList.toggle('active', tab === name);
    $(id).setAttribute('aria-selected', String(tab === name));
  }
  $('outlinePane').hidden = tab !== 'outline';
  $('filesPane').hidden = tab !== 'files';
  $('searchPane').hidden = tab !== 'search';
  updateSidebar();
}

export function toggleSidebar() {
  pinned = document.body.classList.contains('no-sidebar');
  settings.sidebar = pinned;
  updateSidebar();
}
