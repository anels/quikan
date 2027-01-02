// The real UI against a fake backend whose answers each test can hold back.
// Import this before any app module, and call `boot` before the first test:
// the app reads the page and starts when its modules load.
import { vi } from 'vitest';

import html from '../../index.html?raw';

type Handler = (args: Record<string, unknown>) => unknown;

const backend = vi.hoisted(() => ({
  calls: [] as { command: string; args: Record<string, unknown> }[],
  answers: {} as Record<string, Handler>,
  events: {} as Record<string, () => void>,
}));
export { backend }; // vi.hoisted cannot be exported where it is declared

vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (command: string, args: Record<string, unknown> = {}) => {
    backend.calls.push({ command, args });
    return backend.answers[command]?.(args) ?? null;
  },
}));
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, run: () => void) => {
    backend.events[name] = run;
    return () => {};
  },
}));

/** What the app sent to the preview frame. */
export const sent: { call: string; args: unknown[] }[] = [];

/** The id of the last document made by `doc`. */
export let lastId = 0;
export const doc = (name: string, text: string, id = ++lastId, path: string | null = null) =>
  ({ id, name, path, text, baseUrl: `quikan-local://localhost/${id}/`, readOnly: false, anchor: null });

/** An answer that arrives when the test says so. */
export function held<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

export const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
/** Settles until `check` holds, for work that spans a few ticks, and fails when it never does. */
export const until = async (check: () => boolean) => {
  const end = performance.now() + 10_000;
  while (!check()) {
    if (performance.now() > end) throw new Error(`never became true: ${check}`);
    await settle();
  }
};

export const $ = (id: string) => document.getElementById(id)!;
/** The text in the editor. */
export const shown = () => [...document.querySelectorAll('#editor .cm-content > .cm-line')].map((line) => line.textContent).join('\n');
/** A key pressed in the editor. */
export const press = (key: string, init: KeyboardEventInit = {}) =>
  document.querySelector('#editor .cm-content')!
    .dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
/** A key pressed in the window. */
export const key = (name: string, init: KeyboardEventInit = {}) =>
  window.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init }));
/** A key pressed in the field with this id. */
export const keyIn = (id: string, name: string, init: KeyboardEventInit = {}) =>
  $(id).dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init }));
/** Replaces what the field with this id holds, as typing does. */
export const typeIn = (id: string, value: string) => {
  ($(id) as HTMLInputElement).value = value;
  $(id).dispatchEvent(new Event('input'));
};
/** Shows the editor; `start` opens each document without it. */
export function edit() {
  if (!document.body.classList.contains('editing')) $('edit').click();
}
/** The backend commands so far. */
export const asked = () => backend.calls.map((call) => call.command);

/** Closes the unsaved-changes question the way its button does. */
export function answerConfirm(value: string) {
  const dialog = $('confirm') as HTMLDialogElement;
  dialog.returnValue = value;
  dialog.open = false;
  dialog.dispatchEvent(new Event('close'));
}

/** A message from the preview frame. */
export function fromPreview(quikan: string, body?: unknown) {
  if (quikan === 'readingPositionSaved' || quikan === 'jumped'
    || (quikan === 'renderComplete' && body === undefined)) {
    body = { revision: sent.filter(message => message.call === 'setContent').at(-1)?.args[2], ...body as object };
  }
  const event = new MessageEvent('message', { data: { quikan, body } });
  Object.defineProperty(event, 'source', { value: ($('preview') as HTMLIFrameElement).contentWindow });
  window.dispatchEvent(event);
}

/** Opens a fresh document, discarding whatever the last test left. */
export async function start(text = '# A') {
  const next = doc('a.md', text);
  backend.answers = { open_dialog: () => next };
  $('open').click();
  await settle();
  if (($('confirm') as HTMLDialogElement).open) {
    answerConfirm('discard');
    await settle();
  }
  backend.calls.length = 0;
  sent.length = 0;
  return next;
}

/** Puts index.html in the page, with a stand-in preview frame that records into `sent`. */
function loadPage() {
  const page = new DOMParser().parseFromString(html, 'text/html');
  page.querySelectorAll('script').forEach((script) => script.remove());
  document.body.innerHTML = page.body.innerHTML;
  window.matchMedia = () => ({ matches: false, addEventListener() {} }) as unknown as MediaQueryList;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function (value?: string) {
    if (value !== undefined) this.returnValue = value;
    this.open = false;
    this.dispatchEvent(new Event('close'));
  };
  // jsdom lays nothing out; the editor asks anyway.
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();

  const inner = { postMessage: (message: { call: string; args: unknown[] }) => sent.push(message) };
  Object.defineProperty($('preview'), 'contentWindow', { get: () => inner });
  sent.length = 0;
}

/** Starts the app up to the point where the preview is ready. Answers set before the call hold. */
export async function boot() {
  // jsdom has no Web Locks. Tests can hold a request to control cross-window ordering.
  Object.defineProperty(navigator, 'locks', {
    configurable: true, value: { request: async (_name: string, run: () => void) => run() },
  });
  loadPage();
  backend.answers.renderer_url = () => 'http://quikan-web.localhost/renderer.html';
  await import('../main');
  await settle();
  fromPreview('ready');
}
