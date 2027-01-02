// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import renderer from '../../shared/Web/quikan.js?raw';
import shim from '../src-tauri/src/host-shim.js?raw';
import { removeListenersAfterEach } from './testing/listeners';

removeListenersAfterEach();

/** A call from the app, which the shim accepts only from the parent window. */
function send(call: string, ...args: unknown[]) {
  const message = new MessageEvent('message', { data: { call, args } });
  Object.defineProperty(message, 'source', { value: window.parent });
  window.dispatchEvent(message);
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

type Quikan = Record<string, (...args: unknown[]) => unknown>;

/** A shim of this test's own in front of a stand-in renderer. */
function load(quikan: object = {}) {
  Object.assign(window, { Quikan: { whenDrawn: () => Promise.resolve(), ...quikan },
    QuikanParts: { exportPage: () => ({ revision: 'test' }) } });
  new Function(shim)();
}

it('only prints the version authorized by the host', async () => {
  const log: string[] = [];
  load();
  window.print = () => { log.push('print'); };
  send('print', 'old');
  await settle();
  expect(log).toEqual([]);
  send('print', 'test');
  await settle();
  expect(log).toEqual(['print']);
});

it('tags only reading positions saved after the history was cleared', async () => {
  const cancel = vi.fn();
  load({ cancelReadingSave: cancel });
  const posted = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
  try {
    const { messageHandlers } = (window as unknown as {
      webkit: { messageHandlers: Record<string, { postMessage(body: unknown): void }> };
    }).webkit;
    messageHandlers.readingPositionSaved.postMessage({ ratio: 0.3 });
    send('cancelReadingSave', 'new');
    await settle();
    expect(cancel).toHaveBeenCalledOnce();
    messageHandlers.readingPositionSaved.postMessage({ ratio: 0.5 });
    messageHandlers.jumped.postMessage({ ratio: 0.7 });
    expect(posted.mock.calls.map(([message]) => message.body.generation)).toEqual([undefined, 'new', undefined]);
  } finally {
    posted.mockRestore();
  }
});

it('passes a call on its list on to the renderer', async () => {
  const math: unknown[] = [];
  load({ setMathOptions: (options: unknown) => { math.push(options); } });
  send('setMathOptions', { bracketDelimiters: true });
  await settle();
  expect(math).toEqual([{ bracketDelimiters: true }]);
});

it('sends back a cleaned copy of the page for Export as HTML', async () => {
  // The renderer's own cleanup, which the Mac's export shares.
  Object.assign(window, { QuikanParts: { state: {} } });
  new Function(renderer)();
  const { cleanExport } = (window as unknown as { Quikan: Quikan }).Quikan;
  load({ cleanExport });
  document.body.innerHTML = '<div id="content"><p>hi</p><mark class="quikan-search-hit">found</mark>'
    + '<script>bad()</script><button class="code-copy-button">copy</button>'
    + '<picture><source srcset="one.png 1x, two.png 2x"><img alt="only"></picture>'
    + '<picture><source srcset="three.png 1x, four.png 2x"><img alt="pending"></picture>'
    + '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" srcset="a.png 2x"></div>';
  Object.defineProperty(document.querySelector('picture img')!, 'currentSrc', { value: 'quikan-local://localhost/1/two.png' });
  const posted: unknown[] = [];
  const realPost = window.postMessage;
  window.postMessage = ((data: unknown) => { posted.push(data); }) as typeof window.postMessage;
  const table = document.createElement('table');
  table.className = 'quikan-front-matter';
  table.innerHTML = '<tbody><tr><td><mark class="quikan-search-hit">x</mark></td></tr></tbody>';
  document.body.prepend(table);
  // A folded section is exported open.
  const hidden = document.createElement('p');
  hidden.className = 'quikan-folded';
  hidden.innerHTML = '<button class="quikan-fold-button"></button>folded';
  // So are blocks that changed since the last read, without their marks.
  const changed = document.createElement('p');
  changed.className = 'quikan-changed quikan-removed-above';
  changed.setAttribute('aria-description', 'changed');
  changed.textContent = 'new';
  document.getElementById('content')!.append(hidden, changed);
  send('getHTML', 7, 'test', false);
  await settle();
  await settle();
  window.postMessage = realPost;
  expect(posted).toEqual([{
    quikan: 'documentHTML',
    body: { id: 7, revision: 'test', html: '<table class="quikan-front-matter"><tbody><tr><td>x</td></tr></tbody></table><p>hi</p>found<picture><img alt="only" src="quikan-local://localhost/1/two.png"></picture><picture><img alt="pending" src="three.png"></picture><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw="><p>folded</p><p>new</p>' },
  }]);
});

it('logs a call that throws and runs the ones queued after it', async () => {
  const math: unknown[] = [];
  let newDocuments = 0;
  load({
    newDocument: () => { newDocuments += 1; throw new Error('broken'); },
    setMathOptions: (options: unknown) => { math.push(options); },
  });
  const errors: unknown[] = [];
  const realError = console.error;
  console.error = (...args: unknown[]) => { errors.push(args[0]); };
  send('newDocument');
  send('setMathOptions', 'after');
  await settle();
  console.error = realError;
  expect(errors).toEqual(['newDocument']);
  expect(newDocuments).toBe(1);
  expect(math).toEqual(['after']);
});

it('only scrolls to the top for a link to the open document', async () => {
  const reported: unknown[] = [];
  const log: string[] = [];
  load({ reportJump: (fragment: unknown) => { reported.push(fragment); }, newDocument: () => { log.push('newDocument'); } });
  const scrolled: unknown[] = [];
  window.scrollTo = ((...args: unknown[]) => { scrolled.push(args); }) as typeof window.scrollTo;
  send('toTop');
  await settle();
  expect(scrolled).toEqual([[0, 0]]);
  expect(reported).toEqual(['']);
  expect(log).toEqual([]);
});

it('runs only the calls on its list, and only for the app\'s window', async () => {
  new Function(shim)();
  const ran: unknown[] = [];
  const quikan = { whenDrawn: () => Promise.resolve(), notOnTheList: () => { ran.push('unlisted'); }, setMathOptions: (from: unknown) => { ran.push(from); } };
  Object.assign(window, { Quikan: quikan });
  send('notOnTheList');
  const other = document.body.appendChild(document.createElement('iframe')).contentWindow!;
  const message = new MessageEvent('message', { data: { call: 'setMathOptions', args: ['another window'] } });
  Object.defineProperty(message, 'source', { value: other });
  window.dispatchEvent(message);
  await settle();
  expect(ran).toEqual([]);
  send('setMathOptions', 'the app');
  await settle();
  expect(ran).toContain('the app');
  for (const call of ['setChanges', 'setInSight', 'nextChange', 'previousChange']) {
    Object.assign(quikan, { [call]: () => { ran.push(call); } });
    send(call);
    await settle();
    expect(ran.at(-1)).toBe(call);
  }
});

it('leaves AltGr characters to the page', () => {
  new Function(shim)();
  const posted: unknown[] = [];
  const realPost = window.postMessage;
  window.postMessage = ((data: unknown) => { posted.push(data); }) as typeof window.postMessage;
  const event = new KeyboardEvent('keydown', {
    key: 'p', ctrlKey: true, altKey: true, modifierAltGraph: true, cancelable: true,
  });
  window.dispatchEvent(event);
  window.postMessage = realPost;
  expect(event.getModifierState('AltGraph')).toBe(true);
  expect(event.defaultPrevented).toBe(false);
  expect(posted).toEqual([]);
});

it('gives the app its function keys while the preview has the focus', () => {
  new Function(shim)();
  const taken = (key: string) => !window.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true }));
  // Help, find next and reload are the app's. The rest stay with the page.
  expect(['F1', 'F3', 'F5', 'F7', 'F2', 'F6'].map(taken)).toEqual([true, true, true, true, false, false]);
});

