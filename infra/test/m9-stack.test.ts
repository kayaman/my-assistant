import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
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
type Res = { Properties: Record<string, any>; DependsOn?: string[] };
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
/** Actions granted to `prefix` on resources whose JSON contains `needle`. */
const actionsOn = (prefix: string, needle: string) =>
  statementsOf(prefix)
    .filter((s) => JSON.stringify(s.Resource).includes(needle))
    .flatMap((s) => [s.Action].flat());
const routes = () => Object.values(t.findResources('AWS::ApiGatewayV2::Route')) as Res[];
const route = (key: string) => routes().find((r) => r.Properties.RouteKey === key);
const target = (key: string) => JSON.stringify(route(key)?.Properties.Target);
const env = (prefix: string) =>
  byLogicalId('AWS::Lambda::Function', prefix)[1].Properties.Environment.Variables;

const v = '/api/vaults/{vaultId}';
const M9_ROUTES = [
  `PUT ${v}/pins`,
  `GET ${v}/trash`,
  `DELETE ${v}/trash`,
  `POST ${v}/trash/notes/{noteId}/restore`,
  `DELETE ${v}/trash/notes/{noteId}`,
  `POST ${v}/trash/files/{fileId}/restore`,
  `DELETE ${v}/trash/files/{fileId}`,
  `GET ${v}/tasks`,
  `POST ${v}/notes/{noteId}/publish`,
  `DELETE ${v}/notes/{noteId}/publish`,
  `POST ${v}/export`,
  `POST ${v}/import`,
  `POST ${v}/import/{jobId}/start`,
  `GET ${v}/jobs/{jobId}`,
];
const PUBLIC_ROUTES = ['GET /api/public/{token}', 'GET /api/public/{token}/files/{name}'];
const MCP_ROUTES = [
  'POST /mcp',
  'GET /mcp',
  'DELETE /mcp',
  'GET /.well-known/oauth-protected-resource',
  'GET /.well-known/oauth-protected-resource/mcp',
];

describe('M9 routes', () => {
  it('every new vault route is on the notes API Lambda behind the JWT authorizer', () => {
    const notes = target(`POST ${v}/notes`);
    for (const key of [...M9_ROUTES, `PATCH ${v}`]) {
      expect(route(key), key).toBeDefined();
      expect(route(key)!.Properties.AuthorizationType, key).toBe('JWT');
      expect(target(key), key).toBe(notes);
    }
  });

  it('the public routes have NO authorizer and go to PublicFn; every non-MCP route keeps JWT', () => {
    const [publicId] = byLogicalId('AWS::Lambda::Function', 'PublicFn');
    for (const key of PUBLIC_ROUTES) {
      const r = route(key);
      expect(r, key).toBeDefined();
      expect(r!.Properties.AuthorizationType ?? 'NONE').toBe('NONE');
      expect(r!.Properties.AuthorizerId).toBeUndefined();
      const integrationId = r!.Properties.Target['Fn::Join'][1][1].Ref;
      const integration = t.findResources('AWS::ApiGatewayV2::Integration')[integrationId]!;
      expect(JSON.stringify(integration.Properties.IntegrationUri)).toContain(publicId);
    }
    // The MCP routes validate their own tokens (McpFn, see mcp-stack.test.ts).
    const others = routes().filter(
      (r) =>
        !PUBLIC_ROUTES.includes(r.Properties.RouteKey) &&
        !MCP_ROUTES.includes(r.Properties.RouteKey),
    );
    expect(others.length).toBeGreaterThan(30);
    for (const r of others) {
      expect(r.Properties.AuthorizationType, r.Properties.RouteKey).toBe('JWT');
      expect(r.Properties.AuthorizerId, r.Properties.RouteKey).toBeDefined();
    }
  });

  it('the public routes are throttled on the stage, after the routes exist', () => {
    const [stageId, stage] = byLogicalId('AWS::ApiGatewayV2::Stage', 'ApiDefaultStage');
    expect(stageId).toBeDefined();
    for (const key of PUBLIC_ROUTES) {
      expect(stage.Properties.RouteSettings[key]).toEqual({
        ThrottlingRateLimit: 20,
        ThrottlingBurstLimit: 40,
      });
    }
    const publicRouteIds = Object.entries(t.findResources('AWS::ApiGatewayV2::Route'))
      .filter(([, r]) => PUBLIC_ROUTES.includes(r.Properties.RouteKey))
      .map(([id]) => id);
    expect(stage.DependsOn).toEqual(expect.arrayContaining(publicRouteIds));
  });
});

