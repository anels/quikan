import { $, el } from './dom';
import { errorText, t, type Key } from './i18n';

export function showBanner(message: string, actions: [Key, () => void][]) {
  const banner = $('banner');
  const label = el('span', { textContent: message });
  banner.replaceChildren(label);
  for (const [key, run] of actions) {
    const button = el('button', { textContent: t(key) });
    button.onclick = () => { hideBanner(); run(); };
    banner.append(button);
  }
  banner.hidden = false;
  return () => { if (banner.firstChild === label) hideBanner(); };
}

export function hideBanner() {
  $('banner').hidden = true;
}

export function report(error: unknown) {
  showBanner(errorText(error), [['cancel', () => {}]]);
}
