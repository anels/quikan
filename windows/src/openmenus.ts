import { $ } from './dom';

const menuIds = ['themeMenu', 'exportMenu', 'appMenu'];

export function hideMenus() {
  for (const id of menuIds) $(id).hidden = true;
}

export const anyMenuOpen = () => menuIds.some((id) => !$(id).hidden);
