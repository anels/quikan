import { expect, it, vi } from 'vitest';
import { waitForDebugPort } from './debug-port.mjs';

const fail = (code) => () => { throw Object.assign(new Error(code), { code }); };

it('waits through a missing, locked and then partially written WebView2 port file', async () => {
  const read = vi.fn()
    .mockImplementationOnce(fail('ENOENT'))
    .mockImplementationOnce(fail('EBUSY'))
    .mockReturnValueOnce('452')
    .mockReturnValueOnce('45217\r\n/devtools/browser/id');
  const sleep = vi.fn();
  expect(await waitForDebugPort(read, sleep)).toBe(45217);
  expect(sleep).toHaveBeenCalledTimes(3);
});

it('keeps the startup timeout and surfaces unexpected file errors', async () => {
  const sleep = vi.fn();
  expect(await waitForDebugPort(fail('EBUSY'), sleep)).toBeUndefined();
  expect(sleep).toHaveBeenCalledTimes(80);
  await expect(waitForDebugPort(fail('EACCES'), sleep)).rejects.toThrow('EACCES');
});
