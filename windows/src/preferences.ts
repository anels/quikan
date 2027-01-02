import { $ } from './dom';
import { applyTrackChanges } from './changes';
import { applyEditorStyle, applyFonts, applyFontSize, applyFrontMatter, applyMathOptions, applyPageWidth, applyReadingStyle, applyTheme } from './appearance';
import { report } from './banner';
import { cancelReadingSave, redraw } from './documents';
import { errorText, Key, t } from './i18n';
import { type Font, invoke } from './ipc';
import { applyScrollSync } from './layout';
import { applyOutlineLevel } from './outline';
import { clearReadingPositions, withReadingPositions } from './readingposition';
import { hideMenus } from './openmenus';
import { currentTheme, settings, settingsTabs, windowTheme } from './settings';
import { themes } from './themes';

const appearance = () => {
  const { theme, lightTheme, darkTheme, fontSize, pageWidth, pageWidthUnlimited, bodyFont, headingFont, codeFont } = settings;
  return { theme, lightTheme, darkTheme, fontSize, pageWidth, pageWidthUnlimited, bodyFont, headingFont, codeFont };
};
let appearanceBefore = appearance();
let activeTab = settings.settingsTab;
const tabs = [...document.querySelectorAll<HTMLButtonElement>('.settings-tab')];

export function openSettings() {
  hideMenus();
  appearanceBefore = appearance();
  showSettingsTab(settings.settingsTab);
  $<HTMLDialogElement>('settings').showModal();
  $(`tab-${activeTab}`).focus();
  void listFonts();
}

function showSettingsTab(tab: typeof settings.settingsTab) {
  activeTab = settings.settingsTab = tab;
  showStored();
  for (const button of tabs) {
    const selected = button.dataset.tab === tab;
    button.classList.toggle('active', selected);
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
  }
  $('revertAppearance').hidden = tab !== 'appearance';
  const resetLabel = tab === 'general' ? 'resetGeneral' : tab === 'reading' ? 'resetReadingLayout' : 'restoreDefaults';
  $('restoreDefaults').textContent = t(resetLabel);
  for (const name of settingsTabs) $(`settings-${name}`).hidden = name !== tab;
}

/** One function per control, which puts the stored setting in it. */
const fields: (() => void)[] = [];

function showStored() {
  for (const show of fields) show();
}

type Name<T> = { [K in keyof typeof settings]: (typeof settings)[K] extends T ? K : never }[keyof typeof settings];

/** Ties a control to a setting: a change is stored, then `apply` puts it to use. */
function text(id: string, key: Name<string>, apply?: () => void) {
  const control = $<HTMLInputElement | HTMLSelectElement>(id);
  fields.push(() => { control.value = settings[key]; });
  control.addEventListener(control instanceof HTMLSelectElement ? 'change' : 'input', () => {
    (settings as Record<string, unknown>)[key] = control.value.trim();
    apply?.();
  });
}

function flag(id: string, key: Name<boolean>, apply?: () => void) {
  const control = $<HTMLInputElement>(id);
  fields.push(() => { control.checked = settings[key]; });
  control.addEventListener('change', () => {
    settings[key] = control.checked;
    apply?.();
  });
}

/** Show the effective value even when the editor inherits its size. */
function slider(id: string, key: Name<number>, unit: string, apply: () => void, off = () => false) {
  const control = $<HTMLInputElement>(id);
  const label = () => {
    $(`${id}Value`).textContent = key === 'pageWidth' && control.disabled ? '' : control.value + unit;
  };
  fields.push(() => {
    control.disabled = off();
    control.value = String(key === 'editorFontSize' && control.disabled ? settings.fontSize : settings[key]);
    label();
  });
  control.addEventListener('input', () => {
    settings[key] = Number(control.value);
    apply();
    label();
  });
}

for (const [select, list] of [
  ['setLightTheme', themes.filter((theme) => !theme.dark)],
  ['setDarkTheme', themes.filter((theme) => theme.dark)],
  ['setTheme', themes],
] as const) {
  $<HTMLSelectElement>(select).append(...list.map(({ id, name }) => new Option(name, id)));
}

