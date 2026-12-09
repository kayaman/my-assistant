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

  // 200 MiB attachments (MAX_FILE_BYTES): uploads go straight to S3 (presigned POST, 5 GB
  // limit), export and import stream every file through lib-storage multipart uploads
  // (5 MiB parts, 2 in flight), so no worker ever holds a whole file in memory or on disk.
  // Only the import zip (MAX_IMPORT_BYTES, 500 MiB) is copied to /tmp.
  it('job workers keep room for 200 MiB files: 1 GB memory, ImportFn /tmp above 500 MiB', () => {
    const fns = Object.entries(t.findResources('AWS::Lambda::Function')) as [string, Res][];
    const fn = (prefix: string) => fns.find(([id]) => id.startsWith(prefix))?.[1];
    for (const id of ['ExportFn', 'ImportFn']) {
      expect(fn(id)?.Properties.MemorySize, id).toBeGreaterThanOrEqual(1024);
      expect(fn(id)?.Properties.Timeout, id).toBe(900);
    }
    expect(fn('ImportFn')?.Properties.EphemeralStorage.Size).toBeGreaterThan(500);
  });
});
