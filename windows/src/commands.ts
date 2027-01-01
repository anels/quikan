// The app's commands: what each one does, its keys and its place in the palette.
import { zoom } from './appearance';
import { hasChanges, markRead } from './changes';
import { report } from './banner';
import { duplicateDocument, goTo, moveDocument, newDocument, open, renameDocument, save, saveAs, showHelp, userReload } from './documents';
import { $ } from './dom';
import { isFindOpen, moveMatch, openFind } from './findbar';
import { closeFolder, openFolder } from './folder';
import { getFolder } from './folderstate';
import { invoke } from './ipc';
import type { Key } from './i18n';
import { showPreview, toggleEditing } from './layout';
import { exportHTML, exportPDF, print } from './output';
import { openSettings } from './preferences';
import { openQuickOpen } from './quickopen';
import { editor, preview } from './panes';
import { getRecentFiles } from './recentfiles';
import { getDoc, isEditing } from './session';
import { settings } from './settings';
import { showSidebarTab, toggleSidebar } from './sidebar';
import { upcoming } from './visits';
import { clearRecentFiles } from './welcome';

interface Command {
  /** Its name in the palette. */
  title: Key;
  /** The palette shows the first. */
  keys?: string[];
  run: () => void;
  needsDocument?: boolean;
  /** Leaves the command out of the palette, but not its keys, while false. */
  listed?: () => boolean;
}

export const commands: Command[] = [
  { title: 'newFile', keys: ['Ctrl+N'], run: () => void newDocument() },
  { title: 'openFile', keys: ['Ctrl+O'], run: () => void open('open_dialog') },
  { title: 'openFolder', keys: ['Ctrl+Shift+O'], run: () => void openFolder() },
  { title: 'closeFolder', run: closeFolder, listed: hasFolder },
  { title: 'quickOpen', keys: ['Ctrl+P'], run: () => openQuickOpen() },
  { title: 'goBack', keys: ['Alt+←', 'BrowserBack'], run: () => void goTo('back'), listed: () => upcoming('back') !== undefined },
  { title: 'goForward', keys: ['Alt+→', 'BrowserForward'], run: () => void goTo('forward'), listed: () => upcoming('forward') !== undefined },
  // shortcuts.ts takes these keys itself, whatever else is held.
  { title: 'nextSection', keys: ['Alt+↓'], run: () => goToSection(1), needsDocument: true },
  { title: 'previousSection', keys: ['Alt+↑'], run: () => goToSection(-1), needsDocument: true },
  { title: 'save', keys: ['Ctrl+S'], run: () => void save(), needsDocument: true },
  { title: 'saveAs', keys: ['Ctrl+Shift+S'], run: () => void saveAs(), needsDocument: true },
  { title: 'reloadDocument', keys: ['F5', 'Ctrl+R'], run: () => void userReload(), needsDocument: true },
  { title: 'printDocument', keys: ['Ctrl+Alt+P'], run: print, needsDocument: true },
  { title: 'exportHtml', keys: ['Ctrl+Shift+E'], run: exportHTML, needsDocument: true },
  { title: 'exportPdf', keys: ['Ctrl+Shift+P'], run: exportPDF, needsDocument: true },
  { title: 'toggleEditor', keys: ['Ctrl+E'], run: toggleEditing, needsDocument: true },
  { title: 'toggleSidebar', keys: ['Ctrl+Shift+L'], run: toggleSidebar },
  { title: 'find', keys: ['Ctrl+F'], run: () => openFind(), needsDocument: true },
  { title: 'replace', keys: ['Ctrl+H'], run: () => openFind(true), needsDocument: true, listed: isEditing },
  { title: 'insertLink', run: () => editor.insertLink(), needsDocument: true, listed: () => isEditing() && !editor.locked },
  { title: 'nextMatch', keys: ['F3', 'Ctrl+G'], run: () => moveMatch(1), listed: isFindOpen },
  { title: 'previousMatch', keys: ['Shift+F3', 'Ctrl+Shift+G'], run: () => moveMatch(-1), listed: isFindOpen },
  { title: 'searchFolder', keys: ['Ctrl+Shift+F'], run: searchFolder, listed: hasFolder },
  { title: 'nextChange', keys: ['F7'], run: () => goToChange('nextChange'), needsDocument: true, listed: hasChanges },
  { title: 'previousChange', keys: ['Shift+F7'], run: () => goToChange('previousChange'), needsDocument: true, listed: hasChanges },
  { title: 'markRead', run: markRead, needsDocument: true, listed: hasChanges },
  { title: 'increaseFont', keys: ['Ctrl++', 'Ctrl+='], run: () => zoom(1) },
  { title: 'decreaseFont', keys: ['Ctrl+-'], run: () => zoom(-1) },
  { title: 'resetFont', keys: ['Ctrl+0'], run: () => zoom(0) },
  { title: 'clearRecentFiles', run: () => void clearRecentFiles(), listed: () => getRecentFiles().length > 0 },
  { title: 'settings', keys: ['Ctrl+,'], run: () => openSettings() },
  { title: 'help', keys: ['F1'], run: () => void showHelp() },
  { title: 'releases', run: openReleases },
  { title: 'duplicate', run: duplicateDocument, needsDocument: true },
  { title: 'renameFile', run: () => void renameDocument(), listed: hasFile },
  { title: 'moveFile', run: moveDocument, listed: hasFile },
];