text('setLanguage', 'language');
text('setOpenMode', 'openMode');
slider('setReadingLineHeight', 'readingLineHeight', '', applyReadingStyle);
text('setParagraphSpacing', 'paragraphSpacing', applyReadingStyle);
flag('setWrapCodeBlocks', 'wrapCodeBlocks', applyReadingStyle);
const level = $<HTMLSelectElement>('setOutlineMaxLevel');
fields.push(() => { level.value = String(settings.outlineMaxLevel); });
level.onchange = () => {
  settings.outlineMaxLevel = Number(level.value);
  applyOutlineLevel();
};
function invalidateReadingSaves() {
  // Also notifies windows with a scheduled first save and nothing in storage yet.
  try {
    settings.readingGeneration = crypto.randomUUID();
  } finally {
    cancelReadingSave();
  }
}
flag('setRememberReadingPosition', 'rememberReadingPosition', () => {
  try { invalidateReadingSaves(); } catch (error) { report(error); }
});
const confirmClear = $<HTMLDialogElement>('confirmClearPositions');
let clearSession = 0;
$('clearReadingPositions').onclick = () => {
  clearSession++;
  $('clearPositionsError').textContent = '';
  confirmClear.showModal();
};
$('confirmClear').onclick = () => {
  const session = clearSession;
  void withReadingPositions(() => {
    if (!confirmClear.open || session !== clearSession) return;
    // Free the space first, even if storage is full.
    clearReadingPositions();
    invalidateReadingSaves();
    confirmClear.close();
  }).catch((error) => {
    if (session === clearSession) $('clearPositionsError').textContent = errorText(error);
  });
};

const followSize = $<HTMLInputElement>('setFollowReadingSize');
fields.push(() => { followSize.checked = !settings.editorFontSize; });
followSize.onchange = () => {
  settings.editorFontSize = followSize.checked ? 0 : settings.fontSize;
  applyEditorStyle();
  showStored();
};
slider('setEditorFontSize', 'editorFontSize', 'px', applyEditorStyle, () => !settings.editorFontSize);
flag('setEditorWordWrap', 'editorWordWrap', applyEditorStyle);
flag('setSyncScrolling', 'syncScrolling', applyScrollSync);
flag('setAutoReload', 'autoReload');
flag('setTrackChanges', 'trackChanges', applyTrackChanges);
flag('setReopenLast', 'reopenLast');
text('setPaper', 'paper');
text('setLightTheme', 'lightTheme', applyTheme);
text('setDarkTheme', 'darkTheme', applyTheme);
slider('setFontSize', 'fontSize', 'px', applyFontSize);
slider('setPageWidth', 'pageWidth', 'px', applyPageWidth, () => settings.pageWidthUnlimited);
flag('setPageWidthUnlimited', 'pageWidthUnlimited', () => { applyPageWidth(); showStored(); });
let installed: Font[] = [];

/** A picker of the installed families. `blank` is the name of no choice. */
function fontPicker(id: string, key: Name<string>, blank: Key, fixedFirst = false) {
  const control = $<HTMLSelectElement>(id);
  // First, so that what shows the stored value below has the last word.
  text(id, key, key === 'editorFont' ? applyEditorStyle : applyFonts);
  fields.push(() => {
    const current = settings[key] as string;
    const option = ({ name }: Font) => new Option(name, name);
    const families = fixedFirst
      ? [group(t('monospacedFonts'), installed.filter((font) => font.monospaced).map(option)),
        group(t('otherFonts'), installed.filter((font) => !font.monospaced).map(option))]
        // No heading over nothing, as before the fonts are listed.
        .filter((part) => part.childElementCount > 0)
      : installed.map(option);
    // A font that has since been removed stays the choice, until the reader picks another.
    // A name typed before the pickers may differ in case, which CSS ignores.
    const chosen = installed.find(({ name }) => name.toLowerCase() === current.toLowerCase())?.name;
    const missing = current && !chosen;
    control.replaceChildren(new Option(t(blank), ''), ...(missing ? [new Option(current, current)] : []), ...families);
    control.value = chosen ?? current;
  });
}

function group(label: string, options: HTMLOptionElement[]) {
  const element = document.createElement('optgroup');
  element.label = label;
  element.append(...options);
  return element;
}

