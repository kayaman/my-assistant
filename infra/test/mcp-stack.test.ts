import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { beforeAll, describe, expect, it } from 'vitest';
import { NotesStack, type Stage } from '../lib/notes-stack';

const synth = (stage: Stage, apple = false) => {
  const app = new App({ context: { 'aws:cdk:bundling-stacks': [] } });
  const domain = stage === 'prod' ? 'notes.magj.dev' : 'dev.notes.magj.dev';
  const stack = new NotesStack(app, `Notes-test-${stage}`, {
    env: { account: '111111111111', region: 'us-east-1' },
    stage,
    domain,
    authDomain: `auth.${domain}`,
    zoneName: 'magj.dev',
    apple,
  });
  return Template.fromStack(stack);
};

let t: Template;
beforeAll(() => {
  t = synth('dev');
}, 60_000); // synth is slow when the test files run in parallel

// biome-ignore lint/suspicious/noExplicitAny: synthesized CloudFormation JSON
type Res = { Properties: Record<string, any>; DependsOn?: string[] };
type Stmt = { Action: string | string[]; Resource: unknown; Effect: string };

const DOMAIN = 'dev.notes.magj.dev';
const RESOURCE = `https://${DOMAIN}/mcp`;
const SCOPE = `${RESOURCE}/notes`;
const MCP_ROUTES = [
  'POST /mcp',
  'GET /mcp',
  'DELETE /mcp',
  'GET /.well-known/oauth-protected-resource',
  'GET /.well-known/oauth-protected-resource/mcp',
];
const CACHING_DISABLED = '4135ea2d-6df8-44a3-9df3-4b5a84be39ad';

const byLogicalId = (tpl: Template, type: string, prefix: string): [string, Res] => {
  const hit = Object.entries(tpl.findResources(type)).find(([id]) => id.startsWith(prefix));
  if (!hit) throw new Error(`no ${type} ${prefix}*`);
  return hit as [string, Res];
};
const mcpClient = (tpl: Template = t) =>
  byLogicalId(tpl, 'AWS::Cognito::UserPoolClient', 'UsersMcpClient');
const resourceServer = (tpl: Template = t) =>
  byLogicalId(tpl, 'AWS::Cognito::UserPoolResourceServer', '');
/** A scope string, with `{Ref: <resource server>}` resolved to its identifier. */
function scopeName(tpl: Template, s: unknown): string {
  if (typeof s === 'string') return s;
  const parts = (s as { 'Fn::Join': [string, unknown[]] })['Fn::Join'][1];
  const [rsId, rs] = resourceServer(tpl);
  return parts
    .map((p) =>
      typeof p === 'string'
        ? p
        : (p as { Ref?: string }).Ref === rsId
          ? rs.Properties.Identifier
          : JSON.stringify(p),
    )
    .join('');
}
function statementsOf(prefix: string): Stmt[] {
  const [, fn] = byLogicalId(t, 'AWS::Lambda::Function', prefix);
  const role = fn.Properties.Role['Fn::GetAtt'][0];
  return Object.values(t.findResources('AWS::IAM::Policy'))
    .filter((p) => p.Properties.Roles.some((r: { Ref: string }) => r.Ref === role))
    .flatMap((p) => p.Properties.PolicyDocument.Statement) as Stmt[];
}
const actionsOf = (prefix: string) => statementsOf(prefix).flatMap((s) => [s.Action].flat());
/** Actions granted to `prefix` on resources whose JSON contains `needle`. */
const actionsOn = (prefix: string, needle: string) =>
  statementsOf(prefix)
    .filter((s) => JSON.stringify(s.Resource).includes(needle))
    .flatMap((s) => [s.Action].flat());
const routes = () => Object.values(t.findResources('AWS::ApiGatewayV2::Route')) as Res[];

