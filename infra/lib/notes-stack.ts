import { fileURLToPath } from 'node:url';
import {
  CfnOutput,
  Duration,
  RemovalPolicy,
  SecretValue,
  Size,
  Stack,
  type StackProps,
} from 'aws-cdk-lib';
import * as apigw from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpJwtAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as cf from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as ddb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { SqsDestination } from 'aws-cdk-lib/aws-lambda-destinations';
import { DynamoEventSource, SqsDlq, SqsEventSource } from 'aws-cdk-lib/aws-lambda-event-sources';
import { NodejsFunction, OutputFormat } from 'aws-cdk-lib/aws-lambda-nodejs';
import * as route53 from 'aws-cdk-lib/aws-route53';
import * as targets from 'aws-cdk-lib/aws-route53-targets';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import type { Construct } from 'constructs';
import { spaRewriteCode } from './edge';

export type Stage = 'dev' | 'prod';

/** An old address of a stage: see NotesStackProps.legacy. */
export type LegacyHost = { domain: string; zoneName: string; records?: string };

export interface NotesStackProps extends StackProps {
  stage: Stage;
  domain: string;
  authDomain: string;
  /** The Route 53 zone `domain` and `authDomain` are in. */
  zoneName: string;
  /**
   * The construct id of `domain`'s DNS records (default 'Site' with old addresses, else 'App').
   * An address keeps its records' id for good: when the stage moves, the old address keeps the
   * id and the new one takes a fresh one, since CloudFormation creates records before it deletes.
   */
  records?: string;
  /**
   * Old addresses of this stage, kept as redirects: every page there answers 301 to the same
   * path on `domain`; the API paths keep answering there for apps not yet updated. Each keeps the
   * DNS records it had as `domain` (`records`, default 'App'), and its zone must be in this
   * account.
   */
  legacy?: LegacyHost[];
  /**
   * Whether sign-in has its custom address `authDomain` (default true). A user pool holds one
   * custom address, and CloudFormation creates the new one before it deletes the old, so moving
   * to a new address takes two deploys: the first with this false (the old sign-in address goes),
   * the second with it true (the new one comes). Sign-in is down in between.
   */
  authCustomDomain?: boolean;
  /** Offer Sign in with Apple (secret notes/{stage}/apple-oauth must exist). Default false. */
  apple?: boolean;
  /**
   * Run the GitHub OIDC bridge (backend/src/github-oidc): GitHub OAuth wrapped as an OpenID
   * provider Cognito can federate with. Needs the notes/{stage}/github-oauth secret. Default false.
   */
  github?: boolean;
  /**
   * More redirect URIs for the MCP client: ChatGPT's per-app one
   * (https://chatgpt.com/connector/oauth/<id>, shown when the app is created there).
   */
  mcpCallbacks?: string[];
}

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

/** Per-route throttling of the unauthenticated public-link routes (requests/s, burst). */
const PUBLIC_RATE = 20;
const PUBLIC_BURST = 40;
/**
 * Per-route throttling of the MCP routes (they validate tokens in McpFn, not API Gateway). It is
 * one stage-wide bucket shared by every caller, so it must leave room for all users at once.
 */
const MCP_RATE = 50;
const MCP_BURST = 100;
/** Per-route throttling of the GitHub OIDC bridge's unauthenticated routes. */
const GITHUB_RATE = 10;
const GITHUB_BURST = 20;
/** McpFn's reserved concurrency: caps its cost and keeps it from starving ApiFn. */
const MCP_CONCURRENCY = 10;
/** Claude Code's fixed OAuth loopback port (`claude mcp add ... --callback-port 33418`). */
const CLAUDE_CODE_CALLBACK_PORT = 33418;

