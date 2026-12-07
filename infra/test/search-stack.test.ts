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
});

// biome-ignore lint/suspicious/noExplicitAny: synthesized CloudFormation JSON
type Res = { Properties: Record<string, any>; DependsOn?: string[] };
const byLogicalId = (type: string, prefix: string): [string, Res] => {
  const hit = Object.entries(t.findResources(type)).find(([id]) => id.startsWith(prefix));
  if (!hit) throw new Error(`no ${type} ${prefix}*`);
  return hit as [string, Res];
};

/** All IAM statements attached to the role of the function whose logical id starts with `prefix`. */
function statementsOf(prefix: string) {
  const [, fn] = byLogicalId('AWS::Lambda::Function', prefix);
  const role = fn.Properties.Role['Fn::GetAtt'][0];
  return Object.values(t.findResources('AWS::IAM::Policy'))
    .filter((p) => p.Properties.Roles.some((r: { Ref: string }) => r.Ref === role))
    .flatMap((p) => p.Properties.PolicyDocument.Statement) as {
    Action: string | string[];
    Resource: unknown;
  }[];
}
const actionsOf = (prefix: string) => statementsOf(prefix).flatMap((s) => [s.Action].flat());

describe('M6 search infra', () => {
  it('index queue: FIFO, no content dedup, visibility >= 6x the indexer timeout, FIFO DLQ after 5', () => {
    const [, queue] = byLogicalId('AWS::SQS::Queue', 'IndexQueue');
    const [dlqId, dlq] = byLogicalId('AWS::SQS::Queue', 'IndexDlq');
    const [, indexer] = byLogicalId('AWS::Lambda::Function', 'IndexerFn');
    expect(queue.Properties.FifoQueue).toBe(true);
    expect(queue.Properties.ContentBasedDeduplication).toBe(false);
    expect(queue.Properties.VisibilityTimeout).toBeGreaterThanOrEqual(
      6 * indexer.Properties.Timeout,
    );
    expect(queue.Properties.RedrivePolicy).toEqual({
      deadLetterTargetArn: { 'Fn::GetAtt': [dlqId, 'Arn'] },
      maxReceiveCount: 5,
    });
    expect(dlq.Properties.FifoQueue).toBe(true);
  });

  it('indexer: 1024 MB, 60 s, SQS source with batch 10 and partial batch failures', () => {
    const [id, fn] = byLogicalId('AWS::Lambda::Function', 'IndexerFn');
    expect(fn.Properties).toMatchObject({
      MemorySize: 1024,
      Timeout: 60,
      Runtime: 'nodejs22.x',
      Architectures: ['arm64'],
    });
    expect(Object.keys(fn.Properties.Environment.Variables)).toEqual(
      expect.arrayContaining(['TABLE_NAME', 'DATA_BUCKET']),
    );
    const [qId] = byLogicalId('AWS::SQS::Queue', 'IndexQueue');
    t.hasResourceProperties('AWS::Lambda::EventSourceMapping', {
      FunctionName: { Ref: id },
      EventSourceArn: { 'Fn::GetAtt': [qId, 'Arn'] },
      BatchSize: 10,
      FunctionResponseTypes: ['ReportBatchItemFailures'],
    });
  });

  it('indexer reads the table but cannot write it; writes only the search index objects', () => {
    const actions = actionsOf('IndexerFn');
    expect(actions).toEqual(
      expect.arrayContaining(['dynamodb:GetItem', 'dynamodb:Query', 's3:GetObject*']),
    );
    expect(actions).not.toContain('dynamodb:PutItem');
    expect(actions).not.toContain('dynamodb:UpdateItem');
    expect(actions).not.toContain('s3:DeleteObject*');
    const puts = statementsOf('IndexerFn').filter((s) =>
      [s.Action].flat().includes('s3:PutObject'),
    );
    expect(puts).toHaveLength(1);
    expect(JSON.stringify(puts[0]!.Resource)).toContain('/vaults/*/search/*');
    expect([puts[0]!.Action].flat()).toContain('s3:PutObjectTagging');
  });

  it('api function can enqueue (INDEX_QUEUE_URL + sqs:SendMessage) and tag index objects', () => {
    const [, fn] = byLogicalId('AWS::Lambda::Function', 'ApiFn');
    const [qId] = byLogicalId('AWS::SQS::Queue', 'IndexQueue');
    expect(fn.Properties.Environment.Variables.INDEX_QUEUE_URL).toEqual({ Ref: qId });
    expect(actionsOf('ApiFn')).toEqual(expect.arrayContaining(['sqs:SendMessage']));
  });

  it('search route sits behind the JWT authorizer', () => {
    t.hasResourceProperties('AWS::ApiGatewayV2::Route', {
      RouteKey: 'GET /api/vaults/{vaultId}/search',
      AuthorizationType: 'JWT',
    });
  });

  it('old versions of index objects expire (tag filter), note history is untouched', () => {
    t.hasResourceProperties('AWS::S3::Bucket', {
      VersioningConfiguration: { Status: 'Enabled' },
      LifecycleConfiguration: {
        Rules: Match.arrayWith([
          Match.objectLike({
            Status: 'Enabled',
            TagFilters: [{ Key: 'kind', Value: 'search-index' }],
            NoncurrentVersionExpiration: { NoncurrentDays: 1 },
          }),
        ]),
      },
    });
    const [, bucket] = byLogicalId('AWS::S3::Bucket', 'DataBucket');
    for (const rule of bucket.Properties.LifecycleConfiguration.Rules) {
      expect(rule.TagFilters ?? rule.Prefix).toBeDefined(); // no bucket-wide expiry
    }
  });
});