describe('PublicFn', () => {
  it('arm64, 256 MB, 10 s, table + bucket env', () => {
    const [, fn] = byLogicalId('AWS::Lambda::Function', 'PublicFn');
    expect(fn.Properties).toMatchObject({
      Runtime: 'nodejs22.x',
      Architectures: ['arm64'],
      MemorySize: 256,
      Timeout: 10,
    });
    expect(Object.keys(env('PublicFn'))).toEqual(
      expect.arrayContaining(['TABLE_NAME', 'DATA_BUCKET', 'PUBLIC_BASE_URL']),
    );
  });

  it('read-only: table reads and S3 GetObject(+Version) on vaults/* only', () => {
    const actions = actionsOf('PublicFn');
    expect(actions).toEqual(expect.arrayContaining(['dynamodb:GetItem', 'dynamodb:Query']));
    for (const a of actions) {
      expect(a).not.toMatch(/^dynamodb:(Put|Update|Delete|BatchWrite)/);
      expect(a).not.toMatch(/^s3:(Put|Delete)/);
    }
    expect(actionsOn('PublicFn', '/vaults/*')).toEqual(
      expect.arrayContaining(['s3:GetObject', 's3:GetObjectVersion']),
    );
    const s3Stmts = statementsOf('PublicFn').filter((s) =>
      [s.Action].flat().some((a) => a.startsWith('s3:')),
    );
    for (const s of s3Stmts) expect(JSON.stringify(s.Resource)).toContain('/vaults/*');
  });
});

describe('ApiFn (M9)', () => {
  it('knows the public base URL and the job functions, and may invoke them', () => {
    const e = env('ApiFn');
    expect(e.PUBLIC_BASE_URL).toBe('https://dev.notes.magj.dev');
    const [exportId] = byLogicalId('AWS::Lambda::Function', 'ExportFn');
    const [importId] = byLogicalId('AWS::Lambda::Function', 'ImportFn');
    expect(e.EXPORT_FUNCTION_NAME).toEqual({ Ref: exportId });
    expect(e.IMPORT_FUNCTION_NAME).toEqual({ Ref: importId });
    const invoke = statementsOf('ApiFn').filter((s) =>
      [s.Action].flat().includes('lambda:InvokeFunction'),
    );
    const res = JSON.stringify(invoke.map((s) => s.Resource));
    expect(res).toContain(exportId);
    expect(res).toContain(importId);
  });

  it('hands trash purges to PurgeFn: PURGE_QUEUE_URL + SendMessage on PurgeQueue', () => {
    const [queueId] = byLogicalId('AWS::SQS::Queue', 'PurgeQueue');
    expect(env('ApiFn').PURGE_QUEUE_URL).toEqual({ Ref: queueId });
    const send = statementsOf('ApiFn').filter((s) => [s.Action].flat().includes('sqs:SendMessage'));
    expect(JSON.stringify(send.map((s) => s.Resource))).toContain(queueId);
  });

  it('may PutObject (presigned POST) and HeadObject on imports/*, GetObject on exports/*', () => {
    expect(actionsOn('ApiFn', '/imports/*')).toEqual(
      expect.arrayContaining(['s3:PutObject', 's3:GetObject']),
    );
    expect(actionsOn('ApiFn', '/exports/*')).toEqual(expect.arrayContaining(['s3:GetObject']));
  });
});

