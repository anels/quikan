import { afterEach, beforeEach, vi } from 'vitest';

/** The app and the shim listen on the window for good: take their listeners off after each test,
 * so that only the instance of the running test answers. */
export function removeListenersAfterEach() {
  const added: (() => void)[] = [];
  beforeEach(() => {
    for (const target of [window, document, document.documentElement, document.body] as EventTarget[]) {
      const add = target.addEventListener.bind(target);
      const spy = vi.spyOn(target, 'addEventListener').mockImplementation((type, listener, options) => {
        add(type, listener, options);
        added.push(() => target.removeEventListener(type, listener, options));
      });
      added.push(() => spy.mockRestore());
    }
  });
  afterEach(() => { for (const undo of added.splice(0)) undo(); });
}
