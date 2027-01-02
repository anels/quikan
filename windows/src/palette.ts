import { chooseTheme } from './appearance';
import { commands, isAvailable } from './commands';
import { foldCase, fuzzy } from './fuzzy';
import { english, t, type Key } from './i18n';
import { openRecentFile } from './documents';
import { getRecentFolders, openRecentFolder } from './folder';
import { ListOverlay } from './overlay';
import { getRecentFiles } from './recentfiles';
import { themes } from './themes';

interface Row {
  title: Key;
  suffix?: string;
  hint?: string;
  run: () => void;
}

function rows(): Row[] {
  return [
    ...commands.flatMap((command) => (isAvailable(command) && command.listed?.() !== false
      ? [{ title: command.title, hint: command.keys?.[0], run: command.run }] : [])),
    ...getRecentFiles().map(({ id, name, folder }): Row =>
      ({ title: 'openRecent', suffix: ': ' + name, hint: folder, run: () => void openRecentFile(id) })),
    ...getRecentFolders().map(({ id, name }): Row => ({ title: 'openRecentFolder', suffix: ': ' + name, run: () => void openRecentFolder(id) })),
    { title: 'useSettingsTheme', run: () => chooseTheme(null) },
    { title: 'followSystemAppearance', run: () => chooseTheme('system') },
    ...themes.map(({ id, name }): Row => ({ title: 'theme', suffix: ': ' + name, run: () => chooseTheme(id) })),
  ];
}

/** The rows matching `query`: by the shown title first, then by the English one. */
function matching(query: string): Row[] {
  const q = foldCase(query.trim());
  const matches: Row[] = [];
  const aliases: Row[] = [];
  for (const row of rows()) {
    const suffix = row.suffix ?? '';
    if (fuzzy(foldCase(t(row.title) + suffix), q)) matches.push(row);
    else if (fuzzy(foldCase(english(row.title) + suffix), q)) aliases.push(row);
  }
  return [...matches, ...aliases];
}

const palette = new ListOverlay<Row>({
  overlay: 'paletteOverlay',
  input: 'paletteInput',
  list: 'paletteList',
  items: matching,
  empty: () => t('noCommands'),
  row: (row) => ({ label: t(row.title) + (row.suffix ?? ''), hint: row.hint }),
  run: (row) => row.run(),
});

export const openPalette = () => palette.open();
