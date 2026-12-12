import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HOSTS, hostProps } from '../bin/hosts';

const inZone = (domain: string, zone: string) => domain === zone || domain.endsWith(`.${zone}`);
const context = JSON.parse(
  readFileSync(new URL('../cdk.context.json', import.meta.url), 'utf8'),
) as Record<string, unknown>;

describe('hosts', () => {
  for (const [stage, h] of Object.entries(HOSTS)) {
    it(`${stage}: the address is inside its zone; sign-in is auth.<address>`, () => {
      expect(inZone(h.domain, h.zoneName)).toBe(true);
      expect(hostProps(stage as keyof typeof HOSTS)).toMatchObject({
        domain: h.domain,
        authDomain: `auth.${h.domain}`,
        zoneName: h.zoneName,
      });
    });

    it(`${stage}: each old address is inside its own zone and is not the address`, () => {
      for (const l of h.legacy ?? []) {
        expect(inZone(l.domain, l.zoneName)).toBe(true);
        expect(l.domain).not.toBe(h.domain);
      }
      expect(hostProps(stage as keyof typeof HOSTS).legacy).toEqual(h.legacy);
    });

    it(`${stage}: every address keeps its own DNS records id`, () => {
      const ids = [h.records ?? 'App', ...(h.legacy ?? []).map((l) => l.records ?? 'App')];
      expect(new Set(ids).size).toBe(ids.length);
    });

    // CI synthesizes without AWS credentials: a zone lookup missing here fails the build.
    it(`${stage}: every zone it uses is recorded in cdk.context.json`, () => {
      for (const zone of [h.zoneName, ...(h.legacy ?? []).map((l) => l.zoneName)]) {
        const key = `hosted-zone:account=257394450889:domainName=${zone}:region=us-east-1`;
        expect(context[key], key).toMatchObject({ Name: `${zone}.` });
      }
    });
  }

  it('the stages never share an address', () => {
    const all = Object.values(HOSTS).flatMap((h) => [
      h.domain,
      ...(h.legacy ?? []).map((l) => l.domain),
    ]);
    expect(new Set(all).size).toBe(all.length);
  });
});
