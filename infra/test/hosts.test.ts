import { describe, expect, it } from 'vitest';
import { HOSTS, hostProps } from '../bin/hosts';

describe('hosts', () => {
  for (const [stage, h] of Object.entries(HOSTS)) {
    it(`${stage}: the address is inside its zone; sign-in is auth.<address>`, () => {
      expect(h.domain === h.zoneName || h.domain.endsWith(`.${h.zoneName}`)).toBe(true);
      expect(hostProps(stage as keyof typeof HOSTS)).toEqual({
        domain: h.domain,
        authDomain: `auth.${h.domain}`,
        zoneName: h.zoneName,
      });
    });
  }

  it('the stages never share an address', () => {
    expect(HOSTS.dev.domain).not.toBe(HOSTS.prod.domain);
  });
});
