import { describe, expect, it } from 'vitest';
import { type Role, roleAtLeast } from '../src/roles';

const order: Role[] = ['viewer', 'editor', 'owner'];

describe('roleAtLeast', () => {
  for (const have of order) {
    for (const need of order) {
      const expected = order.indexOf(have) >= order.indexOf(need);
      it(`${have} >= ${need} is ${expected}`, () => {
        expect(roleAtLeast(have, need)).toBe(expected);
      });
    }
  }
});
