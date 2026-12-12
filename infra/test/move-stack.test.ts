import type { Template } from 'aws-cdk-lib/assertions';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  AUTH_DOMAIN,
  DOMAIN,
  MOVED,
  MOVED_TWICE,
  NEW_DOMAIN,
  NEW_ZONE_ID,
  synthStack,
  THIRD_DOMAIN,
  THIRD_ZONE_ID,
  ZONE_ID,
} from './fixture';

// A stage moving to a new address: the same stack before the move (`before`), after the first
// deploy (`gap`: sign-in has no custom address) and after the second (`moved`).
let before: Template;
let gap: Template;
let moved: Template;
beforeAll(() => {
  before = synthStack();
  gap = synthStack({ ...MOVED, authCustomDomain: false });
  moved = synthStack(MOVED);
}, 120_000); // three synths

// biome-ignore lint/suspicious/noExplicitAny: synthesized CloudFormation JSON
type Res = { Type: string; Properties: Record<string, any>; DependsOn?: string[] };
const all = (t: Template) => t.toJSON().Resources as Record<string, Res>;
const ofType = (t: Template, type: string) =>
  Object.entries(all(t)).filter(([, r]) => r.Type === type);
const records = (t: Template) =>
  ofType(t, 'AWS::Route53::RecordSet').map(([id, r]) => ({
    id,
    name: r.Properties.Name as string,
    type: r.Properties.Type as string,
    zone: r.Properties.HostedZoneId as string,
  }));
const certs = (t: Template) => ofType(t, 'AWS::CertificateManager::Certificate');
const certNames = (r: Res) => [
  r.Properties.DomainName as string,
  ...((r.Properties.SubjectAlternativeNames as string[] | undefined) ?? []),
];
const idOf = (t: Template, r: Res) => Object.entries(all(t)).find(([, x]) => x === r)![0];

