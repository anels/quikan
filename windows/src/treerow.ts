// One row of a sidebar tree (the outline and the folder tree): a fold button
// or a spacer, then the title button, indented by depth.
import { el } from './dom';

const chevronIcon = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="m3 4.5 3 3 3-3"/></svg>';

interface TreeRowOptions {
  /** Tells the row apart from the others when the tree is drawn again. */
  key: string;
  depth: number;
  title: string;
  tooltip: string;
  /** A second, smaller line. */
  detail?: string;
  onClick: (event: MouseEvent) => void;
  /** Only for a row with children: its fold state and button. */
  fold?: { expanded: boolean; onToggle: () => void };
}

export function treeRow({ key, depth, title, tooltip, detail, onClick, fold }: TreeRowOptions) {
  const row = el('div', { className: 'toc-row' });
  row.dataset.key = key;
  row.style.paddingLeft = `${4 + depth * 12}px`;
  if (fold) {
    const chevron = el('button', { className: 'toc-chevron' + (fold.expanded ? '' : ' collapsed') });
    chevron.innerHTML = chevronIcon;
    chevron.setAttribute('aria-expanded', String(fold.expanded));
    chevron.setAttribute('aria-label', title);
    chevron.onclick = fold.onToggle;
    row.append(chevron);
  } else {
    row.append(el('span', { className: 'toc-spacer' }));
  }
  const button = el('button', { className: 'toc-title', textContent: title, title: tooltip });
  if (detail) button.append(el('span', { className: 'toc-detail', textContent: detail }));
  button.onclick = onClick;
  row.append(button);
  return { row, title: button };
}

/** Draws the tree again. Its rows are new, so a button that had the focus hands it to the
 * same one of the same row. */
export function replaceRows(tree: HTMLElement, rows: HTMLElement[]) {
  const focused = tree.contains(document.activeElement) ? document.activeElement : null;
  const key = focused?.closest<HTMLElement>('.toc-row')?.dataset.key;
  const wasChevron = focused?.classList.contains('toc-chevron');
  tree.replaceChildren(...rows);
  if (key === undefined) return;
  const row = rows.find((row) => row.dataset.key === key);
  // A row with nothing left to fold has only its title.
  const button = (wasChevron && row?.querySelector<HTMLElement>('.toc-chevron')) || row?.querySelector<HTMLElement>('.toc-title');
  button?.focus({ preventScroll: true });
}
