import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { beforeAll, describe, expect, it } from 'vitest';
import { NotesStack } from '../lib/notes-stack';

function synth() {
  const app = new App({ context: { 'aws:cdk:bundling-stacks': [] } });
  const stack = new NotesStack(app, 'Notes-test', {
    env: { account: '111111111111', region: 'us-east-1' },
    stage: 'dev',
    domain: 'dev.notes.magj.dev',
    authDomain: 'auth.dev.notes.magj.dev',
    zoneName: 'magj.dev',
  });
  return Template.fromStack(stack);
}

// biome-ignore lint/suspicious/noExplicitAny: synthesized CloudFormation JSON
type Res = { Properties: Record<string, any>; DependsOn?: string[] };
type Stmt = { Action: string | string[]; Resource: unknown; Effect: string };

let t: Template;
beforeAll(() => {
  t = synth();
});

const byLogicalId = (tpl: Template, type: string, prefix: string): [string, Res] => {
  const hit = Object.entries(tpl.findResources(type)).find(([id]) => id.startsWith(prefix));
  if (!hit) throw new Error(`no ${type} ${prefix}*`);
  return hit as [string, Res];
};

function statementsOf(prefix: string): Stmt[] {
  const [, fn] = byLogicalId(t, 'AWS::Lambda::Function', prefix);
  const role = fn.Properties.Role['Fn::GetAtt'][0];
  return Object.values(t.findResources('AWS::IAM::Policy'))
    .filter((p) => p.Properties.Roles.some((r: { Ref: string }) => r.Ref === role))
    .flatMap((p) => p.Properties.PolicyDocument.Statement) as Stmt[];
}
const actionsOf = (prefix: string) => statementsOf(prefix).flatMap((s) => [s.Action].flat());

describe('account deletion infra', () => {
  it('table: TTL on expiresAt (tombstones expire)', () => {
    t.hasResourceProperties('AWS::DynamoDB::Table', {
      TimeToLiveSpecification: { AttributeName: 'expiresAt', Enabled: true },
    });
  });

  it('DELETE /api/me is routed to MeFn behind the JWT authorizer', () => {
    const routes = Object.values(t.findResources('AWS::ApiGatewayV2::Route'));
    const target = (key: string) =>
      JSON.stringify(routes.find((r) => r.Properties.RouteKey === key)?.Properties.Target);
    t.hasResourceProperties('AWS::ApiGatewayV2::Route', {
      RouteKey: 'DELETE /api/me',
      AuthorizationType: 'JWT',
    });
    expect(target('DELETE /api/me')).toBe(target('GET /api/me'));
  });

  it('MeFn may AdminDeleteUser + AdminUserGlobalSignOut on this pool only, and invoke PurgeFn', () => {
    const [poolId] = byLogicalId(t, 'AWS::Cognito::UserPool', 'Users');
    const cognito = statementsOf('MeFn').filter((s) =>
      [s.Action].flat().some((a) => a.startsWith('cognito-idp:')),
    );
    const deleting = cognito.filter((s) =>
      [s.Action].flat().some((a) => a === 'cognito-idp:AdminDeleteUser'),
    );
    expect(deleting).toHaveLength(1);
    expect([deleting[0]!.Action].flat().sort()).toEqual([
      'cognito-idp:AdminDeleteUser',
      'cognito-idp:AdminUserGlobalSignOut',
    ]);
    expect(deleting[0]!.Resource).toEqual({ 'Fn::GetAtt': [poolId, 'Arn'] });
    // No other function can delete users.
    for (const fn of ['ApiFn', 'IndexerFn', 'PurgeFn']) {
      expect(actionsOf(fn).filter((a) => a.startsWith('cognito-idp:'))).toEqual([]);
    }
    const [purgeId] = byLogicalId(t, 'AWS::Lambda::Function', 'PurgeFn');
    const invoke = statementsOf('MeFn').find((s) =>
      [s.Action].flat().includes('lambda:InvokeFunction'),
    );
    expect(JSON.stringify(invoke?.Resource)).toContain(purgeId);
  });

  it('MeFn knows the purge function and has time for a large account', () => {
    const [purgeId] = byLogicalId(t, 'AWS::Lambda::Function', 'PurgeFn');
    const [, me] = byLogicalId(t, 'AWS::Lambda::Function', 'MeFn');
    expect(me.Properties.Environment.Variables.PURGE_FUNCTION_NAME).toEqual({ Ref: purgeId });
    expect(me.Properties.Timeout).toBe(29);
  });

  it('PurgeFn: 15 min, table + bucket env, deletes versions under vaults/* only', () => {
    const [, fn] = byLogicalId(t, 'AWS::Lambda::Function', 'PurgeFn');
    expect(fn.Properties).toMatchObject({
      Runtime: 'nodejs22.x',
      Architectures: ['arm64'],
      Timeout: 900,
    });
    expect(Object.keys(fn.Properties.Environment.Variables)).toEqual(
      expect.arrayContaining(['TABLE_NAME', 'DATA_BUCKET']),
    );
    const actions = actionsOf('PurgeFn');
    expect(actions).toEqual(
      expect.arrayContaining(['dynamodb:Query', 'dynamodb:BatchWriteItem', 'dynamodb:DeleteItem']),
    );
    const del = statementsOf('PurgeFn').find((s) =>
      [s.Action].flat().includes('s3:DeleteObjectVersion'),
    );
    expect(JSON.stringify(del?.Resource)).toContain('/vaults/*');
    const list = statementsOf('PurgeFn').find((s) =>
      [s.Action].flat().includes('s3:ListBucketVersions'),
    );
    expect(list).toBeDefined();
    expect(JSON.stringify(list?.Resource)).not.toContain('/*');
  });

  it('PurgeFn async config: retries, then an on-failure queue', () => {
    const [purgeId] = byLogicalId(t, 'AWS::Lambda::Function', 'PurgeFn');
    const [qId] = byLogicalId(t, 'AWS::SQS::Queue', 'PurgeFailures');
    t.hasResourceProperties('AWS::Lambda::EventInvokeConfig', {
      FunctionName: { Ref: purgeId },
      MaximumRetryAttempts: 2,
      DestinationConfig: {
        OnFailure: { Destination: { 'Fn::GetAtt': [qId, 'Arn'] } },
      },
    });
    t.hasResourceProperties('AWS::SQS::Queue', { MessageRetentionPeriod: 1209600 });
  });

  it('PurgeFn may re-invoke itself (continuation) through a resource policy', () => {
    const [purgeId, fn] = byLogicalId(t, 'AWS::Lambda::Function', 'PurgeFn');
    const role = fn.Properties.Role['Fn::GetAtt'][0];
    t.hasResourceProperties('AWS::Lambda::Permission', {
      Action: 'lambda:InvokeFunction',
      FunctionName: { 'Fn::GetAtt': [purgeId, 'Arn'] },
      Principal: { 'Fn::GetAtt': [role, 'Arn'] },
    });
  });
});
