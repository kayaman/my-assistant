import { describe, expect, it } from 'vitest';
import { normalizeEmail } from '../src/email';

describe('normalizeEmail', () => {
  it('trims and lowercases', () => {
    expect(normalizeEmail(' Marco@Gmail.com ')).toBe('marco@gmail.com');
  });
  it('keeps +tag on non-gmail domains', () => {
    expect(normalizeEmail('a+x@magj.dev')).toBe('a+x@magj.dev');
  });
  // TODO(user): your canonicalization rule decides these two. Un-skip once normalizeEmail handles them.
  it.skip('strips +tag on gmail.com', () => {
    expect(normalizeEmail('a+notes@gmail.com')).toBe('a@gmail.com');
  });
  it.skip('drops dots in gmail local part', () => {
    expect(normalizeEmail('a.b@gmail.com')).toBe('ab@gmail.com');
  });
});
