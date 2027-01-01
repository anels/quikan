// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { decodeMessage, Preview, type PreviewMessage } from './bridge';

describe('messages from the preview frame', () => {
  it('rejects malformed payloads', () => {
    for (const data of [null, 'x', {}, { quikan: 'linkClicked', body: 5 }, { quikan: 'scrollSync', body: { line: 'a' } },
      { quikan: 'save', body: 'x' }, { quikan: 'key', body: {} }, { quikan: 'documentHTML', body: { html: 'x' } }]) {
      expect(decodeMessage(data)).toBeNull();
    }
    expect(decodeMessage({ quikan: 'headingsExtracted', body: [{ level: 1, title: 'T', anchor: 't' }, { level: 'x' }] }))
      .toEqual({ name: 'headingsExtracted', headings: [{ level: 1, title: 'T', anchor: 't' }] });
    expect(decodeMessage({ quikan: 'documentHTML', body: { id: 2, revision: '4', html: '<p>x</p>' } })).toEqual({ name: 'documentHTML', id: 2, revision: '4', html: '<p>x</p>' });
    expect(decodeMessage({ quikan: 'readingPositionSaved', body: { base: 'b', anchors: [{ key: 'k', nth: 0, ratio: 0.5 }, { key: 2 }], ratio: 0.4 } }))
      .toEqual({ name: 'readingPositionSaved', base: 'b', revision: null, anchors: [{ key: 'k', nth: 0, ratio: 0.5 }], ratio: 0.4 });
    expect(decodeMessage({ quikan: 'readingPositionSaved', body: { anchors: [] } })).toBeNull();
  });

  it('keeps the renderer revision and rejects a malformed completion', () => {
    for (const revision of ['42', null]) {
      expect(decodeMessage({ quikan: 'renderComplete', body: { revision } }))
        .toEqual({ name: 'renderComplete', revision });
    }
    for (const body of [undefined, {}, { revision: 42 }]) {
      expect(decodeMessage({ quikan: 'renderComplete', body })).toBeNull();
    }
  });

  /** A preview whose first page is ready, with what it loads and posts. */
  const crashable = () => {
    const frame = document.body.appendChild(document.createElement('iframe'));
    const log = { loads: 0, posted: [] as string[] };
    Object.defineProperty(frame, 'src', { get: () => 'http://preview/', set: () => { log.loads++; } });
    Object.defineProperty(frame, 'contentWindow', { value: { postMessage: ({ call }: { call: string }) => log.posted.push(call) } });
    const preview = new Preview(frame, () => {});
    const ready = () => {
      const event = new MessageEvent('message', { data: { quikan: 'ready' } });
      Object.defineProperty(event, 'source', { value: frame.contentWindow });
      window.dispatchEvent(event);
    };
    ready();
    return { preview, ready, log };
  };
  it.each([0, 13000])('resets the crash budget at a clock reset or the window boundary (%i)', now => {
    const { preview } = crashable();
    for (const time of [1000, 2000, 3000]) preview.crashed(time);
    expect(preview.crashed(now)).toBe(true);
  });

  it('keeps the jump requested after a queued document switch', () => {
    const { preview, ready, log } = crashable();
    preview.crashed();
    preview.call('newDocument');
    preview.callWithText('scrollToLine', 20, true);
    ready();
    expect(log.posted).toEqual(['newDocument', 'scrollToLine']);
  });

  it('drops a pending line jump when a different document opens during recovery', () => {
    const { preview, ready, log } = crashable();
    preview.crashed();
    preview.callWithText('scrollToLine', 20, true);
    preview.call('newDocument');
    ready();
    expect(log.posted).not.toContain('scrollToLine');
  });

  /** One that has just crashed a fourth time in a row. */
  const givenUp = () => {
    const page = crashable();
    for (const now of [81_000, 82_000, 83_000]) page.preview.crashed(now);
    expect(page.preview.crashed(84_000), 'the fourth in a row').toBe(false);
    return page;
  };

  it('loads a crashed preview again, and holds calls for the new page', () => {
    const { preview, ready, log } = crashable();
    expect(preview.crashed(0)).toBe(true);
    expect(log.loads).toBe(1);
    expect(preview.isReady).toBe(false);
    preview.call('toTop');
    expect(log.posted, 'waits for the new page').toEqual([]);
    ready();
    expect(log.posted).toEqual(['toTop']);
  });

  it('gives up on a preview that crashes over and over', () => {
    const { preview, ready, log } = crashable();
    // Crashes far apart are no loop.
    for (const now of [20_000, 40_000, 60_000, 80_000]) expect(preview.crashed(now)).toBe(true);
    expect(preview.crashed(85_000)).toBe(true);
    expect(preview.crashed(90_000)).toBe(true);
    log.loads = 0;
    expect(preview.crashed(95_000), 'the fourth in a row').toBe(false);
    expect(log.loads).toBe(0);
    // Nothing piles up for a page that may never come.
    preview.call('toTop');
    preview.wake();
    expect(log.loads).toBe(1);
    log.posted.length = 0;
    ready();
    expect(log.posted).toEqual([]);
    preview.wake();
    expect(log.loads, 'a live page is left alone').toBe(1);
  });

  it('gives a preview that is asked for again one try, not three more', () => {
    const { preview } = givenUp();
    preview.wake(90_000);
    expect(preview.crashed(91_000)).toBe(false);
    // Also when it is asked for long after: the try counts from when it starts.
    preview.wake(150_000);
    expect(preview.crashed(151_000), 'still the same cause').toBe(false);
    preview.wake(160_000);
    expect(preview.crashed(200_000), 'it ran for a while first').toBe(true);
  });

  it('listens only to its own frame', () => {
    const frame = document.body.appendChild(document.createElement('iframe'));
    const seen: PreviewMessage[] = [];
    new Preview(frame, (m) => seen.push(m));
    const send = (source: Window | null) => window.dispatchEvent(
      new MessageEvent('message', { data: { quikan: 'linkClicked', body: 'a.md' }, source }));
    send(window);
    expect(seen).toHaveLength(0);
    send(frame.contentWindow);
    expect(seen).toEqual([{ name: 'linkClicked', text: 'a.md' }]);
  });
});
