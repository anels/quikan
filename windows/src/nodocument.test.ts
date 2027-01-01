// @vitest-environment jsdom
// The app before any document is open. A document is replaced, never closed, so
// these tests have a file, and with it an app, of their own.
import { beforeAll, expect, it } from 'vitest';

import { $, asked, backend, boot, key, sent, settle } from './testing/app';

beforeAll(boot);

const ctrl = { ctrlKey: true };
const ctrlShift = { ctrlKey: true, shiftKey: true };

it.each([['s', ctrl], ['s', ctrlShift], ['e', ctrl], ['f', ctrl], ['h', ctrl], ['r', ctrl], ['F5', {}], ['p', { ctrlKey: true, altKey: true }]])(
  '%s %o does nothing, and stays out of the web view\'s hands', async (name, init) => {
    backend.calls.length = 0;
    sent.length = 0;
    expect(key(name, init)).toBe(false);
    await settle();
    expect(asked()).toEqual([]);
    expect(sent).toEqual([]);
    expect($('findbar').hidden).toBe(true);
    expect(document.body.classList.contains('editing')).toBe(false);
  });

it('dims what needs a document', () => {
  const ids = ['edit', 'exportButton', 'menuFind', 'menuReload', 'menuPrint'];
  expect(ids.filter((id) => !($(id) as HTMLButtonElement).disabled)).toEqual([]);
});
