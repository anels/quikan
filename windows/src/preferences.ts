import { $ } from './dom';
import { applyTrackChanges } from './changes';
import { applyFonts, applyFontSize, applyFrontMatter, applyMathOptions, applyPageWidth, applyTheme, chooseTheme } from './appearance';
import { report } from './banner';
import { redraw } from './documents';
import { Key, t } from './i18n';
import { type Font, invoke } from './ipc';
import { hideMenus } from './openmenus';
import { currentTheme, settings, settingsTabs } from './settings';
import { themes } from './themes';

const appearance = () => {
  const { theme, lightTheme, darkTheme, fontSize, pageWidth, pageWidthUnlimited, bodyFont, headingFont, codeFont } = settings;
  return { theme, lightTheme, darkTheme, fontSize, pageWidth, pageWidthUnlimited, bodyFont, headingFont, codeFont };
};
let appearanceBefore = appearance();

export function openSettings() {
  hideMenus();
  appearanceBefore = appearance();
  showSettingsTab(settings.settingsTab);
  showStored();
  $<HTMLDialogElement>('settings').showModal();
  void listFonts();
}

function showSettingsTab(tab: typeof settings.settingsTab) {
  settings.settingsTab = tab;
  for (const button of document.querySelectorAll<HTMLElement>('.settings-tab')) {
    button.classList.toggle('active', button.dataset.tab === tab);
  }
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

/** A slider with its value beside it; `off` disables it and hides the value. */
function slider(id: string, key: Name<number>, unit: string, apply: () => void, off = () => false) {
  const control = $<HTMLInputElement>(id);
  const label = () => { $(`${id}Value`).textContent = off() ? '' : settings[key] + unit; };
  fields.push(() => {
    control.value = String(settings[key]);
    control.disabled = off();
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
flag('setAutoReload', 'autoReload');
flag('setTrackChanges', 'trackChanges', applyTrackChanges);
flag('setReopenLast', 'reopenLast');
text('setPaper', 'paper');
text('setLightTheme', 'lightTheme', applyTheme);
text('setDarkTheme', 'darkTheme', applyTheme);
slider('setFontSize', 'fontSize', 'pt', applyFontSize);
slider('setPageWidth', 'pageWidth', 'px', applyPageWidth, () => settings.pageWidthUnlimited);
flag('setPageWidthUnlimited', 'pageWidthUnlimited', () => { applyPageWidth(); showStored(); });
let installed: Font[] = [];

/** A picker of the installed families. `blank` is the name of no choice. */
function fontPicker(id: string, key: Name<string>, blank: Key, fixedFirst = false) {
  const control = $<HTMLSelectElement>(id);
  // First, so that what shows the stored value below has the last word.
  text(id, key, applyFonts);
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
flag('setMathBrackets', 'mathBrackets', () => { applyMathOptions(); redraw(); });
flag('setFrontMatter', 'frontMatter', () => { applyFrontMatter(); redraw(); });

// One setting behind two controls: 'system', or the id of a single theme.
fields.push(() => {
  const follows = settings.theme === 'system';
  $<HTMLInputElement>('setFollowSystem').checked = follows;
  $('lightDark').hidden = !follows;
  $('fixedThemeRow').hidden = follows;
  $<HTMLSelectElement>('setTheme').value = follows ? currentTheme().id : settings.theme;
});
$<HTMLInputElement>('setFollowSystem').onchange = (event) => {
  chooseTheme((event.target as HTMLInputElement).checked ? 'system' : currentTheme().id);
  showStored();
};
$<HTMLSelectElement>('setTheme').onchange = (event) => chooseTheme((event.target as HTMLSelectElement).value);

for (const button of document.querySelectorAll<HTMLElement>('.settings-tab')) {
  button.onclick = () => showSettingsTab(button.dataset.tab as typeof settings.settingsTab);
}
$('revertAppearance').onclick = () => {
  Object.assign(settings, appearanceBefore);
  applyTheme();
  applyFontSize();
  applyPageWidth();
  applyFonts();
  showStored();
};
$('settingsClose').onclick = () => $<HTMLDialogElement>('settings').close();