/** Asked each time the dialog opens: a font installed meanwhile is there to pick. */
async function listFonts() {
  installed = (await invoke('list_fonts').catch(report)) ?? installed;
  showStored();
}

fontPicker('setBodyFont', 'bodyFont', 'systemFont');
fontPicker('setHeadingFont', 'headingFont', 'sameAsBody');
fontPicker('setCodeFont', 'codeFont', 'systemFont', true);
fontPicker('setEditorFont', 'editorFont', 'systemMono', true);
flag('setMathBrackets', 'mathBrackets', () => { applyMathOptions(); redraw(); });
flag('setFrontMatter', 'frontMatter', () => { applyFrontMatter(); redraw(); });

// One setting behind two controls: 'system', or the id of a single theme.
fields.push(() => {
  $('windowThemeNote').hidden = windowTheme === null;
  const follows = settings.theme === 'system';
  $<HTMLInputElement>('setFollowSystem').checked = follows;
  $('lightDark').hidden = !follows;
  $('fixedThemeRow').hidden = follows;
  $<HTMLSelectElement>('setTheme').value = currentTheme(settings.theme).id;
});
$<HTMLInputElement>('setFollowSystem').onchange = (event) => {
  settings.theme = (event.target as HTMLInputElement).checked ? 'system' : currentTheme(settings.theme).id;
  applyTheme();
  showStored();
};
$<HTMLSelectElement>('setTheme').onchange = (event) => {
  settings.theme = (event.target as HTMLSelectElement).value;
  applyTheme();
};

tabs.forEach((button, index) => {
  button.onclick = () => showSettingsTab(settingsTabs[index]);
  button.onkeydown = (event) => {
    const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: tabs.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const target = tabs[(next + tabs.length) % tabs.length];
    target.click();
    target.focus();
  };
});

function applyAppearance() {
  applyTheme();
  applyFontSize();
  applyPageWidth();
  applyFonts();
}

$('revertAppearance').onclick = () => {
  Object.assign(settings, appearanceBefore);
  applyAppearance();
  showStored();
};

// Leave privacy, language, navigation history and the window's theme override alone.
const resetKeys: Record<typeof activeTab, (keyof typeof settings)[]> = {
  general: ['autoReload', 'openMode'],
  appearance: Object.keys(appearanceBefore) as (keyof typeof settings)[],
  reading: ['readingLineHeight', 'paragraphSpacing', 'wrapCodeBlocks', 'outlineMaxLevel'],
  editor: ['editorFont', 'editorFontSize', 'editorWordWrap', 'syncScrolling'],
  markdown: ['mathBrackets', 'frontMatter', 'paper'],
};
$('restoreDefaults').onclick = () => {
  for (const key of resetKeys[activeTab]) localStorage.removeItem(key);
  switch (activeTab) {
    case 'appearance': applyAppearance(); break;
    case 'reading': applyReadingStyle(); applyOutlineLevel(); break;
    case 'editor': applyEditorStyle(); applyScrollSync(); break;
    case 'markdown': applyMathOptions(); applyFrontMatter(); redraw(); break;
  }
  showStored();
};
$('settingsClose').onclick = () => $<HTMLDialogElement>('settings').close();

window.addEventListener('storage', ({ key }) => {
  switch (key) {
    case 'readingGeneration': cancelReadingSave(); break;
    case 'theme': case 'lightTheme': case 'darkTheme': applyTheme(); break;
    case 'fontSize': applyFontSize(); break;
    case 'bodyFont': case 'codeFont': case 'headingFont': applyFonts(); break;
    case 'pageWidth': case 'pageWidthUnlimited': applyPageWidth(); break;
    case 'readingLineHeight': case 'paragraphSpacing': case 'wrapCodeBlocks': applyReadingStyle(); break;
    case 'outlineMaxLevel': applyOutlineLevel(); break;
    case 'editorFont': case 'editorFontSize': case 'editorWordWrap': applyEditorStyle(); break;
    case 'syncScrolling': applyScrollSync(); break;
    case 'mathBrackets': applyMathOptions(); redraw(); break;
    case 'frontMatter': applyFrontMatter(); redraw(); break;
  }
  if (key && key in settings && $<HTMLDialogElement>('settings').open) showStored();
});