describe('ExportFn / ImportFn', () => {
  it('both have a small reserved concurrency (bounded parallel jobs)', () => {
    for (const name of ['ExportFn', 'ImportFn']) {
      const [, fn] = byLogicalId('AWS::Lambda::Function', name);
      expect(fn.Properties.ReservedConcurrentExecutions, name).toBe(2);
    }
  });

  it('ExportFn: 1024 MB, 15 min, no async retries', () => {
    const [id, fn] = byLogicalId('AWS::Lambda::Function', 'ExportFn');
    expect(fn.Properties).toMatchObject({
      Runtime: 'nodejs22.x',
      Architectures: ['arm64'],
      MemorySize: 1024,
      Timeout: 900,
    });
    expect(Object.keys(env('ExportFn'))).toEqual(
      expect.arrayContaining(['TABLE_NAME', 'DATA_BUCKET']),
    );
    t.hasResourceProperties('AWS::Lambda::EventInvokeConfig', {
      FunctionName: { Ref: id },
      MaximumRetryAttempts: 0,
    });
  });

  it('ImportFn: 1024 MB, 15 min, 2048 MB of /tmp, no async retries, can enqueue indexing', () => {
    const [id, fn] = byLogicalId('AWS::Lambda::Function', 'ImportFn');
    expect(fn.Properties).toMatchObject({
      Runtime: 'nodejs22.x',
      Architectures: ['arm64'],
      MemorySize: 1024,
      Timeout: 900,
      EphemeralStorage: { Size: 2048 },
    });
    const [qId] = byLogicalId('AWS::SQS::Queue', 'IndexQueue');
    expect(env('ImportFn').INDEX_QUEUE_URL).toEqual({ Ref: qId });
    expect(actionsOf('ImportFn')).toContain('sqs:SendMessage');
    t.hasResourceProperties('AWS::Lambda::EventInvokeConfig', {
      FunctionName: { Ref: id },
      MaximumRetryAttempts: 0,
    });
  });

  it('ExportFn reads vaults/* and writes (and deletes) exports/* only', () => {
    expect(actionsOn('ExportFn', '/vaults/*')).toEqual(
      expect.arrayContaining(['s3:GetObject', 's3:GetObjectVersion']),
    );
    expect(actionsOn('ExportFn', '/vaults/*')).not.toContain('s3:PutObject');
    expect(actionsOn('ExportFn', '/exports/*')).toEqual(
      expect.arrayContaining([
        's3:PutObject',
        's3:AbortMultipartUpload',
        's3:DeleteObject',
        's3:DeleteObjectVersion',
      ]),
    );
    expect(actionsOn('ExportFn', '/vaults/*')).not.toContain('s3:DeleteObjectVersion');
    expect(actionsOf('ExportFn')).toEqual(
      expect.arrayContaining(['dynamodb:Query', 'dynamodb:UpdateItem']),
    );
    for (const s of statementsOf('ExportFn').filter((x) =>
      [x.Action].flat().some((a) => a.startsWith('s3:') && a !== 's3:ListBucketVersions'),
    )) {
      expect(JSON.stringify(s.Resource)).toMatch(/\/(vaults|exports)\/\*/);
    }
  });

  it('ImportFn reads + deletes imports/*, writes vaults/*', () => {
    expect(actionsOn('ImportFn', '/imports/*')).toEqual(
      expect.arrayContaining(['s3:GetObject', 's3:DeleteObject', 's3:DeleteObjectVersion']),
    );
    expect(actionsOn('ImportFn', '/vaults/*')).toEqual(
      expect.arrayContaining(['s3:PutObject', 's3:GetObject', 's3:DeleteObjectVersion']),
    );
    expect(actionsOn('ImportFn', '/exports/*')).toEqual([]);
    expect(actionsOf('ImportFn')).toEqual(
      expect.arrayContaining(['dynamodb:ConditionCheckItem', 'dynamodb:UpdateItem']),
    );
  });
});

describe('data bucket lifecycle (M9)', () => {
  it('exports/ and imports/ expire after a day, incl. old versions and stale multipart uploads', () => {
    const [, bucket] = byLogicalId('AWS::S3::Bucket', 'DataBucket');
    const rules = bucket.Properties.LifecycleConfiguration.Rules as Record<string, unknown>[];
    for (const prefix of ['exports/', 'imports/']) {
      expect(rules).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            Status: 'Enabled',
            Prefix: prefix,
            ExpirationInDays: 1,
            NoncurrentVersionExpiration: { NoncurrentDays: 1 },
            AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 },
          }),
        ]),
      );
    }
    // Notes keep their history: nothing ever expires under vaults/ by prefix.
    expect(rules.filter((r) => String(r.Prefix ?? '').startsWith('vaults'))).toEqual([]);
  });

  it('old versions of the tasks index expire like the search index', () => {
    t.hasResourceProperties('AWS::S3::Bucket', {
      LifecycleConfiguration: {
        Rules: Match.arrayWith([
          Match.objectLike({
            TagFilters: [{ Key: 'kind', Value: 'tasks-index' }],
            NoncurrentVersionExpiration: { NoncurrentDays: 1 },
          }),
        ]),
      },
    });
  });

  it('CORS still lets the browser POST uploads', () => {
    const [, bucket] = byLogicalId('AWS::S3::Bucket', 'DataBucket');
    expect(bucket.Properties.CorsConfiguration.CorsRules[0].AllowedMethods).toContain('POST');
  });
});

