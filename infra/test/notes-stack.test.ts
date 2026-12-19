import { Match, type Template } from 'aws-cdk-lib/assertions';
import { beforeAll, describe, expect, it } from 'vitest';
import { AUTH_DOMAIN, DOMAIN, synthStack } from './fixture';

const CACHING_DISABLED = '4135ea2d-6df8-44a3-9df3-4b5a84be39ad';
const ALL_VIEWER_EXCEPT_HOST = 'b689b0a8-53d0-40ab-baf2-68738e2966ac';

let t: Template;
beforeAll(() => {
  // Skip esbuild bundling in unit tests.
  t = synthStack();
}, 60_000);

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
        `https://${DOMAIN}/callback`,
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
    expect(cfg.Aliases).toEqual([DOMAIN]);
  });

  it('DNS: A + AAAA for the app domain, A for the auth domain after the app record', () => {
    t.hasResourceProperties('AWS::Route53::RecordSet', { Name: `${DOMAIN}.`, Type: 'A' });
    t.hasResourceProperties('AWS::Route53::RecordSet', {
      Name: `${DOMAIN}.`,
      Type: 'AAAA',
    });
    t.hasResourceProperties('AWS::Route53::RecordSet', {
      Name: `${AUTH_DOMAIN}.`,
      Type: 'A',
    });
    const domain = Object.values(t.findResources('AWS::Cognito::UserPoolDomain'))[0]!;
    const appA = Object.entries(t.findResources('AWS::Route53::RecordSet')).find(
      ([, r]) => r.Properties.Name === `${DOMAIN}.` && r.Properties.Type === 'A',
    )![0];
    expect(domain.DependsOn).toContain(appA);
  });

  const SHARING_ROUTES = [
    'GET /api/vaults/{vaultId}/members',
    'POST /api/vaults/{vaultId}/members',
    'PATCH /api/vaults/{vaultId}/members/{memberKey}',
    'DELETE /api/vaults/{vaultId}/members/{memberKey}',
  ];

  const TEAM_ROUTES = [
    'GET /api/team',
    'PATCH /api/team',
    'POST /api/team/invites',
    'DELETE /api/team/members/{memberKey}',
    'GET /api/teams/{teamId}',
    'DELETE /api/teams/{teamId}/membership',
    'GET /api/shared-notes',
    'POST /api/vaults/{vaultId}/shares/team',
    'DELETE /api/vaults/{vaultId}/shares/team',
    'GET /api/vaults/{vaultId}/notes/{noteId}/shares',
    'POST /api/vaults/{vaultId}/notes/{noteId}/shares/team',
    'DELETE /api/vaults/{vaultId}/notes/{noteId}/shares/team',
  ];

  it('every team and note-share route exists behind the JWT authorizer, on the notes API Lambda', () => {
    const routes = Object.values(t.findResources('AWS::ApiGatewayV2::Route'));
    const target = (key: string) =>
      JSON.stringify(routes.find((r) => r.Properties.RouteKey === key)?.Properties.Target);
    const notesTarget = target('POST /api/vaults/{vaultId}/notes');
    for (const RouteKey of TEAM_ROUTES) {
      t.hasResourceProperties('AWS::ApiGatewayV2::Route', { RouteKey, AuthorizationType: 'JWT' });
      expect(target(RouteKey), RouteKey).toBe(notesTarget);
    }
  });

  it('the notes API Lambda has one scoped invoke permission, not one per route', () => {
    const perms = Object.keys(t.findResources('AWS::Lambda::Permission')).filter((id) =>
      id.includes('ApiInt'),
    );
    expect(perms).toEqual([]);
    const scoped = Object.keys(t.findResources('AWS::Lambda::Permission')).filter((id) =>
      /ApiPermissionApiScoped.*ApiFn/.test(id),
    );
    expect(scoped).toHaveLength(1);
  });

  it('every sign-in runs AuthSyncFn (pre token generation)', () => {
    const pool = Object.values(t.findResources('AWS::Cognito::UserPool'))[0]!;
    const arn = JSON.stringify(pool.Properties.LambdaConfig.PreTokenGeneration);
    expect(arn).toContain('AuthSyncFn');
    t.hasResourceProperties('AWS::Lambda::Permission', {
      Principal: 'cognito-idp.amazonaws.com',
      FunctionName: { 'Fn::GetAtt': [Match.stringLikeRegexp('^AuthSyncFn'), 'Arn'] },
    });
  });

  it('every notes API contract route exists behind the JWT authorizer', () => {
    const routeKeys = [
      'POST /api/vaults',
      'PATCH /api/vaults/{vaultId}',
      'GET /api/vaults/{vaultId}/tree',
      'POST /api/vaults/{vaultId}/folders',
      'DELETE /api/vaults/{vaultId}/folders',
      // M12: folder move / rename job
      'POST /api/vaults/{vaultId}/folders/move',
      'POST /api/vaults/{vaultId}/notes',
      'GET /api/vaults/{vaultId}/notes/{noteId}',
      'PUT /api/vaults/{vaultId}/notes/{noteId}',
      'DELETE /api/vaults/{vaultId}/notes/{noteId}',
      'GET /api/vaults/{vaultId}/notes/{noteId}/history',
      'GET /api/vaults/{vaultId}/notes/{noteId}/history/{version}',
      'POST /api/vaults/{vaultId}/notes/{noteId}/restore',
      'GET /api/vaults/{vaultId}/notes/{noteId}/backlinks',
      'GET /api/vaults/{vaultId}/tags',
      // M5 attachments
      'POST /api/vaults/{vaultId}/files',
      'GET /api/vaults/{vaultId}/files',
      'POST /api/vaults/{vaultId}/files/{fileId}/complete',
      'GET /api/vaults/{vaultId}/files/{fileId}/url',
      'DELETE /api/vaults/{vaultId}/files/{fileId}',
      // M11b: move a file to another folder
      'PATCH /api/vaults/{vaultId}/files/{fileId}',
      'GET /api/vaults/{vaultId}/search',
      // M9: pins, trash, tasks, publish, export/import jobs
      'PUT /api/vaults/{vaultId}/pins',
      'GET /api/vaults/{vaultId}/trash',
      'DELETE /api/vaults/{vaultId}/trash',
      'POST /api/vaults/{vaultId}/trash/notes/{noteId}/restore',
      'DELETE /api/vaults/{vaultId}/trash/notes/{noteId}',
      'POST /api/vaults/{vaultId}/trash/files/{fileId}/restore',
      'DELETE /api/vaults/{vaultId}/trash/files/{fileId}',
      'GET /api/vaults/{vaultId}/tasks',
      'POST /api/vaults/{vaultId}/notes/{noteId}/publish',
      'DELETE /api/vaults/{vaultId}/notes/{noteId}/publish',
      'POST /api/vaults/{vaultId}/export',
      'POST /api/vaults/{vaultId}/import',
      'POST /api/vaults/{vaultId}/import/{jobId}/start',
      'GET /api/vaults/{vaultId}/jobs/{jobId}',
      // M10: offline sync
      'POST /api/vaults/{vaultId}/notes-batch',
      // Claude (MCP) connection approval
      'GET /api/mcp/connections',
      'POST /api/mcp/connections/{connectionId}/approve',
      'POST /api/mcp/connections/{connectionId}/revoke',
    ];
    for (const RouteKey of routeKeys) {
      t.hasResourceProperties('AWS::ApiGatewayV2::Route', { RouteKey, AuthorizationType: 'JWT' });
    }
    const all = Object.values(t.findResources('AWS::ApiGatewayV2::Route'));
    // + GET/DELETE /api/me + the two unauthenticated public-link routes (m9-stack.test.ts)
    // + the five MCP routes, which McpFn authorizes itself (mcp-stack.test.ts)
    expect(all).toHaveLength(
      routeKeys.length + SHARING_ROUTES.length + TEAM_ROUTES.length + 2 + 2 + 5,
    );
  });

  it('the MCP connection routes go to the notes API Lambda (web/app tokens only)', () => {
    const routes = Object.values(t.findResources('AWS::ApiGatewayV2::Route'));
    const target = (key: string) =>
      JSON.stringify(routes.find((r) => r.Properties.RouteKey === key)?.Properties.Target);
    const notesTarget = target('POST /api/vaults/{vaultId}/notes');
    for (const RouteKey of [
      'GET /api/mcp/connections',
      'POST /api/mcp/connections/{connectionId}/approve',
      'POST /api/mcp/connections/{connectionId}/revoke',
    ]) {
      expect(target(RouteKey), RouteKey).toBe(notesTarget);
    }
  });

  it('every M7 sharing route exists behind the JWT authorizer, on the notes API Lambda', () => {
    const routes = Object.values(t.findResources('AWS::ApiGatewayV2::Route'));
    const target = (key: string) =>
      JSON.stringify(routes.find((r) => r.Properties.RouteKey === key)?.Properties.Target);
    const notesTarget = target('POST /api/vaults/{vaultId}/notes');
    for (const RouteKey of SHARING_ROUTES) {
      t.hasResourceProperties('AWS::ApiGatewayV2::Route', { RouteKey, AuthorizationType: 'JWT' });
      expect(target(RouteKey)).toBe(notesTarget);
    }
  });

  it('api function gets TABLE_NAME + DATA_BUCKET and read/write on the data bucket', () => {
    const fns = t.findResources('AWS::Lambda::Function', {
      Properties: {
        Environment: {
          Variables: Match.objectLike({
            TABLE_NAME: Match.anyValue(),
            DATA_BUCKET: Match.anyValue(),
          }),
        },
      },
    });
    const [logicalId, fn] = Object.entries(fns).find(([id]) => id.startsWith('ApiFn'))!;
    expect(fn.Properties).toMatchObject({ Runtime: 'nodejs22.x', Architectures: ['arm64'] });
    const role = fn.Properties.Role['Fn::GetAtt'][0];
    const policies = Object.values(t.findResources('AWS::IAM::Policy')).filter((p) =>
      p.Properties.Roles.some((r: { Ref: string }) => r.Ref === role),
    );
    const actions = policies.flatMap((p) =>
      p.Properties.PolicyDocument.Statement.flatMap((s: { Action: string | string[] }) => s.Action),
    );
    expect(actions).toEqual(
      expect.arrayContaining(['s3:GetObject*', 's3:PutObject', 's3:DeleteObject*']),
    );
    expect(actions).toEqual(
      expect.arrayContaining(['dynamodb:UpdateItem', 'dynamodb:Query', 'dynamodb:BatchGetItem']),
    );
    expect(logicalId).toMatch(/^ApiFn/);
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

  it('M5: data bucket CORS lets the app origins POST uploads and GET files', () => {
    t.hasResourceProperties('AWS::S3::Bucket', {
      VersioningConfiguration: { Status: 'Enabled' },
      CorsConfiguration: {
        CorsRules: [
          Match.objectLike({
            AllowedOrigins: [`https://${DOMAIN}`, 'http://localhost:5173'],
            AllowedMethods: Match.arrayEquals(['POST', 'GET']),
            AllowedHeaders: ['*'],
            ExposedHeaders: ['ETag'],
          }),
        ],
      },
    });
  });

  it('M5: api function may Put/Get/Head/Delete objects (and their versions) under vaults/*', () => {
    type Stmt = { Action: string | string[]; Resource: unknown };
    const statements = Object.values(t.findResources('AWS::IAM::Policy')).flatMap(
      (p) => p.Properties.PolicyDocument.Statement as Stmt[],
    );
    const actionsOn = (needle: string) =>
      statements
        .filter((s) => JSON.stringify(s.Resource).includes(needle))
        .flatMap((s) => ([] as string[]).concat(s.Action));
    // HeadObject is authorised by s3:GetObject; presigned URLs carry these same permissions.
    expect(actionsOn('/vaults/*')).toEqual(
      expect.arrayContaining([
        's3:PutObject',
        's3:GetObject',
        's3:DeleteObject',
        's3:DeleteObjectVersion',
      ]),
    );
    expect(statements.flatMap((s) => ([] as string[]).concat(s.Action))).toContain(
      's3:ListBucketVersions',
    );
  });
});