describe('MCP auth (Cognito)', () => {
  it('a resource server https://<domain>/mcp with the scope "notes"', () => {
    const [, rs] = resourceServer();
    expect(rs.Properties.Identifier).toBe(RESOURCE);
    expect(rs.Properties.Scopes).toEqual([
      expect.objectContaining({ ScopeName: 'notes', ScopeDescription: expect.any(String) }),
    ]);
    expect(JSON.stringify(rs.Properties.UserPoolId)).toContain('Users');
  });

  it('the prod stage uses its own domain', () => {
    const prod = synth('prod');
    expect(resourceServer(prod)[1].Properties.Identifier).toBe('https://notes.magj.dev/mcp');
    const scopes = mcpClient(prod)[1].Properties.AllowedOAuthScopes.map((s: unknown) =>
      scopeName(prod, s),
    );
    expect(scopes).toContain('https://notes.magj.dev/mcp/notes');
  }, 60_000);

  // McpFn only uses sub: email/profile would just widen what an MCP token carries.
  it('McpClient: public, code grant only, openid + the MCP scope (no email/profile)', () => {
    const [, c] = mcpClient();
    const p = c.Properties;
    expect(p.GenerateSecret).toBe(false);
    expect(p.AllowedOAuthFlows).toEqual(['code']);
    expect(p.AllowedOAuthFlowsUserPoolClient).toBe(true);
    expect(p.AllowedOAuthScopes.map((s: unknown) => scopeName(t, s)).sort()).toEqual(
      ['openid', SCOPE].sort(),
    );
  });

  it('McpClient: Claude web/mobile and Claude Code (port 33418) callbacks, no logout URLs', () => {
    const p = mcpClient()[1].Properties;
    expect(p.CallbackURLs).toEqual([
      'https://claude.ai/api/mcp/auth_callback',
      'https://claude.com/api/mcp/auth_callback',
      'http://localhost:33418/callback',
      'http://127.0.0.1:33418/callback',
    ]);
    expect(p.LogoutURLs ?? []).toEqual([]);
  });

  it('McpClient: 1 h access, 30 d refresh, revocation on, no user existence errors', () => {
    const p = mcpClient()[1].Properties;
    expect(p.AccessTokenValidity).toBe(60);
    expect(p.TokenValidityUnits.AccessToken).toBe('minutes');
    expect(p.RefreshTokenValidity).toBe(30 * 24 * 60);
    expect(p.TokenValidityUnits.RefreshToken).toBe('minutes');
    expect(p.EnableTokenRevocation).toBe(true);
    expect(p.PreventUserExistenceErrors).toBe('ENABLED');
  });

  it('McpClient: Google only by default, created after the provider', () => {
    const [, c] = mcpClient();
    expect(c.Properties.SupportedIdentityProviders).toEqual(['Google']);
    const [googleId] = byLogicalId(t, 'AWS::Cognito::UserPoolIdentityProvider', 'Google');
    expect(c.DependsOn).toEqual(expect.arrayContaining([googleId]));
  });

  it('McpClient: Google and Apple when Apple is on', () => {
    const on = synth('dev', true);
    const [, c] = mcpClient(on);
    expect(c.Properties.SupportedIdentityProviders).toEqual(['Google', 'SignInWithApple']);
    const [appleId] = byLogicalId(on, 'AWS::Cognito::UserPoolIdentityProvider', 'Apple');
    expect(c.DependsOn).toEqual(expect.arrayContaining([appleId]));
  }, 60_000);

  it('the API JWT authorizer still only accepts the web client (not McpClient)', () => {
    const [mcpId] = mcpClient();
    const authz = Object.values(t.findResources('AWS::ApiGatewayV2::Authorizer'));
    expect(authz).toHaveLength(1);
    expect(JSON.stringify(authz[0]!.Properties.JwtConfiguration.Audience)).not.toContain(mcpId);
  });

  it('outputs McpClientId and McpUrl', () => {
    const outs = t.findOutputs('*');
    expect(outs.McpClientId?.Value).toEqual({ Ref: mcpClient()[0] });
    expect(outs.McpUrl?.Value).toBe(RESOURCE);
  });
});

