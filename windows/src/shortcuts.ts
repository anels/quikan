import { commandFor, goToSection, isAvailable, keyName, type KeyPress } from './commands';
import { $ } from './dom';
import { closeFind, isFindOpen } from './findbar';
import { anyMenuOpen, hideMenus } from './openmenus';
import { jumpToHeading } from './outline';
import { openPalette } from './palette';

/** Returns true when the key was one of the app's. */
function shortcut(e: KeyPress): boolean {
  if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
    goToSection(e.key === 'ArrowDown' ? 1 : -1);
    return true;
  }
  if (e.key === 'Escape' && isFindOpen()) { closeFind(); return true; }
  // Not in the table: the palette is made from it.
  if (e.ctrlKey && !e.altKey && keyName(e).toLowerCase() === 'k') { openPalette(); return true; }
  // While the preview has the focus, host-shim.js makes sure that nothing is typed there.
  if (/^[1-9]$/.test(e.key) && !e.ctrlKey && !e.altKey && !e.shiftKey
    && !document.activeElement?.closest('input, textarea, select, [contenteditable]')) return jumpToHeading(Number(e.key));
  const command = commandFor(e);
  if (!command) return false;
  if (isAvailable(command)) command.run();
  return true;
}

/** A key typed in the window or forwarded from the preview frame. Returns true when the window's
 * own handling must be prevented. Open menus, overlays and dialogs come first, wherever the key
 * was typed. */
export function handleKey(e: KeyPress): boolean {
  if (e.key === 'Escape' && anyMenuOpen()) {
    hideMenus();
    return true;
  }
  if (!$('paletteOverlay').hidden || !$('quickOpenOverlay').hidden
    || $<HTMLDialogElement>('settings').open || $<HTMLDialogElement>('confirm').open
    || $<HTMLDialogElement>('rename').open) {
    // The web view has its own idea of many of these: its reload would throw the unsaved text away.
    return commandFor(e) !== undefined;
  }
  return shortcut(e);
}

window.addEventListener('keydown', (event) => {
  // The editor already handled it (find, move line).
  if (event.defaultPrevented) return;
  if (handleKey(event)) event.preventDefault();
});

// The side buttons of a mouse; host-shim.js reports them from the preview. The
// web view would step through the links followed inside the preview's page.
window.addEventListener('mouseup', (event) => {
  if (event.button !== 3 && event.button !== 4) return;
  event.preventDefault();
  handleKey({ key: event.button === 3 ? 'BrowserBack' : 'BrowserForward', ctrlKey: false, shiftKey: false, altKey: false });
});

// The web view's menu offers "Refresh"; keep only the menu for editing and copying.
window.addEventListener('contextmenu', (event) => {
  const target = event.target as HTMLElement;
  if (!target.closest('input, .cm-content') && !window.getSelection()?.toString()) event.preventDefault();
});