describe('moving a stage to a new address', () => {
  it('data, users and their ids stay put: the table, the buckets and the user pool are untouched', () => {
    for (const type of ['AWS::DynamoDB::Table', 'AWS::S3::Bucket', 'AWS::Cognito::UserPool']) {
      const was = Object.fromEntries(ofType(before, type));
      for (const t of [gap, moved]) {
        const now = Object.fromEntries(ofType(t, type));
        expect(Object.keys(now).sort()).toEqual(Object.keys(was).sort());
        if (type === 'AWS::S3::Bucket') continue; // the data bucket's CORS names the new address
        expect(now).toEqual(was);
      }
    }
  });

  it('the old address keeps its records, with the same ids, in its own zone; the new one gets new records', () => {
    const old = records(before).filter((r) => r.name === `${DOMAIN}.`);
    expect(old.map((r) => r.type).sort()).toEqual(['A', 'AAAA']);
    for (const t of [gap, moved]) {
      const now = records(t);
      for (const r of old) expect(now).toContainEqual({ ...r, zone: ZONE_ID });
      const fresh = now.filter((r) => r.name === `${NEW_DOMAIN}.`);
      expect(fresh.map((r) => r.type).sort()).toEqual(['A', 'AAAA']);
      for (const r of fresh) {
        expect(r.zone).toBe(NEW_ZONE_ID);
        expect(records(before).map((b) => b.id)).not.toContain(r.id);
      }
    }
  });

  it('every name on every certificate is validated in the zone that holds it', () => {
    const zoneOf = (name: string) =>
      name === DOMAIN || name.endsWith(`.${DOMAIN}`) ? ZONE_ID : NEW_ZONE_ID;
    for (const t of [before, gap, moved]) {
      for (const [, c] of certs(t)) {
        const opts = c.Properties.DomainValidationOptions as {
          DomainName: string;
          HostedZoneId: string;
        }[];
        for (const name of certNames(c)) {
          const o = opts.find((x) => x.DomainName === name);
          expect(o, name).toBeDefined();
          if (t !== before) expect(o!.HostedZoneId, name).toBe(zoneOf(name));
        }
      }
    }
  });

  it('the site serves both addresses on one certificate; sign-in has a certificate of its own', () => {
    const dist = ofType(moved, 'AWS::CloudFront::Distribution')[0]![1];
    const cfg = dist.Properties.DistributionConfig;
    expect(cfg.Aliases).toEqual([NEW_DOMAIN, DOMAIN]);
    const siteCert = certs(moved).find(
      ([id]) => id === cfg.ViewerCertificate.AcmCertificateArn.Ref,
    );
    expect(siteCert && certNames(siteCert[1])).toEqual([NEW_DOMAIN, DOMAIN]);

    const domain = ofType(moved, 'AWS::Cognito::UserPoolDomain')[0]![1];
    expect(domain.Properties.Domain).toBe(`auth.${NEW_DOMAIN}`);
    const authCertId = domain.Properties.CustomDomainConfig.CertificateArn.Ref;
    expect(authCertId).not.toBe(siteCert![0]);
    expect(certNames(all(moved)[authCertId]!)).toEqual([`auth.${NEW_DOMAIN}`]);
  });

  it('sign-in waits for the new address: its record exists before the custom domain', () => {
    const domain = ofType(moved, 'AWS::Cognito::UserPoolDomain')[0]![1];
    const newA = records(moved).find((r) => r.name === `${NEW_DOMAIN}.` && r.type === 'A')!;
    expect(domain.DependsOn).toContain(newA.id);
    expect(records(moved)).toContainEqual(
      expect.objectContaining({ name: `auth.${NEW_DOMAIN}.`, type: 'A', zone: NEW_ZONE_ID }),
    );
  });

  it('first deploy (authCustomDomain false): no sign-in address yet, but its certificate is ready', () => {
    expect(ofType(gap, 'AWS::Cognito::UserPoolDomain')).toEqual([]);
    expect(records(gap).map((r) => r.name)).not.toContain(`auth.${NEW_DOMAIN}.`);
    expect(records(gap).map((r) => r.name)).not.toContain(`${AUTH_DOMAIN}.`);
    expect(certs(gap).map(([, c]) => certNames(c))).toContainEqual([`auth.${NEW_DOMAIN}`]);
    // Everything the second deploy adds is the sign-in address, its record, and the lookup of the
    // address's CloudFront name that the record points at.
    const added = Object.keys(all(moved)).filter((id) => !(id in all(gap)));
    expect(added.map((id) => all(moved)[id]!.Type).sort()).toEqual([
      'AWS::Cognito::UserPoolDomain',
      'AWS::IAM::Policy',
      'AWS::IAM::Role',
      'AWS::Lambda::Function',
      'AWS::Route53::RecordSet',
      'Custom::UserPoolCloudFrontDomainName',
    ]);
    expect(Object.keys(all(gap)).filter((id) => !(id in all(moved)))).toEqual([]);
    expect(idOf(moved, ofType(moved, 'AWS::Cognito::UserPoolDomain')[0]![1])).toBe(
      ofType(before, 'AWS::Cognito::UserPoolDomain')[0]![0],
    );
  });

  it('everything that names the address follows it: callbacks, CORS, the MCP resource, share links', () => {
    const json = JSON.stringify(moved.toJSON());
    expect(json).toContain(`https://${NEW_DOMAIN}/callback`);
    expect(json).toContain(`https://${NEW_DOMAIN}/mcp`);
    expect(json).toContain(`"PUBLIC_BASE_URL":"https://${NEW_DOMAIN}"`);
    // The old address appears only where it must: its records, the site certificate and aliases,
    // the redirect in the edge function.
    const strip = (t: Template) => {
      const r = { ...all(t) };
      for (const [id, x] of Object.entries(r)) {
        if (
          x.Type === 'AWS::Route53::RecordSet' ||
          x.Type === 'AWS::CertificateManager::Certificate' ||
          x.Type === 'AWS::CloudFront::Distribution' ||
          x.Type === 'AWS::CloudFront::Function'
        )
          delete r[id];
      }
      return JSON.stringify(r);
    };
    expect(strip(moved)).not.toContain(DOMAIN);
  });

  it('the edge function knows the address and the old one it redirects', () => {
    const fn = ofType(moved, 'AWS::CloudFront::Function')[0]![1];
    expect(fn.Properties.FunctionCode).toContain(`var HOME = "${NEW_DOMAIN}";`);
    expect(fn.Properties.FunctionCode).toContain(`var LEGACY = ["${DOMAIN}"];`);
    const was = ofType(before, 'AWS::CloudFront::Function')[0]!;
    expect(was[1].Properties.FunctionCode).toContain('var LEGACY = [];');
    expect(ofType(moved, 'AWS::CloudFront::Function')[0]![0]).toBe(was[0]);
  });
});

