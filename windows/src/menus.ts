import { $, el } from './dom';
import { chooseTheme } from './appearance';
import { t } from './i18n';
import { hideMenus } from './openmenus';
import { exportHTML, exportPDF, print } from './output';
import { windowTheme } from './settings';
import { themes } from './themes';

/** A menu button: closes every menu, then shows its own unless it was open. */
export function toggleMenu(id: string, show: () => void) {
  const hidden = $(id).hidden;
  hideMenus();
  if (hidden) show();
}

function menuItem(label: string, run: () => void, checked?: boolean): HTMLButtonElement {
  const button = el('button');
  if (checked !== undefined) {
    button.append(el('span', { className: 'check', textContent: checked ? '✓' : '' }));
  }
  button.append(el('span', { textContent: label }));
  button.onclick = () => { hideMenus(); run(); };
  return button;
}

export function showThemeMenu(): void {
  const menu = $('themeMenu');
  const items = [{ id: 'system', name: t('followSystemAppearance') }, ...themes].map(({ id, name }) => {
    const item = menuItem(name, () => chooseTheme(id), windowTheme === id);
    item.dataset.theme = id;
    return item;
  });
  const useSettings = menuItem(t('useSettingsTheme'), () => chooseTheme(null), windowTheme === null);
  useSettings.dataset.theme = 'settings';
  menu.replaceChildren(useSettings, el('div', { className: 'menu-divider' }), ...items);
  menu.hidden = false;
}

export function showExportMenu(): void {
  const menu = $('exportMenu');
  menu.replaceChildren(
    menuItem(t('exportPdf'), exportPDF),
    menuItem(t('exportHtml'), exportHTML),
    el('div', { className: 'menu-divider' }),
    menuItem(t('printDocument'), print),
  );
  menu.hidden = false;
}

document.addEventListener('pointerdown', (event) => {
  const target = event.target;
  if (!(target instanceof Element) || !target.closest('.menu-holder')) hideMenus();
});
// A click into the preview frame only takes the focus away from here.
window.addEventListener('blur', hideMenus);
