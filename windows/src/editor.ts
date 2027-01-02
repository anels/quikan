import { defaultKeymap, history, historyKeymap, indentWithTab, isolateHistory } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { syntaxHighlighting } from '@codemirror/language';
import { searchKeymap } from '@codemirror/search';
import { Compartment, EditorSelection, EditorState, Transaction, type Extension, type Text } from '@codemirror/state';
import { Decoration, drawSelection, EditorView, keymap } from '@codemirror/view';
import { classHighlighter } from '@lezer/highlight';
import { editorPhrases } from './i18n';
import { insertLink, searchPattern, toggleHeading, toggleWrapper, type Edit } from './text';

interface Span { from: number; to: number }

const searchHit = Decoration.mark({ class: 'cm-quikan-search-hit' });
const currentSearchHit = Decoration.mark({ class: 'cm-quikan-search-hit cm-quikan-search-current' });

type Format = (text: string, from: number, to: number) => Edit;

export class Editor {
  private readonly view: EditorView;
  private readonly wrapping = new Compartment();
  private wordWrap = true;
  private readonly dark = new Compartment();
  private readonly access = new Compartment();
  private readonly searchHighlights = new Compartment();
  private highlightingPending = false;
  private muteScrollUntil = 0;
  private placing = 0;
  private isDark = false;
  /** The pattern being searched for. */
  private query = '';
  /** The last matches found, and in what. */
  private found: { doc: Text; query: string; matches: Span[] } | null = null;
  private readonly extensions: Extension[];

