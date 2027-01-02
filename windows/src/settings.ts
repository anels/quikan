// What the user chose, kept in localStorage. Each setting is read when needed,
// so a change made anywhere is seen everywhere.
import { themes } from './themes';

/** How one setting is read from and written to its localStorage key. */
interface Field<T> {
  get(key: string): T;
  set(key: string, value: T): void;
}

const text = (fallback: string): Field<string> => ({
  get: (key) => localStorage.getItem(key) ?? fallback,
  set: (key, value) => localStorage.setItem(key, value),
});

/** One of `values`; anything else reads as the first. */
const choice = <T extends string>(values: readonly T[]): Field<T> => ({
  get: (key) => values.find((value) => value === localStorage.getItem(key)) ?? values[0],
  set: (key, value) => localStorage.setItem(key, value),
});

/** Stored as '1' or '0'; anything else reads as `fallback`. */
const flag = (fallback: boolean): Field<boolean> => ({
  get: (key) => (fallback ? localStorage.getItem(key) !== '0' : localStorage.getItem(key) === '1'),
  set: (key, value) => localStorage.setItem(key, value ? '1' : '0'),
});

/** Zero and invalid values use the fallback. Stored numbers are bounded on read and write. */
const number = (fallback: number, limit: (value: number) => number): Field<number> => ({
  get: (key) => {
    const value = Number(localStorage.getItem(key));
    return value && Number.isFinite(value) ? limit(value) : fallback;
  },
  set: (key, value) => localStorage.setItem(key, String(limit(value))),
});

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** Turns fields into accessor properties, each stored under its own name. */
function accessors<F extends Record<string, Field<any>>>(fields: F) {
  const out = {};
  for (const [key, field] of Object.entries(fields) as [string, Field<unknown>][]) {
    Object.defineProperty(out, key, {
      get: () => field.get(key),
      set: (value: unknown) => field.set(key, value),
      enumerable: true,
    });
  }
  return out as { [K in keyof F]: ReturnType<F[K]['get']> };
}

export const settingsTabs = ['general', 'appearance', 'reading', 'editor', 'markdown'] as const;
const sidebarTabs = ['outline', 'files', 'search'] as const;

export const settings = accessors({
  theme: text('system'),
  lightTheme: text('github-light'),
  darkTheme: text('github-dark'),
  fontSize: number(16, (v) => clamp(v, 10, 32)),
  pageWidth: number(760, (v) => clamp(Math.round(v), 480, 1400)),
  pageWidthUnlimited: flag(false),
  reopenLast: flag(true),
  openMode: choice(['reading', 'editor', 'last']),
  lastEditing: flag(false),
  readingLineHeight: number(1.6, (v) => clamp(Math.round(v * 10) / 10, 1.4, 2)),
  paragraphSpacing: choice(['normal', 'compact', 'relaxed']),
  wrapCodeBlocks: flag(false),
  outlineMaxLevel: number(6, (v) => clamp(Math.round(v), 1, 6)),
  rememberReadingPosition: flag(true),
  readingGeneration: text(''),
  editorFont: text(''),
  editorFontSize: number(0, (v) => v === 0 ? 0 : clamp(Math.round(v), 10, 32)),
  editorWordWrap: flag(true),
  syncScrolling: flag(true),
  sidebar: flag(true),
  sidebarWidth: number(230, (v) => v),
  editorShare: number(45, (v) => v),
  sidebarTab: choice(sidebarTabs),
  autoReload: flag(true),
  trackChanges: flag(true),
  mathBrackets: flag(false),
  frontMatter: flag(false),
  bodyFont: text(''),
  headingFont: text(''),
  codeFont: text(''),
  // '' follows the region.
  paper: text(''),
  settingsTab: choice(settingsTabs),
  // i18n.ts reads this key itself, once, when it loads.
  language: text('system'),
});

export const systemDark = window.matchMedia('(prefers-color-scheme: dark)');

// The toolbar and command palette override this window only.
export let windowTheme: string | null = null;
export function setWindowTheme(id: string | null) { windowTheme = id; }

export function currentTheme(choice = windowTheme ?? settings.theme) {
  const id = choice === 'system'
    ? (systemDark.matches ? settings.darkTheme : settings.lightTheme)
    : choice;
  return themes.find((theme) => theme.id === id) ?? themes[0];
}
