import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { beforeAll, describe, expect, it } from 'vitest';
import { NotesStack } from '../lib/notes-stack';

let t: Template;
beforeAll(() => {
  const app = new App({ context: { 'aws:cdk:bundling-stacks': [] } });
  const stack = new NotesStack(app, 'Notes-test', {
    env: { account: '111111111111', region: 'us-east-1' },
    stage: 'dev',
    domain: 'dev.notes.magj.dev',
    authDomain: 'auth.dev.notes.magj.dev',
    zoneName: 'magj.dev',
  });
  t = Template.fromStack(stack);
}, 60_000); // synth is slow when the test files run in parallel

// biome-ignore lint/suspicious/noExplicitAny: synthesized CloudFormation JSON
type Res = { Properties: Record<string, any> };
type Stmt = { Action: string | string[]; Resource: unknown; Effect: string };

const byLogicalId = (type: string, prefix: string): [string, Res] => {
  const hit = Object.entries(t.findResources(type)).find(([id]) => id.startsWith(prefix));
  if (!hit) throw new Error(`no ${type} ${prefix}*`);
  return hit as [string, Res];
};
function statementsOf(prefix: string): Stmt[] {
  const [, fn] = byLogicalId('AWS::Lambda::Function', prefix);
  const role = fn.Properties.Role['Fn::GetAtt'][0];
  return Object.values(t.findResources('AWS::IAM::Policy'))
    .filter((p) => p.Properties.Roles.some((r: { Ref: string }) => r.Ref === role))
    .flatMap((p) => p.Properties.PolicyDocument.Statement) as Stmt[];
}
const actionsOf = (prefix: string) => statementsOf(prefix).flatMap((s) => [s.Action].flat());
const actionsOn = (prefix: string, needle: string) =>
  statementsOf(prefix)
    .filter((s) => JSON.stringify(s.Resource).includes(needle))
    .flatMap((s) => [s.Action].flat());
const env = (prefix: string) =>
  byLogicalId('AWS::Lambda::Function', prefix)[1].Properties.Environment.Variables as Record<
    string,
    unknown
  >;
const invokeTargets = (prefix: string) =>
  JSON.stringify(
    statementsOf(prefix)
      .filter((s) => [s.Action].flat().includes('lambda:InvokeFunction'))
      .map((s) => s.Resource),
  );

const v = '/api/vaults/{vaultId}';

describe('M12: folder move', () => {
  it('routes POST folders/move to the notes API Lambda behind the JWT authorizer', () => {
    const routes = Object.values(t.findResources('AWS::ApiGatewayV2::Route')) as Res[];
    const route = (key: string) => routes.find((r) => r.Properties.RouteKey === key);
    const move = route(`POST ${v}/folders/move`);
    const exp = route(`POST ${v}/export`);
    expect(move?.Properties.AuthorizationType).toBe('JWT');
    expect(move?.Properties.AuthorizerId).toEqual(exp?.Properties.AuthorizerId);
    expect(JSON.stringify(move?.Properties.Target)).toBe(JSON.stringify(exp?.Properties.Target));
  });

  it('MoveFn: a job worker like ExportFn/ImportFn (15 min, no async retries, bounded)', () => {
    const [id, fn] = byLogicalId('AWS::Lambda::Function', 'MoveFn');
    expect(fn.Properties).toMatchObject({
      Runtime: 'nodejs22.x',
      Architectures: ['arm64'],
      Timeout: 900,
      ReservedConcurrentExecutions: 2,
    });
    t.hasResourceProperties('AWS::Lambda::EventInvokeConfig', {
      FunctionName: { Ref: id },
      MaximumRetryAttempts: 0,
    });
    const [qId] = byLogicalId('AWS::SQS::Queue', 'IndexQueue');
    expect(env('MoveFn')).toMatchObject({ INDEX_QUEUE_URL: { Ref: qId } });
    expect(Object.keys(env('MoveFn'))).toEqual(
      expect.arrayContaining(['TABLE_NAME', 'DATA_BUCKET']),
    );
  });

  it('MoveFn: table read/write, enqueues indexing and relinks', () => {
    expect(actionsOf('MoveFn')).toEqual(
      expect.arrayContaining([
        'dynamodb:Query',
        'dynamodb:GetItem',
        'dynamodb:BatchGetItem',
        'dynamodb:UpdateItem',
        'dynamodb:DeleteItem',
        'sqs:SendMessage',
      ]),
    );
  });

  it('MoveFn: reads vault objects, writes only note bodies, deletes nothing current', () => {
    expect(actionsOn('MoveFn', '/vaults/*')).toEqual(
      expect.arrayContaining(['s3:GetObject', 's3:GetObjectVersion']),
    );
    expect(actionsOn('MoveFn', '/vaults/*/notes/*')).toEqual(
      expect.arrayContaining(['s3:PutObject', 's3:DeleteObjectVersion']),
    );
    const s3 = statementsOf('MoveFn').filter((s) =>
      [s.Action].flat().some((a) => a.startsWith('s3:')),
    );
    for (const s of s3) {
      const writes = [s.Action].flat().some((a) => /^s3:(Put|Delete)/.test(a));
      if (writes) expect(JSON.stringify(s.Resource)).toContain('/vaults/*/notes/*');
      expect([s.Action].flat()).not.toContain('s3:DeleteObject');
    }
  });

  it('ApiFn and McpFn know MoveFn by name and may invoke it; McpFn no other job', () => {
    const [moveId] = byLogicalId('AWS::Lambda::Function', 'MoveFn');
    const [exportId] = byLogicalId('AWS::Lambda::Function', 'ExportFn');
    const [importId] = byLogicalId('AWS::Lambda::Function', 'ImportFn');
    for (const fn of ['ApiFn', 'McpFn']) {
      expect(env(fn).MOVE_FUNCTION_NAME, fn).toEqual({ Ref: moveId });
      expect(invokeTargets(fn), fn).toContain(moveId);
    }
    expect(invokeTargets('McpFn')).not.toContain(exportId);
    expect(invokeTargets('McpFn')).not.toContain(importId);
  });
});
