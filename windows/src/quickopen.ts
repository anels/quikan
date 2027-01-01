import { openFolderFile, openFolderWindow } from './documents';
import { getFolder, getFolderFiles, readFolderAgain } from './folderstate';
import { t } from './i18n';
import type { Entry } from './ipc';
import { ListOverlay } from './overlay';
import { filterFiles, folderOf } from './workspace';

const quickOpen = new ListOverlay<Entry>({
  overlay: 'quickOpenOverlay',
  input: 'quickOpenInput',
  list: 'quickOpenList',
  items: (query) => filterFiles(getFolderFiles() ?? [], query),
  empty: () => (!getFolder() ? t('noFolder') : getFolderFiles() ? t('noFiles') : t('searching')),
  row: (entry) => ({
    label: entry.name,
    hint: folderOf(entry),
  }),
  run: (entry, ctrl) => {
    if (ctrl) openFolderWindow(entry.path);
    else void openFolderFile(entry.path);
  },
  window: 100,
});

export function openQuickOpen() {
  quickOpen.open();
  // Files may have come since; what is known shows at once.
  readFolderAgain();
}
export const refreshQuickOpen = () => quickOpen.refresh((entry) => entry.path);
