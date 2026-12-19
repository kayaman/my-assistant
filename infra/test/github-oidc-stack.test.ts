import type { Template } from 'aws-cdk-lib/assertions';
import { beforeAll, describe, expect, it } from 'vitest';
import { githubEnabled } from '../bin/stage';
import { DOMAIN, synthStack } from './fixture';

const OIDC_ROUTES = [
  'GET /api/github-oidc/.well-known/openid-configuration',
  'GET /api/github-oidc/jwks',
  'GET /api/github-oidc/authorize',
  'GET /api/github-oidc/callback',
  'POST /api/github-oidc/token',
  'GET /api/github-oidc/userinfo',
];

let on: Template;
let off: Template;
beforeAll(() => {
  on = synthStack({ github: true });
  off = synthStack({}, 'Notes-test-nogithub');
}, 120_000);

const routeKeys = (t: Template) =>
  Object.values(t.findResources('AWS::ApiGatewayV2::Route')).map((r) => r.Properties.RouteKey);

describe('GitHub OIDC bridge', () => {
  it('is on in dev and off in prod unless the context says otherwise', () => {
    expect(githubEnabled('dev', undefined)).toBe(true);
    expect(githubEnabled('prod', undefined)).toBe(false);
    expect(githubEnabled('prod', 'true')).toBe(true);
    expect(() => githubEnabled('dev', 'yes')).toThrow();
  });

  it('adds nothing when off', () => {
    for (const key of OIDC_ROUTES) expect(routeKeys(off)).not.toContain(key);
    expect(Object.keys(off.findResources('AWS::KMS::Key'))).toEqual([]);
    expect(off.findOutputs('GitHubOAuthCallback')).toEqual({});
  });

  it('serves its six routes unauthenticated and throttled', () => {
    const routes = Object.values(on.findResources('AWS::ApiGatewayV2::Route'));
    for (const key of OIDC_ROUTES) {
      const r = routes.find((x) => x.Properties.RouteKey === key);
      expect(r, key).toBeDefined();
      expect(r!.Properties.AuthorizationType ?? 'NONE').toBe('NONE');
    }
    const stage = Object.values(on.findResources('AWS::ApiGatewayV2::Stage'))[0]!;
    for (const key of OIDC_ROUTES) {
      expect(stage.Properties.RouteSettings[key]).toEqual({
        ThrottlingRateLimit: 10,
        ThrottlingBurstLimit: 20,
      });
    }
  });

  it('signs with an RSA key in KMS and keeps state in its own expiring table', () => {
    on.hasResourceProperties('AWS::KMS::Key', { KeySpec: 'RSA_2048', KeyUsage: 'SIGN_VERIFY' });
    on.hasResourceProperties('AWS::DynamoDB::Table', {
      KeySchema: [{ AttributeName: 'id', KeyType: 'HASH' }],
      TimeToLiveSpecification: { AttributeName: 'expiresAt', Enabled: true },
    });
    on.hasResourceProperties('AWS::Lambda::Function', {
      ReservedConcurrentExecutions: 5,
      Environment: {
        Variables: {
          GITHUB_OIDC_ISSUER: `https://${DOMAIN}/api/github-oidc`,
          GITHUB_CLIENT_ID:
            '{{resolve:secretsmanager:notes/dev/github-oauth:SecretString:clientId::}}',
        },
      },
    });
    expect(Object.keys(on.findOutputs('GitHubOAuthCallback'))).toHaveLength(1);
  });
});