export function openReleases() {
  void invoke('open_page', { page: 'releases' }).catch(report);
}

function hasFile() {
  return Boolean(getDoc()?.path);
}

function hasFolder() {
  return getFolder() !== null;
}

export function goToSection(direction: 1 | -1) {
  showPreview();
  preview.call('scrollHeading', direction);
}

function goToChange(call: 'nextChange' | 'previousChange') {
  if (!hasChanges()) return;
  showPreview();
  preview.call(call);
}

function searchFolder() {
  // The pane is display:none while the sidebar is hidden.
  if (!settings.sidebar) toggleSidebar();
  showSidebarTab('search');
  $<HTMLInputElement>('workspaceSearch').focus();
}

/** The keys to show for the command with this name. */
export const keysOf = (title: Key) => commands.find((command) => command.title === title)?.keys?.[0];

/** False while the command has nothing to act on. */
export const isAvailable = (command: Command) => !command.needsDocument || getDoc() !== null;

export interface KeyPress { key: string; code?: string; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; getModifierState?: (key: string) => boolean }

const byKeys = new Map(commands.flatMap((command) => (command.keys ?? []).map((keys) => [keys, command] as const)));

const arrows: Record<string, string> = { ArrowLeft: '←', ArrowRight: '→' };
const places: Record<string, string> = { Comma: ',', Minus: '-', Equal: '=', Digit0: '0' };

/** The key a shortcut goes by. A layout without Latin letters (Russian, Thai) types its own
 * character, so there the key's place on the keyboard counts. ASCII always counts as typed, as
 * Dvorak has a comma on KeyW; so Arabic, with "[" on Shift+F, has no Ctrl+Shift+F.
 * host-shim.js has the same rule. */
export function keyName({ key, code = '' }: KeyPress): string {
  if (key.length !== 1 || /[\p{ASCII}\p{Script=Latin}]/u.test(key)) return key;
  return places[code] ?? /^Key([A-Z])$/.exec(code)?.[1].toLowerCase() ?? key;
}

/** The command a key press asks for. Shift counts only where a command names it. */
export function commandFor(e: KeyPress): Command | undefined {
  const name = keyName(e);
  const key = name.length === 1 ? name.toUpperCase() : name;
  const find = (modifiers: string) => (e.shiftKey ? byKeys.get(`${modifiers}Shift+${key}`) : undefined) ?? byKeys.get(modifiers + key);
  if (/^(F\d+|Browser\w+)$/.test(key)) return find('');
  // With Shift they select in the editor.
  if (e.altKey && !e.ctrlKey && !e.shiftKey && key in arrows) return byKeys.get('Alt+' + arrows[key]);
  // AltGr reports Ctrl+Alt on some layouts, and types a character there.
  if (!e.ctrlKey || (e.altKey && e.getModifierState?.('AltGraph'))) return undefined;
  return find(e.altKey ? 'Ctrl+Alt+' : 'Ctrl+');
}
