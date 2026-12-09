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

const routes = () => Object.values(t.findResources('AWS::ApiGatewayV2::Route')) as Res[];
const route = (key: string) => routes().find((r) => r.Properties.RouteKey === key);

const v = '/api/vaults/{vaultId}';

describe('M11b: attachments in folders', () => {
  it('routes PATCH files/{fileId} (move) to the notes API Lambda behind the JWT authorizer', () => {
    const move = route(`PATCH ${v}/files/{fileId}`);
    const del = route(`DELETE ${v}/files/{fileId}`);
    expect(move).toBeDefined();
    expect(move?.Properties.AuthorizationType).toBe('JWT');
    expect(move?.Properties.AuthorizerId).toEqual(del?.Properties.AuthorizerId);
    expect(JSON.stringify(move?.Properties.Target)).toBe(JSON.stringify(del?.Properties.Target));
  });
});