describe('trash expiry (DynamoDB stream)', () => {
  it('the table streams old images', () => {
    const [, table] = byLogicalId('AWS::DynamoDB::Table', 'Table');
    expect(['OLD_IMAGE', 'NEW_AND_OLD_IMAGES']).toContain(
      table.Properties.StreamSpecification.StreamViewType,
    );
  });

  it('TrashExpiryFn gets only TTL removals of TRASH# items, bisects, and has a DLQ', () => {
    const [fnId] = byLogicalId('AWS::Lambda::Function', 'TrashExpiryFn');
    const [tableId] = byLogicalId('AWS::DynamoDB::Table', 'Table');
    const [dlqId] = byLogicalId('AWS::SQS::Queue', 'TrashExpiryDlq');
    const mappings = Object.values(t.findResources('AWS::Lambda::EventSourceMapping')).filter(
      (m) => m.Properties.FunctionName.Ref === fnId,
    );
    expect(mappings).toHaveLength(1);
    const m = mappings[0]!.Properties;
    expect(m.EventSourceArn).toEqual({ 'Fn::GetAtt': [tableId, 'StreamArn'] });
    expect(m.BisectBatchOnFunctionError).toBe(true);
    expect(m.DestinationConfig.OnFailure.Destination).toEqual({ 'Fn::GetAtt': [dlqId, 'Arn'] });
    expect(m.FilterCriteria.Filters).toHaveLength(1);
    expect(JSON.parse(m.FilterCriteria.Filters[0].Pattern)).toEqual({
      eventName: ['REMOVE'],
      userIdentity: { type: ['Service'], principalId: ['dynamodb.amazonaws.com'] },
      dynamodb: { OldImage: { SK: { S: [{ prefix: 'TRASH#' }] } } },
    });
  });

  it('TrashExpiryFn: table read/write, deletes object versions under vaults/*, lists versions', () => {
    expect(Object.keys(env('TrashExpiryFn'))).toEqual(
      expect.arrayContaining(['TABLE_NAME', 'DATA_BUCKET']),
    );
    expect(actionsOf('TrashExpiryFn')).toEqual(
      expect.arrayContaining([
        'dynamodb:Query',
        'dynamodb:BatchWriteItem',
        'dynamodb:DeleteItem',
        's3:ListBucketVersions',
      ]),
    );
    expect(actionsOn('TrashExpiryFn', '/vaults/*')).toEqual(
      expect.arrayContaining(['s3:DeleteObject', 's3:DeleteObjectVersion']),
    );
  });
});

describe('indexer (M9: relink + tasks)', () => {
  it('reads and writes the table, writes/deletes under vaults/*, and can enqueue', () => {
    const actions = actionsOf('IndexerFn');
    expect(actions).toEqual(
      expect.arrayContaining([
        'dynamodb:GetItem',
        'dynamodb:Query',
        'dynamodb:ConditionCheckItem',
        'dynamodb:UpdateItem',
        'sqs:SendMessage',
      ]),
    );
    expect(actionsOn('IndexerFn', '/vaults/*')).toEqual(
      expect.arrayContaining([
        's3:PutObject',
        's3:PutObjectTagging',
        's3:GetObjectVersion',
        's3:DeleteObject',
      ]),
    );
    const [qId] = byLogicalId('AWS::SQS::Queue', 'IndexQueue');
    expect(env('IndexerFn').INDEX_QUEUE_URL).toEqual({ Ref: qId });
  });
});
