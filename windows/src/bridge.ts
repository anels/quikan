// The shell's side of the preview frame. Everything arriving here comes from a
// page showing an untrusted document, so each message is type-checked.

import type { ReadingAnchor, RestorablePosition, SavedPosition } from './readingposition';

export interface Heading { level: number; title: string; anchor: string }

export type PreviewMessage =
  | { name: 'ready' }
  | { name: 'renderComplete'; revision: string | null }
  | { name: 'headingsExtracted'; headings: Heading[] }
  | { name: 'readingPositionSaved'; base: string; generation?: string; revision: string | null; anchors: ReadingAnchor[]; ratio: number }
  /** The reader jumped to another place of the page, from here. */
  | { name: 'jumped'; base: string; revision: string | null; anchors: ReadingAnchor[]; ratio: number }
  | { name: 'placeCaptured'; id: number; anchors: ReadingAnchor[]; ratio: number }
  | { name: 'renderFailed' | 'currentHeadingChanged' | 'linkHovered' | 'linkClicked'; text: string }
  | { name: 'documentHTML'; id: number; revision: string | null; html: string }
  | { name: 'searchResultsChanged'; current: number; total: number; heading?: string }
  | { name: 'scrollSync'; line: number }
  /** A click on the task drawn from `line` (from 0), which read `text` then. */
  | { name: 'taskToggled'; line: number; text: string; checked: boolean }
  /** Every change sent with this id was on screen. */
  | { name: 'changesSeen'; id: number }
  | { name: 'key'; key: string; ctrlKey: boolean; shiftKey: boolean; altKey: boolean };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

function decodePlace(body: Record<string, unknown>): SavedPosition | null {
  if (!Array.isArray(body.anchors) || typeof body.ratio !== 'number') return null;
  return {
    ratio: body.ratio,
    anchors: body.anchors.filter((a): a is ReadingAnchor => isObject(a)
      && typeof a.key === 'string' && isCount(a.nth) && typeof a.ratio === 'number'),
  };
}

export function decodeMessage(data: unknown): PreviewMessage | null {
  if (!isObject(data) || typeof data.quikan !== 'string') return null;
  const { quikan: name, body } = data;
  switch (name) {
    case 'ready':
      return { name };
    case 'renderComplete':
      return isObject(body) && (typeof body.revision === 'string' || body.revision === null)
        ? { name, revision: body.revision } : null;
    case 'headingsExtracted':
      if (!Array.isArray(body)) return null;
      return {
        name,
        headings: body.filter((h): h is Heading => isObject(h) && typeof h.level === 'number'
          && typeof h.title === 'string' && typeof h.anchor === 'string'),
      };
    case 'renderFailed':
    case 'currentHeadingChanged':
    case 'linkHovered':
    case 'linkClicked':
      return typeof body === 'string' ? { name, text: body } : null;
    case 'documentHTML':
      return isObject(body) && isCount(body.id) && typeof body.html === 'string'
        && (typeof body.revision === 'string' || body.revision === null)
        ? { name, id: body.id, revision: body.revision, html: body.html } : null;
    case 'searchResultsChanged':
      return isObject(body) && isCount(body.current) && isCount(body.total)
        ? { name, current: body.current, total: body.total, ...typeof body.heading === 'string' && { heading: body.heading } } : null;
    case 'readingPositionSaved':
    case 'jumped': {
      if (name === 'readingPositionSaved' && isObject(body) && 'generation' in body && typeof body.generation !== 'string') return null;
      const place = isObject(body) ? decodePlace(body) : null;
      return isObject(body) && place ? { name, base: typeof body.base === 'string' ? body.base : '',
        ...name === 'readingPositionSaved' && typeof body.generation === 'string' && { generation: body.generation },
        revision: typeof body.revision === 'string' ? body.revision : null, ...place } : null;
    }
    case 'placeCaptured': {
      const place = isObject(body) ? decodePlace(body) : null;
      return isObject(body) && isCount(body.id) && place ? { name, id: body.id, ...place } : null;
    }
    case 'changesSeen':
      return isObject(body) && isCount(body.id) ? { name, id: body.id } : null;
    case 'scrollSync':
      return isObject(body) && isCount(body.line) ? { name, line: body.line } : null;
    case 'taskToggled':
      return isObject(body) && isCount(body.line) && Number.isInteger(body.line) && typeof body.text === 'string' && typeof body.checked === 'boolean'
        ? { name, line: body.line, text: body.text, checked: body.checked } : null;
    case 'key':
      return isObject(body) && typeof body.key === 'string'
        ? { name, key: body.key, ctrlKey: body.ctrlKey === true, shiftKey: body.shiftKey === true, altKey: body.altKey === true }
        : null;
    default:
      return null;
  }
}

/** The calls the frame takes and their arguments: host-shim.js's allow list plus the ones it
 * handles itself. shared/e2e/pipeline.js checks the names against both sides. */