describe('McpFn', () => {
  it('Node 22 arm64, 512 MB, 29 s', () => {
    const [, fn] = byLogicalId(t, 'AWS::Lambda::Function', 'McpFn');
    expect(fn.Properties.Runtime).toBe('nodejs22.x');
    expect(fn.Properties.Architectures).toEqual(['arm64']);
    expect(fn.Properties.MemorySize).toBe(512);
    expect(fn.Properties.Timeout).toBe(29);
  });

  it('has a reserved concurrency, so MCP traffic cannot starve ApiFn (like the job functions)', () => {
    const [, fn] = byLogicalId(t, 'AWS::Lambda::Function', 'McpFn');
    expect(fn.Properties.ReservedConcurrentExecutions).toBe(10);
  });

  it('env: the data env of ApiFn plus the pool, MCP client, scope and resource', () => {
    const vars = byLogicalId(t, 'AWS::Lambda::Function', 'McpFn')[1].Properties.Environment
      .Variables;
    const api = byLogicalId(t, 'AWS::Lambda::Function', 'ApiFn')[1].Properties.Environment
      .Variables;
    for (const k of [
      'TABLE_NAME',
      'DATA_BUCKET',
      'INDEX_QUEUE_URL',
      'PUBLIC_BASE_URL',
      'NODE_OPTIONS',
    ]) {
      expect(vars[k], k).toEqual(api[k]);
    }
    expect(JSON.stringify(vars.USER_POOL_ID)).toContain('Users');
    expect(vars.MCP_CLIENT_ID).toEqual({ Ref: mcpClient()[0] });
    expect(vars.MCP_SCOPE).toBe(SCOPE);
    expect(vars.MCP_RESOURCE).toBe(RESOURCE);
    // No delete/trash/export/import through MCP: none of their wiring.
    for (const k of ['PURGE_QUEUE_URL', 'EXPORT_FUNCTION_NAME', 'IMPORT_FUNCTION_NAME']) {
      expect(vars[k], k).toBeUndefined();
    }
  });

  it('table read/write', () => {
    const actions = actionsOf('McpFn');
    for (const a of [
      'dynamodb:GetItem',
      'dynamodb:BatchGetItem',
      'dynamodb:Query',
      'dynamodb:PutItem',
      'dynamodb:UpdateItem',
      'dynamodb:ConditionCheckItem',
    ]) {
      expect(actions, a).toContain(a);
    }
  });

  it('S3: reads (and versions) under vaults/*, writes only note bodies, deletes nothing current', () => {
    const read = actionsOn('McpFn', 'vaults/*');
    expect(read).toEqual(expect.arrayContaining(['s3:GetObject', 's3:GetObjectVersion']));
    const notes = actionsOn('McpFn', 'vaults/*/notes/*');
    expect(notes).toContain('s3:PutObject');
    // Only drops the orphan version of a save that did not commit (repo/notes.ts dropVersion).
    expect(notes).toContain('s3:DeleteObjectVersion');
    const s3 = actionsOf('McpFn').filter((a) => a.startsWith('s3:'));
    expect(s3.filter((a) => a.includes('*'))).toEqual([]);
    expect(s3).not.toContain('s3:DeleteObject');
    expect(s3).not.toContain('s3:ListBucketVersions');
    for (const s of statementsOf('McpFn')) {
      const actions = [s.Action].flat();
      if (actions.includes('s3:PutObject') || actions.includes('s3:DeleteObjectVersion')) {
        expect(JSON.stringify(s.Resource)).toContain('/vaults/*/notes/*');
      }
    }
  });

  it('may enqueue index work and start folder moves, nothing else (no Cognito admin, no purges)', () => {
    const [queueId] = byLogicalId(t, 'AWS::SQS::Queue', 'IndexQueue');
    expect(actionsOn('McpFn', queueId)).toContain('sqs:SendMessage');
    const [purgeId] = byLogicalId(t, 'AWS::SQS::Queue', 'PurgeQueue');
    expect(actionsOn('McpFn', purgeId)).toEqual([]);
    const actions = actionsOf('McpFn');
    // M12 move_folder: invoking MoveFn is the only Lambda permission (m12-stack.test.ts).
    const [moveId] = byLogicalId(t, 'AWS::Lambda::Function', 'MoveFn');
    for (const s of statementsOf('McpFn').filter((x) =>
      [x.Action].flat().some((a) => a.startsWith('lambda:')),
    )) {
      expect([s.Action].flat()).toEqual(['lambda:InvokeFunction']);
      expect(JSON.stringify(s.Resource)).toContain(moveId);
    }
    expect(actions.some((a) => a.startsWith('cognito-idp:'))).toBe(false);
  });
});

