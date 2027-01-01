// A list overlay, as used by the command palette and quick open: a text field
// over a list of matches. The arrows move the selection, Enter or a click runs
// a row, and Escape or a click on the backdrop closes it.
import { $, el } from './dom';
import { hideMenus } from './openmenus';

interface ListOverlayOptions<T> {
  /** Element ids of the backdrop, the field and the list. */
  overlay: string;
  input: string;
  list: string;
  /** The matches for the field's text, as typed. */
  items: (query: string) => T[];
  /** The text shown when nothing matches. */
  empty: () => string;
  row: (item: T) => { label: string; hint?: string };
  /** `ctrl` tells whether Ctrl was held. */
  run: (item: T, ctrl: boolean) => void;
  /** Builds at most this many rows around the selection. Without it every match gets a row. */
  window?: number;
}

export class ListOverlay<T> {
  private items: T[] = [];
  private index = 0;
  private focusBefore: Element | null = null;

  constructor(private readonly options: ListOverlayOptions<T>) {
    const input = $<HTMLInputElement>(options.input);
    input.addEventListener('input', () => {
      this.index = 0;
      this.render();
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        this.index = Math.max(0, Math.min(this.index + 1, this.items.length - 1));
        this.render();
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        this.index = Math.max(this.index - 1, 0);
        this.render();
      } else if (event.key === 'Enter') {
        event.preventDefault();
        this.run(this.index, event.ctrlKey);
      } else if (event.key === 'Tab') {
        // The field is all there is here, and only it knows Escape.
        event.preventDefault();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        this.close();
      }
    });
    $(options.overlay).addEventListener('mousedown', (event) => {
      // Pressing the list would take the focus, and with it the keys, from the field.
      if (event.target !== input) event.preventDefault();
      if (event.target === $(options.overlay)) this.close();
    });
  }

  open() {
    hideMenus();
    this.focusBefore = document.activeElement;
    $(this.options.overlay).hidden = false;
    const input = $<HTMLInputElement>(this.options.input);
    input.value = '';
    this.index = 0;
    this.render();
    input.focus();
  }

  close() {
    $(this.options.overlay).hidden = true;
    if (this.focusBefore instanceof HTMLElement) this.focusBefore.focus();
    this.focusBefore = null;
  }

  /** Draws the list again while it is open. The selection stays on the item with the same key. */
  refresh(key: (item: T) => unknown) {
    if ($(this.options.overlay).hidden) return;
    const selected = this.items[this.index];
    this.items = this.matches();
    this.index = selected === undefined ? 0 : Math.max(0, this.items.findIndex((item) => key(item) === key(selected)));
    this.draw();
  }

  private matches(): T[] {
    return this.options.items($<HTMLInputElement>(this.options.input).value);
  }

  private render() {
    this.items = this.matches();
    this.draw();
  }

  private draw() {
    const { list: listId, empty, row: describe, window: size } = this.options;
    this.index = Math.min(this.index, Math.max(this.items.length - 1, 0));
    const list = $(listId);
    if (this.items.length === 0) {
      list.replaceChildren(el('li', { className: 'palette-empty', textContent: empty() }));
      return;
    }
    // Only the visible window of rows is built; the index still counts every match.
    const start = size === undefined ? 0 : Math.max(0, Math.min(this.index - size / 2, this.items.length - size));
    const end = size === undefined ? this.items.length : start + size;
    list.replaceChildren(...this.items.slice(start, end).map((item, offset) => {
      const index = start + offset;
      const selected = index === this.index;
      const row = el('li', { className: 'palette-item' + (selected ? ' selected' : ''), role: 'option' });
      row.setAttribute('aria-selected', String(selected));
      const { label, hint } = describe(item);
      row.append(el('span', { textContent: label }));
      if (hint) row.append(el('span', { className: 'palette-hint', textContent: hint }));
      row.onclick = (event) => this.run(index, event.ctrlKey);
      return row;
    }));
    // The keyboard moves the selection past the visible rows otherwise.
    list.querySelector('.selected')?.scrollIntoView?.({ block: 'nearest' });
  }

  private run(index: number, ctrl: boolean) {
    const item = this.items[index];
    if (item === undefined) return;
    this.close();
    this.options.run(item, ctrl);
  }
}