export class NotesStack extends Stack {
  constructor(scope: Construct, id: string, props: NotesStackProps) {
    super(scope, id, props);
    const { stage, domain, authDomain } = props;
    const prod = stage === 'prod';
    const removalPolicy = prod ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY;

    const zone = route53.HostedZone.fromLookup(this, 'Zone', { domainName: props.zoneName });
    const legacy = (props.legacy ?? []).map((l) => ({
      domain: l.domain,
      records: l.records ?? 'App',
      zone: route53.HostedZone.fromLookup(this, `LegacyZone-${l.domain}`, {
        domainName: l.zoneName,
      }),
    }));
    const moved = legacy.length > 0;
    const homeRecords = props.records ?? (moved ? 'Site' : 'App');
    const recordIds = [homeRecords, ...legacy.map((l) => l.records)];
    if (new Set(recordIds).size !== recordIds.length)
      throw new Error(`two addresses share DNS records ids: ${recordIds.join(', ')}`);
    // The stack is in us-east-1, so its certificates serve both CloudFront and Cognito. One
    // address: one certificate for the site and sign-in. With old addresses: the site's
    // certificate names every address, each validated in its own zone, and sign-in has its own,
    // so dropping an old address later replaces only the site's.
    const cert = moved
      ? new acm.Certificate(this, 'Cert', {
          domainName: domain,
          subjectAlternativeNames: legacy.map((l) => l.domain),
          validation: acm.CertificateValidation.fromDnsMultiZone({
            [domain]: zone,
            ...Object.fromEntries(legacy.map((l) => [l.domain, l.zone])),
          }),
        })
      : new acm.Certificate(this, 'Cert', {
          domainName: domain,
          subjectAlternativeNames: [authDomain],
          validation: acm.CertificateValidation.fromDns(zone),
        });
    const authCert = moved
      ? new acm.Certificate(this, 'AuthCert', {
          domainName: authDomain,
          validation: acm.CertificateValidation.fromDns(zone),
        })
      : cert;

    // ---- data ----
    const table = new ddb.Table(this, 'Table', {
      partitionKey: { name: 'PK', type: ddb.AttributeType.STRING },
      sortKey: { name: 'SK', type: ddb.AttributeType.STRING },
      billingMode: ddb.BillingMode.PAY_PER_REQUEST,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      // Account-deletion tombstones (USER#sub / DELETED), trash items (30 d) and jobs (7 d)
      // expire on their own.
      timeToLiveAttribute: 'expiresAt',
      // M9: TTL removals of TRASH# items reach TrashExpiryFn, which purges their S3 data.
      stream: ddb.StreamViewType.NEW_AND_OLD_IMAGES,
      removalPolicy,
    });
    table.addGlobalSecondaryIndex({
      indexName: 'GSI1',
      partitionKey: { name: 'GSI1PK', type: ddb.AttributeType.STRING },
      sortKey: { name: 'GSI1SK', type: ddb.AttributeType.STRING },
    });

    const dataBucket = new s3.Bucket(this, 'DataBucket', {
      versioned: true,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      encryption: s3.BucketEncryption.S3_MANAGED,
      removalPolicy,
      autoDeleteObjects: !prod,
      // M5: the browser POSTs uploads (presigned) and fetches files straight from the bucket.
      cors: [
        {
          allowedOrigins: [`https://${domain}`, 'http://localhost:5173'],
          allowedMethods: [s3.HttpMethods.POST, s3.HttpMethods.GET],
          allowedHeaders: ['*'],
          exposedHeaders: ['ETag'],
          maxAge: 3000,
        },
      ],
    });
    // M9 export/import zips are transient: a day is plenty to download or to start the import.
    for (const [id, prefix] of [
      ['ExpireExports', 'exports/'],
      ['ExpireImports', 'imports/'],
    ] as const) {
      dataBucket.addLifecycleRule({
        id,
        prefix,
        expiration: Duration.days(1),
        noncurrentVersionExpiration: Duration.days(1),
        abortIncompleteMultipartUploadAfter: Duration.days(1),
      });
    }

    // ---- auth ----
    const pool = new cognito.UserPool(this, 'Users', {
      selfSignUpEnabled: false, // federated (Google) users are still created on first sign-in
      signInAliases: { email: true },
      standardAttributes: {
        email: { required: true, mutable: true },
        fullname: { required: false, mutable: true },
      },
      accountRecovery: cognito.AccountRecovery.NONE,
      removalPolicy,
    });

    const secretId = `notes/${stage}/google-oauth`;
    const google = new cognito.UserPoolIdentityProviderGoogle(this, 'Google', {
      userPool: pool,
      clientId: SecretValue.secretsManager(secretId, { jsonField: 'clientId' }).unsafeUnwrap(),
      clientSecretValue: SecretValue.secretsManager(secretId, { jsonField: 'clientSecret' }),
      scopes: ['openid', 'email', 'profile'],
      attributeMapping: {
        email: cognito.ProviderAttribute.GOOGLE_EMAIL,
        emailVerified: cognito.ProviderAttribute.GOOGLE_EMAIL_VERIFIED,
        fullname: cognito.ProviderAttribute.GOOGLE_NAME,
      },
    });

    // Sign in with Apple (opt-in, see bin/stage.ts). Values stay Secrets Manager references.
    let apple: cognito.UserPoolIdentityProviderApple | undefined;
    if (props.apple) {
      const appleSecret = `notes/${stage}/apple-oauth`;
      const field = (jsonField: string) => SecretValue.secretsManager(appleSecret, { jsonField });
      apple = new cognito.UserPoolIdentityProviderApple(this, 'Apple', {
        userPool: pool,
        clientId: field('servicesId').unsafeUnwrap(),
        teamId: field('teamId').unsafeUnwrap(),
        keyId: field('keyId').unsafeUnwrap(),
        privateKeyValue: field('privateKey'),
        scopes: ['email', 'name'],
        attributeMapping: {
          email: cognito.ProviderAttribute.APPLE_EMAIL,
          emailVerified: cognito.ProviderAttribute.APPLE_EMAIL_VERIFIED,
          fullname: cognito.ProviderAttribute.APPLE_NAME,
        },
      });
    }

    const client = pool.addClient('Web', {
      generateSecret: false,
      supportedIdentityProviders: [
        cognito.UserPoolClientIdentityProvider.GOOGLE,
        ...(apple ? [cognito.UserPoolClientIdentityProvider.APPLE] : []),
      ],
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL, cognito.OAuthScope.PROFILE],
        callbackUrls: [
          `https://${domain}/callback`,
          'http://localhost:5173/callback',
          'notes://callback',
          'http://127.0.0.1:8765/callback',
        ],
        logoutUrls: [`https://${domain}/`, 'http://localhost:5173/', 'notes://signout'],
      },
      accessTokenValidity: Duration.hours(1),
      idTokenValidity: Duration.hours(1),
      refreshTokenValidity: Duration.days(30),
      preventUserExistenceErrors: true,
    });
    client.node.addDependency(google);
    if (apple) client.node.addDependency(apple);

    // ---- MCP (remote server for Claude): Cognito is the authorization server ----
    // MCP access tokens carry this resource server's scope and McpClient's client_id; McpFn
    // accepts only those, and the API authorizer below only accepts the web client.
    const mcpResource = `https://${domain}/mcp`;
    const mcpNotesScope = new cognito.ResourceServerScope({
      scopeName: 'notes',
      scopeDescription: 'Read and write your notes',
    });
    const mcpResourceServer = pool.addResourceServer('McpResourceServer', {
      identifier: mcpResource,
      userPoolResourceServerName: 'Notes MCP',
      scopes: [mcpNotesScope],
    });
    const mcpScope = `${mcpResource}/${mcpNotesScope.scopeName}`;
    // Public (no secret) client pre-registered for Claude: claude.ai / Claude apps use the
    // hosted callbacks, Claude Code a fixed loopback port. PKCE (S256) is sent by the clients.
    const mcpClient = pool.addClient('McpClient', {
      generateSecret: false,
      supportedIdentityProviders: [
        cognito.UserPoolClientIdentityProvider.GOOGLE,
        ...(apple ? [cognito.UserPoolClientIdentityProvider.APPLE] : []),
      ],
      oAuth: {
        flows: { authorizationCodeGrant: true },
        // McpFn identifies the caller by sub only: no email/profile in MCP tokens.
        scopes: [
          cognito.OAuthScope.OPENID,
          cognito.OAuthScope.resourceServer(mcpResourceServer, mcpNotesScope),
        ],
        callbackUrls: [
          'https://claude.ai/api/mcp/auth_callback',
          'https://claude.com/api/mcp/auth_callback',
          `http://localhost:${CLAUDE_CODE_CALLBACK_PORT}/callback`,
          // Claude Code 2.1.229 sent the 127.0.0.1 form instead of localhost.
          `http://127.0.0.1:${CLAUDE_CODE_CALLBACK_PORT}/callback`,
          // ChatGPT (developer mode apps): its fixed redirect, plus per-app ones from context.
          'https://chatgpt.com/connector_platform_oauth_redirect',
          ...(props.mcpCallbacks ?? []),
        ],
      },
      accessTokenValidity: Duration.hours(1),
      idTokenValidity: Duration.hours(1),
      refreshTokenValidity: Duration.days(30),
      enableTokenRevocation: true,
      preventUserExistenceErrors: true,
    });
    mcpClient.node.addDependency(google);
    if (apple) mcpClient.node.addDependency(apple);

    // ---- api ----
    const meFn = new NodejsFunction(this, 'MeFn', {
      entry: here('../../backend/src/handlers/me.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      // DELETE /api/me marks every owned vault before handing off; HTTP API caps at 30 s.
      timeout: Duration.seconds(29),
      projectRoot: here('../..'),
      depsLockFilePath: here('../../pnpm-lock.yaml'),
      bundling: { format: OutputFormat.ESM, minify: true, sourceMap: true },
      environment: {
        TABLE_NAME: table.tableName,
        USER_POOL_ID: pool.userPoolId,
        NODE_OPTIONS: '--enable-source-maps',
      },
    });
    table.grantReadWriteData(meFn);
    meFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['cognito-idp:AdminGetUser'],
        resources: [pool.userPoolArn],
      }),
    );

    // Pre token generation: every sign-in refreshes the profile (email, verified flag, name)
    // from Cognito and picks up team invites (backend/src/handlers/authSync.ts). Short and
    // best effort: it must never block a sign-in.
    const authSyncFn = new NodejsFunction(this, 'AuthSyncFn', {
      entry: here('../../backend/src/handlers/authSync.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: Duration.seconds(5),
      projectRoot: here('../..'),
      depsLockFilePath: here('../../pnpm-lock.yaml'),
      bundling: { format: OutputFormat.ESM, minify: true, sourceMap: true },
      environment: {
        TABLE_NAME: table.tableName,
        NODE_OPTIONS: '--enable-source-maps',
      },
    });
    table.grantReadWriteData(authSyncFn);
    pool.addTrigger(cognito.UserPoolOperation.PRE_TOKEN_GENERATION, authSyncFn);

    // ---- account deletion: the async worker (PurgeFn) and the purge of each deleted vault ----
    const purgeFailures = new sqs.Queue(this, 'PurgeFailures', {
      retentionPeriod: Duration.days(14),
      enforceSSL: true,
    });
    // Anything here is an account or vault whose deletion stopped: re-drive it by hand.
    new cloudwatch.Alarm(this, 'PurgeFailuresAlarm', {
      alarmDescription: 'Account deletion / vault purge events failed (queue PurgeFailures)',
      metric: purgeFailures.metricApproximateNumberOfMessagesVisible({
        period: Duration.minutes(5),
        statistic: 'Maximum',
      }),
      threshold: 0,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
      evaluationPeriods: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    // Delayed passes (a Lambda cannot delay its own invocation): per-message DelaySeconds.
    const purgeQueue = new sqs.Queue(this, 'PurgeQueue', {
      visibilityTimeout: Duration.minutes(16), // > PurgeFn's 15 min timeout
      retentionPeriod: Duration.days(4),
      deadLetterQueue: { queue: purgeFailures, maxReceiveCount: 3 },
      enforceSSL: true,
    });
    const purgeFn = new NodejsFunction(this, 'PurgeFn', {
      entry: here('../../backend/src/handlers/purge.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 512,
      timeout: Duration.minutes(15),
      projectRoot: here('../..'),
      depsLockFilePath: here('../../pnpm-lock.yaml'),
      bundling: { format: OutputFormat.ESM, minify: true, sourceMap: true },
      environment: {
        TABLE_NAME: table.tableName,
        DATA_BUCKET: dataBucket.bucketName,
        USER_POOL_ID: pool.userPoolId,
        PURGE_QUEUE_URL: purgeQueue.queueUrl,
        NODE_OPTIONS: '--enable-source-maps',
      },
      retryAttempts: 2,
      maxEventAge: Duration.hours(6),
      onFailure: new SqsDestination(purgeFailures),
    });
    table.grantReadWriteData(purgeFn);
    purgeFn.addEventSource(new SqsEventSource(purgeQueue, { batchSize: 1 }));
    purgeQueue.grantSendMessages(purgeFn);
    // The worker signs the deleted user out everywhere (refresh tokens), then deletes them.
    purgeFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['cognito-idp:AdminUserGlobalSignOut', 'cognito-idp:AdminDeleteUser'],
        resources: [pool.userPoolArn],
      }),
    );
    purgeFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['s3:ListBucketVersions'],
        resources: [dataBucket.bucketArn],
      }),
    );
    purgeFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['s3:DeleteObject', 's3:DeleteObjectVersion'],
        resources: [
          dataBucket.arnForObjects('vaults/*'),
          // M9: a deleted vault's export / import zips (exports/{v}/, imports/{v}/).
          dataBucket.arnForObjects('exports/*'),
          dataBucket.arnForObjects('imports/*'),
        ],
      }),
    );
    // Continuations: a resource policy (an identity policy on its own ARN would be circular).
    if (!purgeFn.role) throw new Error('PurgeFn has no role');
    purgeFn.addPermission('SelfContinue', {
      principal: new iam.ArnPrincipal(purgeFn.role.roleArn),
      action: 'lambda:InvokeFunction',
    });
    purgeFn.grantInvoke(meFn);
    meFn.addEnvironment('PURGE_FUNCTION_NAME', purgeFn.functionName);

    const authorizer = new HttpJwtAuthorizer(
      'Jwt',
      `https://cognito-idp.${this.region}.amazonaws.com/${pool.userPoolId}`,
      { jwtAudience: [client.userPoolClientId] },
    );
    const api = new apigw.HttpApi(this, 'Api', { createDefaultStage: true });
    api.addRoutes({
      path: '/api/me',
      methods: [apigw.HttpMethod.GET, apigw.HttpMethod.DELETE],
      integration: new HttpLambdaIntegration('MeInt', meFn),
      authorizer,
    });

    // Notes API: one router Lambda for every contract route in packages/core/src/api.ts.
    const apiFn = new NodejsFunction(this, 'ApiFn', {
      entry: here('../../backend/src/handlers/api.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: Duration.seconds(10),
      projectRoot: here('../..'),
      depsLockFilePath: here('../../pnpm-lock.yaml'),
      bundling: { format: OutputFormat.ESM, minify: true, sourceMap: true },
      environment: {
        TABLE_NAME: table.tableName,
        DATA_BUCKET: dataBucket.bucketName,
        NODE_OPTIONS: '--enable-source-maps',
      },
    });
    table.grantReadWriteData(apiFn);
    // M9: purging trash items is PurgeFn's work (repo/trash.ts); the API only queues it.
    purgeQueue.grantSendMessages(apiFn);
    apiFn.addEnvironment('PURGE_QUEUE_URL', purgeQueue.queueUrl);
    // Covers s3:GetObject* (incl. GetObjectVersion), PutObject and DeleteObject*.
    dataBucket.grantReadWrite(apiFn);
    // M5 attachments: presigned POST/GET carry this role's permissions; delete purges versions.
    apiFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['s3:PutObject', 's3:GetObject', 's3:DeleteObject', 's3:DeleteObjectVersion'],
        resources: [dataBucket.arnForObjects('vaults/*')],
      }),
    );
    apiFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['s3:ListBucketVersions'],
        resources: [dataBucket.bucketArn],
      }),
    );

    // One invoke permission for the whole API instead of one per route: ApiFn serves 60+
    // routes, more than its resource policy's size limit holds.
    const apiInt = new HttpLambdaIntegration('ApiInt', apiFn, { scopePermissionToRoute: false });
    const { GET, POST, PUT, PATCH, DELETE } = apigw.HttpMethod;
    const v = '/api/vaults/{vaultId}';
    const n = `${v}/notes/{noteId}`;
    const notesRoutes: [string, apigw.HttpMethod[]][] = [
      ['/api/vaults', [POST]],
      [v, [PATCH]],
      [`${v}/tree`, [GET]],
      [`${v}/folders`, [POST, DELETE]],
      [`${v}/notes`, [POST]],
      [n, [GET, PUT, DELETE]],
      [`${n}/history`, [GET]],
      [`${n}/history/{version}`, [GET]],
      [`${n}/restore`, [POST]],
      [`${n}/backlinks`, [GET]],
      [`${v}/tags`, [GET]],
      // M10 offline sync: bulk note download (reads only; ApiFn's table/bucket grants cover it).
      [`${v}/notes-batch`, [POST]],
      // M5 attachments
      [`${v}/files`, [GET, POST]],
      [`${v}/files/{fileId}/complete`, [POST]],
      [`${v}/files/{fileId}/url`, [GET]],
      // M11b: PATCH moves a file to another folder.
      [`${v}/files/{fileId}`, [PATCH, DELETE]],
    ];
    for (const [path, methods] of notesRoutes) {
      api.addRoutes({ path, methods, integration: apiInt, authorizer });
    }
    // Teams and per-note shares (backend/src/repo/teams.ts, shares.ts): same router Lambda.
    const teamRoutes: [string, apigw.HttpMethod[]][] = [
      ['/api/team', [GET, PATCH]],
      ['/api/team/invites', [POST]],
      ['/api/team/members/{memberKey}', [DELETE]],
      ['/api/teams/{teamId}', [GET]],
      ['/api/teams/{teamId}/membership', [DELETE]],
      ['/api/shared-notes', [GET]],
      [`${v}/shares/team`, [POST, DELETE]],
      [`${n}/shares`, [GET]],
      [`${n}/shares/team`, [POST, DELETE]],
    ];
    for (const [path, methods] of teamRoutes) {
      api.addRoutes({ path, methods, integration: apiInt, authorizer });
    }
    // M7 sharing: same router Lambda (backend/src/repo/members.ts).
    api.addRoutes({ path: `${v}/members`, methods: [GET, POST], integration: apiInt, authorizer });
    api.addRoutes({
      path: `${v}/members/{memberKey}`,
      methods: [PATCH, DELETE],
      integration: apiInt,
      authorizer,
    });

    // ---- search (M6) ----
    // Note writes enqueue {vaultId, noteId, op} with MessageGroupId = vaultId, so each vault's
    // index (vaults/{v}/search/index.json) has a single writer at a time.
    const indexerTimeout = Duration.seconds(60);
    const indexDlq = new sqs.Queue(this, 'IndexDlq', {
      fifo: true,
      retentionPeriod: Duration.days(14),
      enforceSSL: true,
    });
    const indexQueue = new sqs.Queue(this, 'IndexQueue', {
      fifo: true,
      contentBasedDeduplication: false, // the API sets MessageDeduplicationId
      visibilityTimeout: Duration.seconds(indexerTimeout.toSeconds() * 6),
      deadLetterQueue: { queue: indexDlq, maxReceiveCount: 5 },
      enforceSSL: true,
    });
    const indexerFn = new NodejsFunction(this, 'IndexerFn', {
      entry: here('../../backend/src/handlers/indexer.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 1024,
      timeout: indexerTimeout,
      projectRoot: here('../..'),
      depsLockFilePath: here('../../pnpm-lock.yaml'),
      bundling: { format: OutputFormat.ESM, minify: true, sourceMap: true },
      environment: {
        TABLE_NAME: table.tableName,
        DATA_BUCKET: dataBucket.bucketName,
        NODE_OPTIONS: '--enable-source-maps',
      },
    });
    indexerFn.addEventSource(
      new SqsEventSource(indexQueue, { batchSize: 10, reportBatchItemFailures: true }),
    );
    // M9: the indexer also relinks renamed notes (saving them as new versions, which enqueues
    // more index work) and writes vaults/{v}/tasks/index.json next to the search index.
    table.grantReadWriteData(indexerFn);
    dataBucket.grantRead(indexerFn);
    dataBucket.grantPut(indexerFn, 'vaults/*');
    indexerFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['s3:GetObjectVersion', 's3:DeleteObject', 's3:DeleteObjectVersion'],
        resources: [dataBucket.arnForObjects('vaults/*')],
      }),
    );
    indexQueue.grantSendMessages(indexerFn);
    indexerFn.addEnvironment('INDEX_QUEUE_URL', indexQueue.queueUrl);
    indexQueue.grantSendMessages(apiFn);
    // First sign-in: MeFn creates the starter prompt (backend/src/repo/starter.ts), a note
    // like any other: its body in the bucket (removed again if the write fails), indexed.
    meFn.addEnvironment('DATA_BUCKET', dataBucket.bucketName);
    dataBucket.grantPut(meFn);
    dataBucket.grantDelete(meFn);
    meFn.addEnvironment('INDEX_QUEUE_URL', indexQueue.queueUrl);
    indexQueue.grantSendMessages(meFn);
    apiFn.addEnvironment('INDEX_QUEUE_URL', indexQueue.queueUrl);
    // Every index save is a new object version; keep only a day of old ones (tagged by the
    // indexer). Note bodies are untagged, so their history is unaffected.
    dataBucket.addLifecycleRule({
      id: 'ExpireOldSearchIndexVersions',
      tagFilters: { kind: 'search-index' },
      noncurrentVersionExpiration: Duration.days(1),
    });
    // M9: same for the tasks index (vaults/{v}/tasks/index.json), if the indexer tags it so.
    dataBucket.addLifecycleRule({
      id: 'ExpireOldTasksIndexVersions',
      tagFilters: { kind: 'tasks-index' },
      noncurrentVersionExpiration: Duration.days(1),
    });
    api.addRoutes({
      path: `${v}/search`,
      methods: [GET],
      integration: apiInt,
      authorizer,
    });

    // ---- M9: power features ----
    // Trash, tasks, pins, publish and job routes all run in the notes API Lambda.
    apiFn.addEnvironment('PUBLIC_BASE_URL', `https://${domain}`);
    const m9Routes: [string, apigw.HttpMethod[]][] = [
      [`${v}/pins`, [PUT]],
      [`${v}/trash`, [GET, DELETE]],
      [`${v}/trash/notes/{noteId}/restore`, [POST]],
      [`${v}/trash/notes/{noteId}`, [DELETE]],
      [`${v}/trash/files/{fileId}/restore`, [POST]],
      [`${v}/trash/files/{fileId}`, [DELETE]],
      [`${v}/tasks`, [GET]],
      [`${n}/publish`, [POST, DELETE]],
      [`${v}/export`, [POST]],
      [`${v}/import`, [POST]],
      [`${v}/import/{jobId}/start`, [POST]],
      [`${v}/jobs/{jobId}`, [GET]],
    ];
    for (const [path, methods] of m9Routes) {
      api.addRoutes({ path, methods, integration: apiInt, authorizer });
    }
    // Claude (MCP) connection approval. Behind the web/app authorizer: an MCP token (another
    // audience) can never approve its own connection.
    for (const [path, methods] of [
      ['/api/mcp/connections', [GET]],
      ['/api/mcp/connections/{connectionId}/approve', [POST]],
      ['/api/mcp/connections/{connectionId}/revoke', [POST]],
    ] as [string, apigw.HttpMethod[]][]) {
      api.addRoutes({ path, methods, integration: apiInt, authorizer });
    }

    // Export/import (and M12 move) workers: invoked asynchronously by the API (one event per
    // job). No Lambda retries: the handler marks the job failed itself, and a retry would only
    // find it running.
    const jobFn = (id: string, entry: string, extra: Partial<lambda.FunctionOptions> = {}) =>
      new NodejsFunction(this, id, {
        entry: here(entry),
        handler: 'handler',
        runtime: lambda.Runtime.NODEJS_22_X,
        architecture: lambda.Architecture.ARM_64,
        memorySize: 1024,
        timeout: Duration.minutes(15),
        projectRoot: here('../..'),
        depsLockFilePath: here('../../pnpm-lock.yaml'),
        bundling: {
          format: OutputFormat.ESM,
          minify: true,
          sourceMap: true,
          // yazl/yauzl are CommonJS and require() node builtins; give the ESM bundle a require.
          banner:
            "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
        },
        environment: {
          TABLE_NAME: table.tableName,
          DATA_BUCKET: dataBucket.bucketName,
          NODE_OPTIONS: '--enable-source-maps',
        },
        retryAttempts: 0,
        // Bounded parallel jobs (each may hold 1 GB and run 15 min); the API also allows one
        // queued/running job per vault and kind. Throttled async events wait in Lambda's queue.
        reservedConcurrentExecutions: 2,
        ...extra,
      });
    const exportFn = jobFn('ExportFn', '../../backend/src/jobs/export.ts');
    const importFn = jobFn('ImportFn', '../../backend/src/jobs/import.ts', {
      // The uploaded zip (<= 500 MB) is copied to /tmp before it is read.
      ephemeralStorageSize: Size.mebibytes(2048),
    });
    table.grantReadWriteData(exportFn);
    exportFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['s3:GetObject', 's3:GetObjectVersion'],
        resources: [dataBucket.arnForObjects('vaults/*')],
      }),
    );
    exportFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: [
          's3:PutObject',
          's3:AbortMultipartUpload',
          // A zip finished after its vault was marked deleting is deleted again.
          's3:DeleteObject',
          's3:DeleteObjectVersion',
        ],
        resources: [dataBucket.arnForObjects('exports/*')],
      }),
    );
    exportFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['s3:ListBucketVersions'],
        resources: [dataBucket.bucketArn],
      }),
    );
    table.grantReadWriteData(importFn);
    importFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: [
          's3:GetObject',
          's3:GetObjectVersion',
          's3:DeleteObject',
          's3:DeleteObjectVersion',
        ],
        resources: [dataBucket.arnForObjects('imports/*')],
      }),
    );
    // Notes and attachments are created through the same repo code as the API.
    importFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: [
          's3:PutObject',
          's3:AbortMultipartUpload',
          's3:GetObject',
          's3:GetObjectVersion',
          's3:DeleteObject',
          's3:DeleteObjectVersion',
        ],
        resources: [dataBucket.arnForObjects('vaults/*')],
      }),
    );
    importFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['s3:ListBucketVersions'],
        resources: [dataBucket.bucketArn],
      }),
    );
    indexQueue.grantSendMessages(importFn);
    importFn.addEnvironment('INDEX_QUEUE_URL', indexQueue.queueUrl);

    // M12 folder move/rename: moves notes (new body versions under vaults/*/notes/*, like a
    // rename save) and files (table only), so it never deletes a current object.
    const moveFn = jobFn('MoveFn', '../../backend/src/jobs/move.ts', { memorySize: 512 });
    table.grantReadWriteData(moveFn);
    moveFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['s3:GetObject', 's3:GetObjectVersion'],
        resources: [dataBucket.arnForObjects('vaults/*')],
      }),
    );
    // DeleteObjectVersion only drops the orphan version of a save that did not commit.
    moveFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['s3:PutObject', 's3:DeleteObjectVersion'],
        resources: [dataBucket.arnForObjects('vaults/*/notes/*')],
      }),
    );
    indexQueue.grantSendMessages(moveFn);
    moveFn.addEnvironment('INDEX_QUEUE_URL', indexQueue.queueUrl);
    api.addRoutes({
      path: `${v}/folders/move`,
      methods: [POST],
      integration: apiInt,
      authorizer,
    });

    exportFn.grantInvoke(apiFn);
    importFn.grantInvoke(apiFn);
    moveFn.grantInvoke(apiFn);
    apiFn.addEnvironment('EXPORT_FUNCTION_NAME', exportFn.functionName);
    apiFn.addEnvironment('IMPORT_FUNCTION_NAME', importFn.functionName);
    apiFn.addEnvironment('MOVE_FUNCTION_NAME', moveFn.functionName);
    // Presigned import POST and its HeadObject check; presigned GET of a finished export.
    apiFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['s3:PutObject', 's3:GetObject'],
        resources: [dataBucket.arnForObjects('imports/*')],
      }),
    );
    apiFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['s3:GetObject'],
        resources: [dataBucket.arnForObjects('exports/*')],
      }),
    );

    // Public read-only links: no authorizer, their own small read-only Lambda, rate limited.
    const publicFn = new NodejsFunction(this, 'PublicFn', {
      entry: here('../../backend/src/handlers/public.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: Duration.seconds(10),
      projectRoot: here('../..'),
      depsLockFilePath: here('../../pnpm-lock.yaml'),
      bundling: { format: OutputFormat.ESM, minify: true, sourceMap: true },
      environment: {
        TABLE_NAME: table.tableName,
        DATA_BUCKET: dataBucket.bucketName,
        PUBLIC_BASE_URL: `https://${domain}`,
        NODE_OPTIONS: '--enable-source-maps',
      },
    });
    table.grantReadData(publicFn);
    publicFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['s3:GetObject', 's3:GetObjectVersion'],
        resources: [dataBucket.arnForObjects('vaults/*')],
      }),
    );
    const publicInt = new HttpLambdaIntegration('PublicInt', publicFn);
    const publicRouteKeys = ['GET /api/public/{token}', 'GET /api/public/{token}/files/{name}'];
    const publicRoutes = [
      ...api.addRoutes({ path: '/api/public/{token}', methods: [GET], integration: publicInt }),
      ...api.addRoutes({
        path: '/api/public/{token}/files/{name}',
        methods: [GET],
        integration: publicInt,
      }),
    ];

    // MCP server for Claude: reads, writes and moves notes (no deletes, trash, sharing, and no
    // jobs but the M12 folder move).
    // No JWT authorizer on its routes: McpFn validates the access token itself, so it can answer
    // 401 with the WWW-Authenticate header MCP clients need to discover the authorization server.
    const mcpFn = new NodejsFunction(this, 'McpFn', {
      entry: here('../../backend/src/handlers/mcp.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 512,
      timeout: Duration.seconds(29),
      reservedConcurrentExecutions: MCP_CONCURRENCY,
      projectRoot: here('../..'),
      depsLockFilePath: here('../../pnpm-lock.yaml'),
      bundling: { format: OutputFormat.ESM, minify: true, sourceMap: true },
      environment: {
        TABLE_NAME: table.tableName,
        DATA_BUCKET: dataBucket.bucketName,
        INDEX_QUEUE_URL: indexQueue.queueUrl,
        PUBLIC_BASE_URL: `https://${domain}`,
        NODE_OPTIONS: '--enable-source-maps',
        USER_POOL_ID: pool.userPoolId,
        MCP_CLIENT_ID: mcpClient.userPoolClientId,
        MCP_SCOPE: mcpScope,
        MCP_RESOURCE: mcpResource,
      },
    });
    table.grantReadWriteData(mcpFn);
    // Note bodies, pinned versions and the search/tasks indexes.
    mcpFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['s3:GetObject', 's3:GetObjectVersion'],
        resources: [dataBucket.arnForObjects('vaults/*')],
      }),
    );
    // Note saves; DeleteObjectVersion only drops the orphan version of a save that did not
    // commit (repo/notes.ts dropVersion), so no current object or history can be deleted.
    mcpFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['s3:PutObject', 's3:DeleteObjectVersion'],
        resources: [dataBucket.arnForObjects('vaults/*/notes/*')],
      }),
    );
    indexQueue.grantSendMessages(mcpFn);
    // M12 move_folder starts the folder move job (and no other job).
    moveFn.grantInvoke(mcpFn);
    mcpFn.addEnvironment('MOVE_FUNCTION_NAME', moveFn.functionName);
    const mcpInt = new HttpLambdaIntegration('McpInt', mcpFn);
    const mcpRoutes = [
      ...api.addRoutes({ path: '/mcp', methods: [POST, GET, DELETE], integration: mcpInt }),
      ...api.addRoutes({
        path: '/.well-known/oauth-protected-resource',
        methods: [GET],
        integration: mcpInt,
      }),
      ...api.addRoutes({
        path: '/.well-known/oauth-protected-resource/mcp',
        methods: [GET],
        integration: mcpInt,
      }),
    ];
    const mcpRouteKeys = [
      'POST /mcp',
      'GET /mcp',
      'DELETE /mcp',
      'GET /.well-known/oauth-protected-resource',
      'GET /.well-known/oauth-protected-resource/mcp',
    ];

    const defaultStage = api.defaultStage?.node.defaultChild as apigw.CfnStage | undefined;
    if (!defaultStage) throw new Error('HTTP API has no default stage');
    const throttle = (keys: string[], rate: number, burst: number) =>
      keys.map((key) => [key, { ThrottlingRateLimit: rate, ThrottlingBurstLimit: burst }]);
    // RouteSettings is untyped JSON in the L1, so it is passed through as is: CloudFormation
    // casing.
    defaultStage.routeSettings = Object.fromEntries([
      ...throttle(publicRouteKeys, PUBLIC_RATE, PUBLIC_BURST),
      ...throttle(mcpRouteKeys, MCP_RATE, MCP_BURST),
    ]);
    // Route settings may only name routes that already exist.
    for (const r of [...publicRoutes, ...mcpRoutes]) defaultStage.node.addDependency(r);

    // Trash expiry: the table's TTL deletes TRASH# items after 30 days; their S3 objects and
    // note versions are purged from the stream. Only TTL removals (the DynamoDB service
    // principal) of TRASH# items reach the function.
    const trashExpiryDlq = new sqs.Queue(this, 'TrashExpiryDlq', {
      retentionPeriod: Duration.days(14),
      enforceSSL: true,
    });
    const trashExpiryFn = new NodejsFunction(this, 'TrashExpiryFn', {
      entry: here('../../backend/src/handlers/trashExpiry.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 512,
      timeout: Duration.minutes(5),
      projectRoot: here('../..'),
      depsLockFilePath: here('../../pnpm-lock.yaml'),
      bundling: { format: OutputFormat.ESM, minify: true, sourceMap: true },
      environment: {
        TABLE_NAME: table.tableName,
        DATA_BUCKET: dataBucket.bucketName,
        NODE_OPTIONS: '--enable-source-maps',
      },
    });
    trashExpiryFn.addEventSource(
      new DynamoEventSource(table, {
        startingPosition: lambda.StartingPosition.TRIM_HORIZON,
        batchSize: 25,
        bisectBatchOnError: true,
        retryAttempts: 5,
        onFailure: new SqsDlq(trashExpiryDlq),
        filters: [
          lambda.FilterCriteria.filter({
            eventName: lambda.FilterRule.isEqual('REMOVE'),
            userIdentity: {
              type: lambda.FilterRule.isEqual('Service'),
              principalId: lambda.FilterRule.isEqual('dynamodb.amazonaws.com'),
            },
            dynamodb: { OldImage: { SK: { S: lambda.FilterRule.beginsWith('TRASH#') } } },
          }),
        ],
      }),
    );
    table.grantReadWriteData(trashExpiryFn);
    trashExpiryFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['s3:DeleteObject', 's3:DeleteObjectVersion'],
        resources: [dataBucket.arnForObjects('vaults/*')],
      }),
    );
    trashExpiryFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['s3:ListBucketVersions'],
        resources: [dataBucket.bucketArn],
      }),
    );

    // ---- web + cdn ----
    const webBucket = new s3.Bucket(this, 'WebBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    const spaRewrite = new cf.Function(this, 'SpaRewrite', {
      code: cf.FunctionCode.fromInline(
        spaRewriteCode(
          domain,
          legacy.map((l) => l.domain),
        ),
      ),
      runtime: cf.FunctionRuntime.JS_2_0,
    });

    const apiBehavior: cf.BehaviorOptions = {
      origin: new origins.HttpOrigin(`${api.apiId}.execute-api.${this.region}.amazonaws.com`),
      viewerProtocolPolicy: cf.ViewerProtocolPolicy.HTTPS_ONLY,
      allowedMethods: cf.AllowedMethods.ALLOW_ALL,
      // Never cache API responses: they are per-user.
      cachePolicy: cf.CachePolicy.CACHING_DISABLED,
      // Forwards Authorization (and everything but Host, which API Gateway needs to be its own).
      originRequestPolicy: cf.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
    };
    const dist = new cf.Distribution(this, 'Cdn', {
      domainNames: [domain, ...legacy.map((l) => l.domain)],
      certificate: cert,
      defaultRootObject: 'index.html',
      httpVersion: cf.HttpVersion.HTTP2_AND_3,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(webBucket),
        viewerProtocolPolicy: cf.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        functionAssociations: [
          { function: spaRewrite, eventType: cf.FunctionEventType.VIEWER_REQUEST },
        ],
      },
      // Separate behaviors keep these paths away from the SPA rewrite (default behavior only).
      // MCP: the server itself and its OAuth Protected Resource Metadata.
      additionalBehaviors: {
        '/api/*': apiBehavior,
        '/mcp': apiBehavior,
        '/.well-known/oauth-protected-resource*': apiBehavior,
      },
    });

    // ---- dns ----
    // The records an address was given stay with it when the stage moves (ids in `records`), and
    // the new address gets new ones: CloudFormation creates before it deletes, so handing an old
    // id to the new address would create a record that still exists.
    const appTarget = route53.RecordTarget.fromAlias(new targets.CloudFrontTarget(dist));
    const records = (id: string, z: route53.IHostedZone, name: string) => {
      const a = new route53.ARecord(this, `${id}A`, {
        zone: z,
        recordName: name,
        target: appTarget,
      });
      new route53.AaaaRecord(this, `${id}AAAA`, { zone: z, recordName: name, target: appTarget });
      return a;
    };
    const homeA = records(homeRecords, zone, domain);
    for (const l of legacy) records(l.records, l.zone, l.domain);

    if (props.authCustomDomain !== false) {
      // Cognito refuses a custom domain whose parent has no A record yet.
      const authDomainRes = pool.addDomain('AuthDomain', {
        customDomain: { domainName: authDomain, certificate: authCert },
      });
      authDomainRes.node.addDependency(homeA);
      new route53.ARecord(this, 'AuthA', {
        zone,
        recordName: authDomain,
        target: route53.RecordTarget.fromAlias(new targets.UserPoolDomainTarget(authDomainRes)),
      });
    }

    // ---- GitHub sign-in bridge (opt-in, see bin/stage.ts) ----
    if (props.github) {
      // Authorization state between /authorize and /callback; items expire on their own.
      const oidcState = new ddb.Table(this, 'GitHubOidcState', {
        partitionKey: { name: 'id', type: ddb.AttributeType.STRING },
        billingMode: ddb.BillingMode.PAY_PER_REQUEST,
        timeToLiveAttribute: 'expiresAt',
        removalPolicy,
      });
      // Signs the ID tokens Cognito receives; the private key never leaves KMS.
      const signingKey = new kms.Key(this, 'GitHubOidcSigningKey', {
        keySpec: kms.KeySpec.RSA_2048,
        keyUsage: kms.KeyUsage.SIGN_VERIFY,
        removalPolicy,
      });
      const githubSecret = `notes/${stage}/github-oauth`;
      const oidcFn = new NodejsFunction(this, 'GitHubOidcFn', {
        entry: here('../../backend/src/github-oidc/handler.ts'),
        handler: 'handler',
        runtime: lambda.Runtime.NODEJS_22_X,
        architecture: lambda.Architecture.ARM_64,
        memorySize: 256,
        timeout: Duration.seconds(15),
        // Unauthenticated routes: cap what a flood can cost.
        reservedConcurrentExecutions: 5,
        projectRoot: here('../..'),
        depsLockFilePath: here('../../pnpm-lock.yaml'),
        bundling: { format: OutputFormat.ESM, minify: true, sourceMap: true },
        environment: {
          GITHUB_OIDC_TABLE: oidcState.tableName,
          GITHUB_OIDC_KEY_ID: signingKey.keyId,
          GITHUB_OIDC_ISSUER: `https://${domain}/api/github-oidc`,
          GITHUB_COGNITO_CALLBACK: `https://${authDomain}/oauth2/idpresponse`,
          GITHUB_CLIENT_ID: SecretValue.secretsManager(githubSecret, {
            jsonField: 'clientId',
          }).unsafeUnwrap(),
          NODE_OPTIONS: '--enable-source-maps',
        },
      });
      oidcState.grantWriteData(oidcFn);
      signingKey.grant(oidcFn, 'kms:Sign');
      signingKey.grant(oidcFn, 'kms:GetPublicKey');
      const oidcInt = new HttpLambdaIntegration('GitHubOidcInt', oidcFn, {
        scopePermissionToRoute: false,
      });
      const oidcRoutes: [string, apigw.HttpMethod][] = [
        ['/api/github-oidc/.well-known/openid-configuration', GET],
        ['/api/github-oidc/jwks', GET],
        ['/api/github-oidc/authorize', GET],
        ['/api/github-oidc/callback', GET],
        ['/api/github-oidc/token', POST],
        ['/api/github-oidc/userinfo', GET],
      ];
      const oidcApiRoutes = oidcRoutes.flatMap(([path, method]) =>
        api.addRoutes({ path, methods: [method], integration: oidcInt }),
      );
      defaultStage.routeSettings = {
        ...(defaultStage.routeSettings as Record<string, unknown>),
        ...Object.fromEntries(
          throttle(
            oidcRoutes.map(([path, method]) => `${method} ${path}`),
            GITHUB_RATE,
            GITHUB_BURST,
          ),
        ),
      };
      for (const r of oidcApiRoutes) defaultStage.node.addDependency(r);
      // Register this as the OAuth app's callback URL on GitHub.
      new CfnOutput(this, 'GitHubOAuthCallback', {
        value: `https://${domain}/api/github-oidc/callback`,
      });
    }

    new CfnOutput(this, 'UserPoolId', { value: pool.userPoolId });
    new CfnOutput(this, 'UserPoolClientId', { value: client.userPoolClientId });
    new CfnOutput(this, 'WebBucketName', { value: webBucket.bucketName });
    new CfnOutput(this, 'DataBucketName', { value: dataBucket.bucketName });
    new CfnOutput(this, 'DistributionId', { value: dist.distributionId });
    new CfnOutput(this, 'AuthDomainName', { value: authDomain });
    new CfnOutput(this, 'McpClientId', { value: mcpClient.userPoolClientId });
    new CfnOutput(this, 'McpUrl', { value: mcpResource });
  }
}