describe('MCP routes', () => {
  it('exactly these MCP routes go to McpFn, with no authorizer', () => {
    const [mcpFnId] = byLogicalId(t, 'AWS::Lambda::Function', 'McpFn');
    const integrations = t.findResources('AWS::ApiGatewayV2::Integration');
    const toMcp = routes().filter((r) => {
      const integrationId = r.Properties.Target['Fn::Join'][1][1].Ref;
      return JSON.stringify(integrations[integrationId]!.Properties.IntegrationUri).includes(
        mcpFnId,
      );
    });
    expect(toMcp.map((r) => r.Properties.RouteKey).sort()).toEqual([...MCP_ROUTES].sort());
    for (const r of toMcp) {
      expect(r.Properties.AuthorizationType ?? 'NONE', r.Properties.RouteKey).toBe('NONE');
      expect(r.Properties.AuthorizerId, r.Properties.RouteKey).toBeUndefined();
    }
  });

  // A route's throttle is one stage-wide bucket shared by every caller: 10/20 let a single
  // anonymous client lock everyone out.
  it('are throttled at 50 rps, burst 100, after the routes exist', () => {
    const [, stage] = byLogicalId(t, 'AWS::ApiGatewayV2::Stage', 'ApiDefaultStage');
    for (const key of MCP_ROUTES) {
      expect(stage.Properties.RouteSettings[key], key).toEqual({
        ThrottlingRateLimit: 50,
        ThrottlingBurstLimit: 100,
      });
    }
    const ids = Object.entries(t.findResources('AWS::ApiGatewayV2::Route'))
      .filter(([, r]) => MCP_ROUTES.includes(r.Properties.RouteKey))
      .map(([id]) => id);
    expect(ids).toHaveLength(MCP_ROUTES.length);
    expect(stage.DependsOn).toEqual(expect.arrayContaining(ids));
  });

  it('the public-link throttling is unchanged', () => {
    const [, stage] = byLogicalId(t, 'AWS::ApiGatewayV2::Stage', 'ApiDefaultStage');
    expect(stage.Properties.RouteSettings['GET /api/public/{token}']).toEqual({
      ThrottlingRateLimit: 20,
      ThrottlingBurstLimit: 40,
    });
  });
});

describe('CloudFront', () => {
  const behaviors = () => {
    const dist = Object.values(t.findResources('AWS::CloudFront::Distribution'))[0]!;
    return dist.Properties.DistributionConfig.CacheBehaviors as Record<string, unknown>[];
  };
  const behavior = (pattern: string) => behaviors().find((b) => b.PathPattern === pattern);

  it('/mcp and /.well-known/oauth-protected-resource* go to the API origin like /api/*', () => {
    const api = behavior('/api/*')!;
    for (const pattern of ['/mcp', '/.well-known/oauth-protected-resource*']) {
      const b = behavior(pattern);
      expect(b, pattern).toBeDefined();
      expect(b!.TargetOriginId, pattern).toBe(api.TargetOriginId);
      expect(b!.CachePolicyId, pattern).toBe(CACHING_DISABLED);
      expect(b!.OriginRequestPolicyId, pattern).toBe(api.OriginRequestPolicyId);
      expect(b!.AllowedMethods, pattern).toEqual(api.AllowedMethods);
      expect(b!.ViewerProtocolPolicy, pattern).toBe('https-only');
      // The SPA rewrite lives on the default behavior only; these must not get it.
      expect(b!.FunctionAssociations, pattern).toBeUndefined();
    }
  });
});
