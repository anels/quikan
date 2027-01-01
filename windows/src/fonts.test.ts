import { describe, expect, it } from 'vitest';

import { codeFallback, fontStack, sansFallback } from './fonts';

describe('font stacks', () => {
  it('uses the fallback when no family is chosen', () => {
    expect(fontStack('', sansFallback)).toBe(sansFallback);
    expect(fontStack('   ', sansFallback)).toBe(sansFallback);
  });

  it('quotes a chosen family ahead of the fallback', () => {
    expect(fontStack('Georgia', sansFallback)).toBe(`"Georgia", ${sansFallback}`);
    expect(fontStack(' Cascadia Code ', codeFallback)).toBe(`"Cascadia Code", ${codeFallback}`);
  });

  it('drops characters that could end the quoted string', () => {
    expect(fontStack('Foo\\', sansFallback)).toBe(`"Foo", ${sansFallback}`);
    expect(fontStack('A"B', sansFallback)).toBe(`"AB", ${sansFallback}`);
    expect(fontStack('A\nB', sansFallback)).toBe(`"AB", ${sansFallback}`);
    expect(fontStack('x</style><p>', sansFallback)).toBe(`"x/stylep", ${sansFallback}`);
  });
});
