import { describe, expect, it } from 'vitest';

import { fuzzy } from './fuzzy';

describe('command palette matching', () => {
  it('finds the query letters in order, not necessarily together', () => {
    expect(fuzzy('toggle font zoom', 'tfz')).toBe(true);
    expect(fuzzy('toggle font zoom', 'zoom')).toBe(true);
    expect(fuzzy('toggle font zoom', '')).toBe(true);
  });

  it('rejects letters out of order or missing', () => {
    expect(fuzzy('toggle font zoom', 'zft')).toBe(false);
    expect(fuzzy('toggle font zoom', 'tq')).toBe(false);
  });
});
