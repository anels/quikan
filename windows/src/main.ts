import { applyEditorStyle, applyTheme, showFontSize, showTheme, zoom } from './appearance';
import { report } from './banner';
import { keysOf, openReleases } from './commands';
import './dividers';
import { $ } from './dom';
import { checkReadOnly, closeDocument, duplicateDocument, editorChanged, fileChanged, goTo, moveDocument, newDocument, open, openPending, renameDocument, save, showHelp, updateTitle, userReload } from './documents';
import { openFind } from './findbar';
import { closeFolder, loadRecentFolders, openFolder, renderTree, setFolder } from './folder';
import { scheduleFolderSearch, searchBatchReceived, searchDoneReceived } from './foldersearch';
import { getFolder, readFolderAgain } from './folderstate';
import { t, type Key } from './i18n';
import { invoke, listen } from './ipc';
import { toggleEditing } from './layout';
import { showExportMenu, showThemeMenu, toggleMenu } from './menus';
import { hideMenus } from './openmenus';
import { print } from './output';
import { connectPanes, frame } from './panes';
import { openPalette } from './palette';
import { openSettings } from './preferences';
import { onPreviewMessage, previewCrashed } from './previewmessages';
import { getDoc } from './session';
import { currentTheme, settings, systemDark } from './settings';
import { showSidebarTab, toggleSidebar } from './sidebar';
import './shortcuts';
import { showWelcomeRecent } from './welcome';
import './style.css';

connectPanes({ onEdit: editorChanged, onPreviewMessage });

for (const element of document.querySelectorAll<HTMLElement>('[data-i18n]')) {
  element.textContent = t(element.dataset.i18n as Key);
}
for (const element of document.querySelectorAll<HTMLElement>('[data-i18n-title]')) {
  const name = element.dataset.i18nTitle as Key;
  const label = t(name);
  const keys = keysOf(name);
  element.title = keys ? `${label} (${keys})` : label;
  element.setAttribute('aria-label', label);
}
for (const element of document.querySelectorAll<HTMLInputElement>('[data-i18n-placeholder]')) {
  element.placeholder = t(element.dataset.i18nPlaceholder as Key);
}

systemDark.addEventListener('change', applyTheme);

$('sidebarToggle').onclick = toggleSidebar;
$('back').onclick = () => void goTo('back');
$('forward').onclick = () => void goTo('forward');
$('new').onclick = () => void newDocument();
$('open').onclick = () => void open('open_dialog');
$('openFolder').onclick = () => void openFolder();
$('filesOpen').onclick = () => void openFolder();
$('searchOpen').onclick = () => void openFolder();
$('tabOutline').onclick = () => showSidebarTab('outline');
$('tabFiles').onclick = () => showSidebarTab('files');
$('tabSearch').onclick = () => showSidebarTab('search');
$('workspaceSearch').addEventListener('input', scheduleFolderSearch);
$('fileFilter').addEventListener('input', renderTree);
$('closeFolder').onclick = closeFolder;
$('save').onclick = () => void save();
$('edit').onclick = toggleEditing;
$('showPreview').onclick = toggleEditing;
$('welcomeNew').onclick = () => void newDocument();
$('welcomeOpen').onclick = () => void open('open_dialog');
$('welcomeOpenFolder').onclick = () => void openFolder();
$('smaller').onclick = () => zoom(-1);
$('larger').onclick = () => zoom(1);
$('fontSizeValue').onclick = () => zoom(0);
$('themeButton').onclick = () => toggleMenu('themeMenu', showThemeMenu);
$('exportButton').onclick = () => toggleMenu('exportMenu', showExportMenu);
$('appMenuButton').onclick = () => toggleMenu('appMenu', () => { $('appMenu').hidden = false; });
$('menuPalette').onclick = () => { hideMenus(); openPalette(); };
$('menuFind').onclick = () => { hideMenus(); openFind(); };
$('menuSettings').onclick = () => { hideMenus(); openSettings(); };
$('menuReload').onclick = () => { hideMenus(); void userReload(); };
$('menuDuplicate').onclick = () => { hideMenus(); duplicateDocument(); };
$('menuRename').onclick = () => { hideMenus(); void renameDocument(); };
$('menuMove').onclick = () => { hideMenus(); moveDocument(); };
$('menuPrint').onclick = () => { hideMenus(); print(); };
$('menuHelp').onclick = () => { hideMenus(); void showHelp(); };
$('menuReleases').onclick = () => { hideMenus(); openReleases(); };
// The banner is behind the settings dialog, so a failure closes that first.
$('defaultApps').onclick = () => void invoke('open_page', { page: 'default_apps' })
  .catch((error) => { $<HTMLDialogElement>('settings').close(); report(error); });

showSidebarTab(settings.sidebarTab, false);
void loadRecentFolders();
void showWelcomeRecent();
updateTitle();
showFontSize();
applyEditorStyle();

async function start() {
  await listen('document-changed', () => fileChanged(settings.autoReload));
  await listen('open-requested', openPending);
  await listen('workspace-opened', (event) => setFolder(event.payload));
  await listen('workspace-open-failed', (event) => report(event.payload));
  await listen('workspace-search-batch', (event) => searchBatchReceived(event.payload));
  await listen('workspace-search-done', (event) => searchDoneReceived(event.payload));
  await listen('preview-crashed', previewCrashed);
  await listen('close-requested', () => void closeDocument());
  await listen('window-focused', () => {
    void checkReadOnly();
    // Other programs change files while this window is in the back.
    readFolderAgain('focused');
  });

  const url = new URL(await invoke('renderer_url'));
  const { id, dark } = currentTheme();
  url.search = new URLSearchParams({ theme: id, dark: dark ? '1' : '0' }).toString();
  frame.src = url.href;
  showTheme();
  // The document first: a folder failure must not swallow it.
  await open('open_pending');
  // Rust answers only for a launch that named nothing, with no other quikan running.
  // A file that is gone has left the list, so the welcome page reads it again.
  if (!getDoc() && settings.reopenLast && !await open('open_last_file')) await showWelcomeRecent();
  try {
    // A folder named on the command line is already open in Rust.
    const initial = await invoke('workspace_state');
    // A folder dropped meanwhile wins over the one from the command line.
    if (initial.folder && !getFolder()) setFolder(initial.folder, false);
    if (initial.error) report(initial.error);
  } catch (error) {
    report(error);
  }
}

void start();
