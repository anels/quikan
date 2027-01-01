import { report } from './banner';
import { openRecentFile } from './documents';
import { $, el } from './dom';
import { invoke } from './ipc';
import { getRecentFiles, refreshRecentFiles } from './recentfiles';

// The palette lists the rest.
const MAX_SHOWN = 5;

export async function clearRecentFiles() {
  await invoke('clear_recent_files').catch(report);
  await showWelcomeRecent();
}

/** Lists recent files on the page shown before the first document opens. */
export async function showWelcomeRecent() {
  await refreshRecentFiles();
  const rows = getRecentFiles().slice(0, MAX_SHOWN).map(({ id, name, folder }) => {
    const button = el('button', { className: 'recent-file' });
    button.append(el('span', { textContent: name }), el('span', { className: 'recent-where', textContent: folder }));
    button.onclick = async () => {
      await openRecentFile(id);
      // A file that is gone has left the list.
      await showWelcomeRecent();
    };
    return button;
  });
  $('welcomeRecent').hidden = rows.length === 0;
  $('welcomeRecentList').replaceChildren(...rows);
}