export interface PreviewCalls {
  setContent: [markdown: string, line: number | undefined, revision: string];
  setTheme: [id: string, dark: boolean];
  setFonts: [stacks: { body: string; heading: string; code: string }];
  setFontSize: [size: number];
  setReadingStyle: [style: { lineHeight: number; paragraphSpacing: 'normal' | 'compact' | 'relaxed'; wrapCodeBlocks: boolean }];
  cancelReadingSave: [generation: string];
  setPageWidth: [width: number | null];
  setMathOptions: [options: { bracketDelimiters: boolean }];
  setFrontMatterShown: [shown: boolean];
  setBaseURL: [url: string];
  setUILanguage: [strings: Record<string, string>];
  /** `editorLeads`: the editor was open already, so its place counts, not the preview's. */
  setScrollSyncEnabled: [enabled: boolean, editorLeads?: boolean, tasksEditable?: boolean];
  syncFromEditor: [line: number, fraction: number];
  search: [query: string, scroll: boolean, options?: { highlightCurrent: boolean }];
  searchNext: [];
  searchPrevious: [];
  clearSearch: [];
  /** `jump`: the reader asked for it on a page already open, so 'jumped' reports the place left. */
  scrollToAnchor: [anchor: string, jump?: boolean];
  scrollHeading: [direction: 1 | -1];
  scrollToLine: [line: number, jump?: boolean];
  /** The text last read and the one on disk, after the setContent they belong to. Answered by
   * changesSeen with the same id, once every change was on screen. */
  setChanges: [changes: { id: number; before: string; after: string } | null];
  /** Whether the reader can see the page: a hidden frame is laid out as if it showed. */
  setInSight: [inSight: boolean];
  nextChange: [];
  previousChange: [];
  restoreReadingPosition: [position: RestorablePosition];
  /** Like it, on a page already read: wherever that is scrolled to. */
  returnToPlace: [position: RestorablePosition];
  /** Answered by placeCaptured with the same id. */
  capturePlace: [id: number, revision: string];
  print: [revision: string];
  /** Answered by documentHTML with the same id. */
  getHTML: [id: number, revision: string, onlyPrint: boolean];
  /** The next setContent belongs to another document. */
  newDocument: [];
  toTop: [];
}

// The same budget as CrashLoopGuard.swift: a document that crashes the preview
// would do so again each time it is drawn.
const CRASHES_IN_A_ROW = 3;
const CRASH_WINDOW = 10_000;

export class Preview {
  private ready = false;
  private stopped = false;
  private queued: (() => void)[] = [];
  private queuedForText: { call: keyof PreviewCalls; send: () => void }[] = [];
  private crashes = 0;
  private lastCrash = -Infinity;

  get isReady(): boolean {
    return this.ready;
  }

  /** It crashed too often. Nothing is drawn until `wake`. */
  get isStopped(): boolean {
    return this.stopped;
  }

  /** The frame's process ended. Loads the page again, whose 'ready' asks for
   * everything it showed, or returns false when it crashed too often. */
  crashed(now = performance.now()): boolean {
    this.crashes = now >= this.lastCrash && now - this.lastCrash < CRASH_WINDOW ? this.crashes + 1 : 1;
    this.lastCrash = now;
    this.ready = false;
    this.stopped = true;
    this.queued = [];
    this.queuedForText = [];
    if (this.crashes > CRASHES_IN_A_ROW) return false;
    this.wake(now);
    return true;
  }

  /** Loads the page of a preview that stopped once more. A crash soon after
   * this try is the same cause, however long the preview had been stopped. */
  wake(now = performance.now()) {
    if (!this.stopped) return;
    this.stopped = false;
    this.lastCrash = now;
    this.frame.src = this.frame.src;
  }

  constructor(private readonly frame: HTMLIFrameElement, onMessage: (m: PreviewMessage) => void) {
    window.addEventListener('message', (event) => {
      if (event.source !== this.frame.contentWindow) return;
      const message = decodeMessage(event.data);
      if (!message) return;
      if (message.name === 'ready') {
        this.ready = true;
        for (const send of this.queued.splice(0)) send();
      }
      onMessage(message);
      if (message.name === 'ready') for (const { send } of this.queuedForText.splice(0)) send();
    });
  }

  /** Like `call`, for what needs the text on the page. A page still loading gets
   * its settings and its text on 'ready', and only then this. */
  callWithText<Name extends keyof PreviewCalls>(call: Name, ...args: PreviewCalls[Name]): void {
    if (this.ready || this.stopped) this.call(call, ...args);
    else this.queuedForText.push({ call, send: () => this.call(call, ...args) });
  }

  call<Name extends keyof PreviewCalls>(call: Name, ...args: PreviewCalls[Name]): void {
    // Exports still need a reply, but a search jump belongs only to the outgoing document.
    if (!this.ready && call === 'newDocument') this.queuedForText = this.queuedForText.filter(item => item.call !== 'scrollToLine');
    // 'ready' asks for the settings and the text again.
    if (this.stopped) return;
    if (!this.ready) {
      this.queued.push(() => this.call(call, ...args));
      return;
    }
    // The sandboxed frame's origin is opaque, so no narrower target exists.
    this.frame.contentWindow?.postMessage({ call, args }, '*');
  }
}