it('takes shortcuts by their place on a layout without Latin letters', () => {
  new Function(shim)();
  const posted: { quikan: string; body: { key: string } }[] = [];
  const realPost = window.postMessage;
  window.postMessage = ((data: (typeof posted)[number]) => { posted.push(data); }) as typeof window.postMessage;
  const kept = (key: string, code: string) =>
    window.dispatchEvent(new KeyboardEvent('keydown', { key, code, ctrlKey: true, cancelable: true }));
  // Copy and select all stay with the page; save goes to the app.
  expect([kept('с', 'KeyC'), kept('ф', 'KeyA'), kept('ы', 'KeyS'), kept('จ', 'Digit0')]).toEqual([true, true, false, false]);
  // AZERTY and Dvorak go by the character: a on KeyQ, a comma on KeyW.
  expect([kept('a', 'KeyQ'), kept(',', 'KeyW')]).toEqual([true, false]);
  window.postMessage = realPost;
  expect(posted.map(({ body }) => body.key)).toEqual(['s', '0', ',']);
});

it('says which document a saved reading position was read from', async () => {
  let drawn = () => {};
  const quikan = {
    setBaseURL: () => {},
    setContent: () => new Promise<void>((resolve) => { drawn = resolve; }),
  };
  Object.assign(window, { Quikan: quikan, QuikanParts: { exportPage: () => ({ revision: 'test' }) } });
  const posted: { body: { base?: string } }[] = [];
  const realPost = window.postMessage;
  window.postMessage = ((data: { body: { base?: string } }) => { posted.push(data); }) as typeof window.postMessage;
  new Function(shim)();
  const { webkit } = window as unknown as {
    webkit: { messageHandlers: Record<string, { postMessage(body: unknown): void }> };
  };
  // A jump is told apart the same way.
  const save = () => {
    webkit.messageHandlers.jumped.postMessage({ anchors: [], ratio: 0.5 });
    const { base } = posted.at(-1)!.body;
    webkit.messageHandlers.readingPositionSaved.postMessage({ anchors: [], ratio: 0.5 });
    expect(posted.at(-1)!.body).toMatchObject({ base, revision: 'test' });
  };

  send('setBaseURL', 'base-a');
  send('setContent', '# A');
  await settle();
  drawn();
  await settle();
  // The next document is on its way: the page still shows A.
  send('setBaseURL', 'base-b');
  send('setContent', '# B');
  await settle();
  save();
  expect(posted.at(-1)?.body.base).toBe('base-a');
  drawn();
  await settle();
  save();
  expect(posted.at(-1)?.body.base).toBe('base-b');
  window.postMessage = realPost;
});

