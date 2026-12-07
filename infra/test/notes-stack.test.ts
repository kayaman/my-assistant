import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { beforeAll, describe, expect, it } from 'vitest';
import { NotesStack } from '../lib/notes-stack';

const CACHING_DISABLED = '4135ea2d-6df8-44a3-9df3-4b5a84be39ad';
const ALL_VIEWER_EXCEPT_HOST = 'b689b0a8-53d0-40ab-baf2-68738e2966ac';

let t: Template;
beforeAll(() => {
  // Skip esbuild bundling in unit tests.
  const app = new App({ context: { 'aws:cdk:bundling-stacks': [] } });
  const stack = new NotesStack(app, 'Notes-test', {
    env: { account: '111111111111', region: 'us-east-1' },
    stage: 'dev',
    domain: 'dev.notes.magj.dev',
    authDomain: 'auth.dev.notes.magj.dev',
    zoneName: 'magj.dev',
  });
  t = Template.fromStack(stack);
});

describe('NotesStack', () => {
  it('table: PK/SK, GSI1, on-demand, PITR', () => {
    t.hasResourceProperties('AWS::DynamoDB::Table', {
      KeySchema: [
        { AttributeName: 'PK', KeyType: 'HASH' },
        { AttributeName: 'SK', KeyType: 'RANGE' },
      ],
      BillingMode: 'PAY_PER_REQUEST',
      PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true },
      GlobalSecondaryIndexes: [
        Match.objectLike({
          IndexName: 'GSI1',
          KeySchema: [
            { AttributeName: 'GSI1PK', KeyType: 'HASH' },
            { AttributeName: 'GSI1SK', KeyType: 'RANGE' },
          ],
        }),
      ],
    });
  });

  it('data bucket: versioned, private, SSL-only', () => {
    t.hasResourceProperties('AWS::S3::Bucket', {
      VersioningConfiguration: { Status: 'Enabled' },
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
    });
    t.hasResourceProperties('AWS::S3::BucketPolicy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Effect: 'Deny',
            Condition: { Bool: { 'aws:SecureTransport': 'false' } },
          }),
        ]),
      },
    });
  });

  it('user pool: Google is the only IdP, no self sign-up', () => {
    t.hasResourceProperties('AWS::Cognito::UserPool', {
      AdminCreateUserConfig: { AllowAdminCreateUserOnly: true },
    });
    t.hasResourceProperties('AWS::Cognito::UserPoolIdentityProvider', {
      ProviderName: 'Google',
      ProviderType: 'Google',
      AttributeMapping: Match.objectLike({ email: 'email', email_verified: 'email_verified' }),
    });
    t.hasResourceProperties('AWS::Cognito::UserPoolClient', {
      SupportedIdentityProviders: ['Google'],
      AllowedOAuthFlows: ['code'],
      GenerateSecret: false,
      CallbackURLs: [
        'https://dev.notes.magj.dev/callback',
        'http://localhost:5173/callback',
        'notes://callback',
        'http://127.0.0.1:8765/callback',
      ],
    });
  });

  it('GET /api/me is guarded by a Cognito JWT authorizer', () => {
    t.hasResourceProperties('AWS::ApiGatewayV2::Route', {
      RouteKey: 'GET /api/me',
      AuthorizationType: 'JWT',
    });
    const authz = Object.values(t.findResources('AWS::ApiGatewayV2::Authorizer'));
    expect(authz).toHaveLength(1);
    const cfg = authz[0]!.Properties.JwtConfiguration;
    expect(JSON.stringify(cfg.Issuer)).toContain('cognito-idp.us-east-1.amazonaws.com/');
    expect(cfg.Audience).toHaveLength(1);
    expect(JSON.stringify(cfg.Audience[0])).toContain('Ref');
  });

  it('/api/* is uncached, forwards viewer headers, has no SPA rewrite; no distribution-wide error pages', () => {
    const dist = Object.values(t.findResources('AWS::CloudFront::Distribution'))[0]!;
    const cfg = dist.Properties.DistributionConfig;
    const api = cfg.CacheBehaviors.find((b: { PathPattern: string }) => b.PathPattern === '/api/*');
    expect(api.CachePolicyId).toBe(CACHING_DISABLED);
    expect(api.OriginRequestPolicyId).toBe(ALL_VIEWER_EXCEPT_HOST);
    expect(api.FunctionAssociations).toBeUndefined();
    expect(cfg.DefaultCacheBehavior.FunctionAssociations).toEqual([
      expect.objectContaining({ EventType: 'viewer-request' }),
    ]);
    expect(cfg.CustomErrorResponses).toBeUndefined();
    expect(cfg.Aliases).toEqual(['dev.notes.magj.dev']);
  });

  it('DNS: A + AAAA for the app domain, A for the auth domain after the app record', () => {
    t.hasResourceProperties('AWS::Route53::RecordSet', { Name: 'dev.notes.magj.dev.', Type: 'A' });
    t.hasResourceProperties('AWS::Route53::RecordSet', {
      Name: 'dev.notes.magj.dev.',
      Type: 'AAAA',
    });
    t.hasResourceProperties('AWS::Route53::RecordSet', {
      Name: 'auth.dev.notes.magj.dev.',
      Type: 'A',
    });
    const domain = Object.values(t.findResources('AWS::Cognito::UserPoolDomain'))[0]!;
    const appA = Object.entries(t.findResources('AWS::Route53::RecordSet')).find(
      ([, r]) => r.Properties.Name === 'dev.notes.magj.dev.' && r.Properties.Type === 'A',
    )![0];
    expect(domain.DependsOn).toContain(appA);
  });

  it('me function gets table + pool env', () => {
    t.hasResourceProperties('AWS::Lambda::Function', {
      Runtime: 'nodejs22.x',
      Architectures: ['arm64'],
      Environment: {
        Variables: Match.objectLike({
          TABLE_NAME: Match.anyValue(),
          USER_POOL_ID: Match.anyValue(),
        }),
      },
    });
  });
});
