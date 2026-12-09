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
type Stmt = { Action: string | string[]; Resource: unknown };

const routes = () => Object.values(t.findResources('AWS::ApiGatewayV2::Route')) as Res[];
const route = (key: string) => routes().find((r) => r.Properties.RouteKey === key);

function apiFnActions(): string[] {
  const [, fn] = Object.entries(t.findResources('AWS::Lambda::Function')).find(([id]) =>
    id.startsWith('ApiFn'),
  ) as [string, Res];
  const role = fn.Properties.Role['Fn::GetAtt'][0];
  return (Object.values(t.findResources('AWS::IAM::Policy')) as Res[])
    .filter((p) => p.Properties.Roles.some((r: { Ref: string }) => r.Ref === role))
    .flatMap((p) => p.Properties.PolicyDocument.Statement as Stmt[])
    .flatMap((s) => [s.Action].flat());
}

const v = '/api/vaults/{vaultId}';

describe('M10: offline sync', () => {
  it('routes POST notes-batch to the notes API Lambda behind the JWT authorizer', () => {
    const batch = route(`POST ${v}/notes-batch`);
    const tree = route(`GET ${v}/tree`);
    expect(batch).toBeDefined();
    expect(batch?.Properties.AuthorizationType).toBe('JWT');
    expect(batch?.Properties.AuthorizerId).toEqual(tree?.Properties.AuthorizerId);
    expect(JSON.stringify(batch?.Properties.Target)).toBe(JSON.stringify(tree?.Properties.Target));
  });

  it('lets ApiFn BatchGetItem the table and read pinned S3 object versions', () => {
    const actions = apiFnActions();
    expect(actions).toContain('dynamodb:BatchGetItem');
    expect(actions.some((a) => a === 's3:GetObject*' || a === 's3:GetObjectVersion')).toBe(true);
  });
});