it('leaves a link to a place on the page to the page, also in a drawing or an image map', () => {
  const jumps: string[] = [];
  Object.assign(window, { Quikan: { reportJump: (to: string) => { jumps.push(to); } } });
  new Function(shim)();
  const posted: { quikan?: string; body?: unknown }[] = [];
  const realPost = window.parent.postMessage;
  window.parent.postMessage = ((data: { quikan?: string; body?: unknown }) => { posted.push(data); }) as typeof window.postMessage;
  document.body.innerHTML = '<svg><a id="in" href="#part"><text>in</text></a>'
    + '<a id="xlink" xlink:href="#part"><text>old</text></a>'
    + '<a id="out" href="https://example.com/"><text>out</text></a></svg>'
    + '<map><area id="area" href="#part"><area id="away" href="other.md"></map>';
  const click = (id: string) => {
    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    document.getElementById(id)!.dispatchEvent(event);
    return event.defaultPrevented;
  };
  expect(click('in')).toBe(false);
  expect(jumps, 'quikan.js reports the links that have an href attribute').toEqual([]);
  expect([click('xlink'), click('area')]).toEqual([false, false]);
  expect(jumps).toEqual(['part', 'part']);
  expect(posted.filter((message) => message.quikan === 'linkClicked')).toEqual([]);
  expect([click('out'), click('away')]).toEqual([true, true]);
  window.parent.postMessage = realPost;
  const opened = posted.filter((message) => message.quikan === 'linkClicked').map((message) => message.body);
  expect(opened).toEqual(['https://example.com/', 'other.md']);
});