describe('moving a stage a second time', () => {
  let twice: Template;
  beforeAll(() => {
    twice = synthStack(MOVED_TWICE);
  }, 60_000);

  it('both old addresses keep their records and ids; the newest gets fresh ones', () => {
    const was = records(moved);
    const now = records(twice);
    for (const name of [`${DOMAIN}.`, `${NEW_DOMAIN}.`]) {
      const kept = was.filter((r) => r.name === name);
      expect(kept.map((r) => r.type).sort()).toEqual(['A', 'AAAA']);
      for (const r of kept) expect(now).toContainEqual(r);
    }
    const fresh = now.filter((r) => r.name === `${THIRD_DOMAIN}.`);
    expect(fresh.map((r) => r.type).sort()).toEqual(['A', 'AAAA']);
    for (const r of fresh) {
      expect(r.zone).toBe(THIRD_ZONE_ID);
      expect(was.map((b) => b.id)).not.toContain(r.id);
    }
  });

  it('the site serves all three addresses, each validated in its zone; the edge redirects both', () => {
    const cfg = ofType(twice, 'AWS::CloudFront::Distribution')[0]![1].Properties.DistributionConfig;
    expect(cfg.Aliases).toEqual([THIRD_DOMAIN, NEW_DOMAIN, DOMAIN]);
    const site = all(twice)[cfg.ViewerCertificate.AcmCertificateArn.Ref]!;
    expect(certNames(site)).toEqual([THIRD_DOMAIN, NEW_DOMAIN, DOMAIN]);
    const zones = Object.fromEntries(
      (
        site.Properties.DomainValidationOptions as { DomainName: string; HostedZoneId: string }[]
      ).map((o) => [o.DomainName, o.HostedZoneId]),
    );
    expect(zones).toEqual({
      [THIRD_DOMAIN]: THIRD_ZONE_ID,
      [NEW_DOMAIN]: NEW_ZONE_ID,
      [DOMAIN]: ZONE_ID,
    });
    const fn = ofType(twice, 'AWS::CloudFront::Function')[0]![1];
    expect(fn.Properties.FunctionCode).toContain(`var LEGACY = ["${NEW_DOMAIN}","${DOMAIN}"];`);
    const domain = ofType(twice, 'AWS::Cognito::UserPoolDomain')[0]![1];
    expect(domain.Properties.Domain).toBe(`auth.${THIRD_DOMAIN}`);
  });

  it('two addresses cannot share a records id', () => {
    expect(() =>
      synthStack(
        { ...MOVED_TWICE, legacy: MOVED_TWICE.legacy!.map((l) => ({ ...l, records: 'App' })) },
        'Notes-clash',
      ),
    ).toThrow(/share DNS records ids/);
  });
});

it('the bin reads -c authCustomDomain=false (default true)', async () => {
  const { authCustomDomainEnabled } = await import('../bin/stage');
  expect(authCustomDomainEnabled(undefined)).toBe(true);
  expect(authCustomDomainEnabled('true')).toBe(true);
  expect(authCustomDomainEnabled(false)).toBe(false);
  expect(authCustomDomainEnabled('false')).toBe(false);
  expect(() => authCustomDomainEnabled('no')).toThrow(/authCustomDomain/);
});
