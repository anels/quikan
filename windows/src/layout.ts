// Which of the editor, the preview and the sidebar are on screen.
import { $ } from './dom';
import { refreshSearchLayout } from './findbar';
import { editor, preview } from './panes';
import { getDoc, isEditing, recordEditing } from './session';
import { settings } from './settings';
import { updateSidebar } from './sidebar';

export function setEditing(value: boolean) {
  recordEditing(value);
  document.body.classList.toggle('editing', value);
  $('edit').setAttribute('aria-pressed', String(value));
  layoutPanes();
}

/** Ctrl+E: shows or hides the editor while a document is open. */
export function toggleEditing() {
  if (!getDoc()) return;
  setEditing(!isEditing());
  settings.lastEditing = isEditing();
}

/** Leaves the editor when it hides the preview, for a jump inside the page. */
export function showPreview() {
  if ($('preview').hidden) setEditing(false);
}

const editorOnly = () => isEditing() && window.innerWidth < 700;

/** True while the editor and the preview are both on screen. */
export const isSplitView = () => isEditing() && !$('preview').hidden;

/** The page is laid out behind the editor as if it showed, and cannot tell. */
export const tellInSight = () => preview.call('setInSight', !$('preview').hidden);

export function applyScrollSync(editorLeads = false) {
  if (isSplitView() && !settings.syncScrolling) {
    // Tasks are still editable when the two panes scroll independently.
    preview.call('setScrollSyncEnabled', false, false, true);
  } else if (editorLeads) {
    preview.call('setScrollSyncEnabled', true, true);
    editor.reportScroll();
  } else {
    preview.call('setScrollSyncEnabled', isSplitView());
  }
}

let searchedPanes = '';

function layoutPanes() {
  updateSidebar();
  // The preview comes back next to an editor that was on screen without it.
  const isBack = isEditing() && $('preview').hidden && !editorOnly();
  $('preview').hidden = editorOnly();
  $('showPreview').hidden = !editorOnly();
  tellInSight();
  applyScrollSync(isBack);
  // Only for other panes: a new search would start from the match in view and lose the one
  // the reader is on. The preview counts again by itself after each render.
  const panes = `${isEditing()} ${$('preview').hidden}`;
  if (panes !== searchedPanes) refreshSearchLayout();
  searchedPanes = panes;
}

window.addEventListener('resize', () => {
  if ($('preview').hidden !== editorOnly()) layoutPanes();
  else updateSidebar();
});