it('gives the app the keys and mouse buttons for going back, and the place to come back to', async () => {
  const place = { anchors: [{ at: 4, nth: 0, ratio: 0 }], ratio: 0.5 };
  const log: string[] = [];
  Object.assign(window, { QuikanParts: { exportPage: () => ({ revision: 'test' }) }, Quikan: { leavingPlace: () => place, newDocument: () => { log.push('newDocument'); } } });
  window.scrollTo = (() => {}) as typeof window.scrollTo;
  new Function(shim)();
  const posted: { quikan: string; body: { key?: string } }[] = [];
  const realPost = window.postMessage;
  window.postMessage = ((data: (typeof posted)[number]) => { posted.push(data); log.push(data.quikan); }) as typeof window.postMessage;
  const taken = (event: Event) => !window.dispatchEvent(event);
  const press = (key: string, init: KeyboardEventInit = {}) => taken(new KeyboardEvent('keydown', { key, cancelable: true, ...init }));
  const button = (number: number) => taken(new MouseEvent('mouseup', { button: number, cancelable: true }));
  expect([press('ArrowLeft', { altKey: true }), press('ArrowRight', { altKey: true }), press('BrowserBack')]).toEqual([true, true, true]);
  // Shift+Alt+Left and a plain arrow stay with the page, and so do its own buttons.
  expect([press('ArrowLeft', { altKey: true, shiftKey: true }), press('ArrowLeft'), button(0), button(1)]).toEqual([false, false, false, false]);
  posted.length = 0;
  expect([button(3), button(4)]).toEqual([true, true]);
  expect(posted.map(({ body }) => body.key)).toEqual(['BrowserBack', 'BrowserForward']);

  posted.length = 0;
  log.length = 0;
  send('capturePlace', 7, 'test');
  send('capturePlace', 8, 'older');
  send('newDocument');
  await settle();
  window.postMessage = realPost;
  expect(posted).toContainEqual({ quikan: 'placeCaptured', body: { id: 7, ...place } });
  expect(posted).toContainEqual({ quikan: 'placeCaptured', body: { id: 8, anchors: [], ratio: place.ratio } });
  expect(log.indexOf('placeCaptured')).toBeLessThan(log.indexOf('newDocument'));
});

it('gives the app a bare 1 to 9, except while something is typed in the page', () => {
  document.body.innerHTML = '<input><p>text</p>';
  new Function(shim)();
  const posted = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
  const taken = (key: string, init: KeyboardEventInit = {}) => !window.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true, ...init }));
  try {
    expect([taken('1'), taken('9')]).toEqual([true, true]);
    expect(posted.mock.calls.map(([data]) => (data as { body: { key: string } }).body.key)).toEqual(expect.arrayContaining(['1', '9']));
    expect([taken('0'), taken('a'), taken('1', { shiftKey: true }), taken('1', { altKey: true })]).toEqual([false, false, false, false]);
    document.querySelector('input')!.focus();
    expect(taken('1')).toBe(false);
  } finally {
    posted.mockRestore();
  }
});

it('keeps commas inside the first candidate URL', async () => {
  const candidates = [
    'data:image/gif;base64,R0lG 1x, fallback.png 2x',
    'https://example.test/a,b.png 1x, fallback.png 2x',
    'alpha.png, beta.png 2x',
  ];
  document.body.innerHTML = '<div id="content">' + candidates.map((value) => '<img srcset="' + value + '">').join('') + '</div>';
  load({ cleanExport: () => document.querySelector('#content')!.cloneNode(true) });
  const posted = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
  try {
    send('getHTML', 1, 'test', false);
    await settle();
    const [{ body: { html } }] = posted.mock.calls[0] as [{ body: { html: string } }];
    const body = document.createElement('template');
    body.innerHTML = html;
    expect([...body.content.querySelectorAll('img')].map((img) => img.getAttribute('src'))).toEqual([
      'data:image/gif;base64,R0lG', 'https://example.test/a,b.png', 'alpha.png',
    ]);
  } finally {
    posted.mockRestore();
  }
});