  constructor(parent: HTMLElement, onChange: () => void, private readonly onScroll: (line: number, fraction: number) => void) {
    const format = (make: Format) => () => {
      this.format(make);
      return true;
    };
    this.extensions = [
      history(), drawSelection(), EditorState.phrases.of(editorPhrases()), markdown(), this.wrapping.of(EditorView.lineWrapping),
      syntaxHighlighting(classHighlighter),
      this.dark.of(EditorView.darkTheme.of(false)),
      this.access.of(EditorState.readOnly.of(false)),
      this.searchHighlights.of(EditorView.decorations.of(Decoration.none)),
      EditorView.baseTheme({
        '.cm-quikan-search-hit': { backgroundColor: 'rgba(255, 213, 0, 0.45)' },
        '.cm-quikan-search-current': { backgroundColor: 'rgba(255, 150, 50, 0.55)' },
      }),
      keymap.of([
        { key: 'Mod-b', run: format((s, a, b) => toggleWrapper('**', s, a, b)) },
        { key: 'Mod-i', run: format((s, a, b) => toggleWrapper('*', s, a, b)) },
        ...[1, 2, 3, 4, 5, 6].map((level) => ({
          key: `Mod-${level}`, run: format((s, a, b) => toggleHeading(s, a, b, level)),
        })),
        // Ctrl+Shift+L is the app's sidebar toggle, not "select all matches";
        // Ctrl+F, F3 and Ctrl+G belong to the app's search bar, not CodeMirror's panel.
        indentWithTab, ...searchKeymap.filter((binding) => !['Mod-Shift-l', 'Mod-f', 'F3', 'Mod-g'].includes(binding.key!)),
        // Alt+Left and Alt+Right are the app's Back and Forward; with Shift they still select.
        ...historyKeymap, ...defaultKeymap.map((binding) => {
          if (['Alt-ArrowLeft', 'Alt-ArrowRight'].includes(binding.key!)) return { ...binding, run: undefined };
          // At a file boundary CodeMirror has no line to move, but the key still belongs to the editor.
          if (['Alt-ArrowUp', 'Alt-ArrowDown'].includes(binding.key!)) return { ...binding, preventDefault: true };
          return binding;
        }),
      ]),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) onChange();
        if (this.query && (update.docChanged || update.selectionSet)) this.refreshSearchHighlights();
      }),
    ];
    this.view = new EditorView({ parent, state: EditorState.create({ extensions: this.extensions }) });
    this.view.scrollDOM.addEventListener('scroll', () => {
      if (performance.now() >= this.muteScrollUntil) this.reportScroll();
    });
  }

  /** Tells the preview which line is at the top here. */
  reportScroll(): void {
    const top = this.view.scrollDOM.scrollTop;
    const block = this.view.lineBlockAtHeight(top);
    this.onScroll(this.view.state.doc.lineAt(block.from).number - 1, block.height ? (top - block.top) / block.height : 0);
  }

  private format(make: Format): void {
    if (this.locked) return;
    const { from, to } = this.view.state.selection.main;
    const edit = make(this.text, from, to);
    this.view.dispatch({
      changes: { from: edit.from, to: edit.to, insert: edit.insert },
      selection: { anchor: edit.anchor, head: edit.head },
      userEvent: 'input',
    });
  }

  insertLink(): void {
    this.format(insertLink);
    this.focus();
  }

  get text(): string {
    return this.view.state.doc.toString();
  }

  /** Replaces the whole state, so undo can never carry one file's text into another.
   * Loading is not an edit, so `onChange` does not fire. */
  load(text: string): void {
    this.query = '';
    this.found = null;
    this.view.setState(EditorState.create({ doc: text, extensions: this.extensions }));
    this.setDark(this.isDark);
    if (!this.wordWrap) this.setWordWrap(false);
    this.view.scrollDOM.scrollLeft = 0;
    this.muteScrollUntil = performance.now() + 200;
    this.view.scrollDOM.scrollTop = 0;
  }

  /** The same file read again: change only what differs, keeping cursor and undo. What another
   * program wrote is not the user's to undo; text the user gave up is. */
  update(text: string, undoable = false): void {
    const old = this.text;
    let from = 0;
    while (from < old.length && old[from] === text[from]) from++;
    let end = 0;
    while (end < old.length - from && end < text.length - from && old[old.length - 1 - end] === text[text.length - 1 - end]) end++;
    this.view.dispatch({
      changes: { from, to: old.length - end, insert: text.slice(from, text.length - end) },
      annotations: undoable ? isolateHistory.of('full') : Transaction.addToHistory.of(false),
    });
  }

  /** While locked the user cannot change the text; `load` and `update` still can. */
  set locked(value: boolean) {
    this.view.dispatch({ effects: this.access.reconfigure(EditorState.readOnly.of(value)) });
  }

  get locked(): boolean {
    return this.view.state.readOnly;
  }

  setWordWrap(enabled: boolean): void {
    this.wordWrap = enabled;
    this.view.dispatch({ effects: this.wrapping.reconfigure(enabled ? EditorView.lineWrapping : []) });
  }

  setDark(isDark: boolean): void {
    this.isDark = isDark;
    this.view.dispatch({ effects: this.dark.reconfigure(EditorView.darkTheme.of(isDark)) });
  }

  /** `line` counts from 0; its fraction is how far into the line, over all the rows it wraps to. */
  scrollToLine(line: number): void {
    const index = Math.floor(line);
    const start = () => this.view.state.doc.line(Math.min(Math.max(index + 1, 1), this.view.state.doc.lines)).from;
    const go = () => {
      const { top, height } = this.view.lineBlockAt(start());
      const isInside = index >= 0 && index < this.view.state.doc.lines;
      this.muteScrollUntil = performance.now() + 200;
      this.view.scrollDOM.scrollTop = top + (isInside ? (line - index) * height : 0);
    };
    go();
    // The heights of lines not drawn yet are estimates. CodeMirror draws and measures the line on
    // the next frame, and then its place is known. Its own scroll cannot go far into a tall line.
    this.view.dispatch({ effects: EditorView.scrollIntoView(start(), { y: 'start' }) });
    cancelAnimationFrame(this.placing);
    this.placing = requestAnimationFrame(go);
  }

  /** Ticks or clears the task on `line`, counted from 0, if that still reads `text`. */
  setTask(line: number, text: string, checked: boolean): void {
    const { doc } = this.view.state;
    if (this.locked || line >= doc.lines) return;
    const { from, text: now } = doc.line(line + 1);
    const at = now.search(/\[[ xX]\]/) + 1;
    if (now !== text || at === 0 || (now[at] !== ' ') === checked) return;
    this.view.dispatch({
      changes: { from: from + at, to: from + at + 1, insert: checked ? 'x' : ' ' },
      annotations: isolateHistory.of('full'), userEvent: 'input',
    });
  }

  focus(): void {
    this.view.focus();
  }

  get selection(): Span {
    const { from, to } = this.view.state.selection.main;
    return { from, to };
  }

  select(from: number, to: number): void {
    const selection = EditorSelection.single(from, to);
    this.view.dispatch({ selection, effects: EditorView.scrollIntoView(selection.main), userEvent: 'select.search' });
  }

  // Not CodeMirror's own search: its plain one also matches look-alikes ("²" for "2"), which
  // Replace would then change, and its pattern one misses the only match around the cursor.

  search(query: string, select: boolean): { current: number; total: number } {
    this.query = searchPattern(query);
    const matches = this.matches();
    // Counted from its start, so that a match being typed stays the one selected.
    if (select) this.goTo(matches.find(({ from }) => from >= this.selection.from) ?? matches[0]);
    this.refreshSearchHighlights();
    // The last match at or before the selection.
    return { current: matches.filter(({ from }) => from <= this.selection.from).length, total: matches.length };
  }

  private matches(): Span[] {
    if (!this.query) return [];
    const { doc } = this.view.state;
    if (this.found?.doc !== doc || this.found.query !== this.query) {
      const matches = Array.from(this.text.matchAll(new RegExp(this.query, 'giu')), ({ 0: text, index }) => ({ from: index, to: index + text.length }));
      this.found = { doc, query: this.query, matches };
    }
    return this.found.matches;
  }

  private goTo(match?: Span): void {
    if (match) this.select(match.from, match.to);
  }

  findNext(): void {
    const matches = this.matches();
    this.goTo(matches.find(({ from }) => from >= this.selection.to) ?? matches[0]);
  }

  findPrevious(): void {
    const matches = this.matches();
    this.goTo(matches.filter(({ to }) => to <= this.selection.from).at(-1) ?? matches.at(-1));
  }

  /** Replaces the selected match, if one is selected, and goes to the next. */
  replaceCurrentWith(text: string): void {
    const { from, to } = this.selection;
    if (this.locked) return;
    if (this.matches().some((match) => match.from === from && match.to === to)) {
      this.view.dispatch({
        changes: { from, to, insert: text }, selection: { anchor: from + text.length }, userEvent: 'input.replace',
      });
    }
    this.findNext();
  }

  replaceAllWith(text: string): void {
    if (this.locked) return;
    this.view.dispatch({ changes: this.matches().map((match) => ({ ...match, insert: text })), userEvent: 'input.replace.all' });
  }

  clearSearch(): void {
    this.query = '';
    this.refreshSearchHighlights();
  }

  private refreshSearchHighlights(): void {
    if (this.highlightingPending) return;
    this.highlightingPending = true;
    // Recounting can run inside CodeMirror's update listener.
    queueMicrotask(() => {
      this.highlightingPending = false;
      const selected = this.selection;
      const ranges = this.matches().map(({ from, to }) =>
        (from === selected.from && to === selected.to ? currentSearchHit : searchHit).range(from, to));
      this.view.dispatch({ effects: this.searchHighlights.reconfigure(EditorView.decorations.of(Decoration.set(ranges))) });
    });
  }

  get hasFocus(): boolean {
    return this.view.dom.contains(document.activeElement);
  }
}
