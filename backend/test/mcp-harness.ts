/**
 * MCP test helpers on top of the in-memory harness: RS256 access tokens signed with a local key
 * whose JWKS is pre-cached in the handler's real CognitoJwtVerifier (no network), API Gateway v2
 * events for the MCP Lambda, and JSON-RPC / tools/call shortcuts.
 */
import { createSign, generateKeyPairSync, randomUUID } from 'node:crypto';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';

export const POOL = 'us-east-1_TESTPOOL';
export const CLIENT = 'mcp-client-id';
export const SCOPE = 'https://notes.example/mcp/notes';
export const RESOURCE = 'https://notes.example/mcp';
export const ISSUER = `https://cognito-idp.us-east-1.amazonaws.com/${POOL}`;

process.env.USER_POOL_ID = POOL;
process.env.MCP_CLIENT_ID = CLIENT;
process.env.MCP_SCOPE = SCOPE;
process.env.MCP_RESOURCE = RESOURCE;

// The in-memory table/bucket/queue (sets the shared env vars first).
const harness = await import('./harness');
export const { call, mkNote, world } = harness;
export type { World } from './harness';

const { handler } = await import('../src/handlers/mcp');
const { ddb, TABLE } = await import('../src/db/client');
const { PutCommand } = await import('@aws-sdk/lib-dynamodb');
const { jwtVerifier } = await import('../src/mcp/auth');

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const KID = 'test-kid';
jwtVerifier().cacheJwks({
  keys: [
    { ...publicKey.export({ format: 'jwk' }), kty: 'RSA', kid: KID, alg: 'RS256', use: 'sig' },
  ],
});

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');

/** A Cognito-shaped access token for `sub` (claims overridable; undefined drops a claim). */
export function token(over: Record<string, unknown> = {}): string {
  const now = Math.floor(Date.now() / 1000);
  const claims: Record<string, unknown> = {
    sub: 'u1',
    iss: ISSUER,
    client_id: CLIENT,
    token_use: 'access',
    scope: `openid ${SCOPE}`,
    auth_time: now - 10,
    iat: now - 10,
    exp: now + 3600,
    jti: randomUUID(),
    username: 'google_1',
    ...over,
  };
  // One Claude connection per user by default (see tool(), which approves it).
  if (!('origin_jti' in over)) claims.origin_jti = `conn-${String(claims.sub)}`;
  for (const [k, v] of Object.entries(claims)) if (v === undefined) delete claims[k];
  const head = b64({ alg: 'RS256', kid: KID });
  const body = b64(claims);
  const sig = createSign('RSA-SHA256').update(`${head}.${body}`).sign(privateKey, 'base64url');
  return `${head}.${body}.${sig}`;
}

export type HttpRes = { status: number; headers: Record<string, string>; body: string };

export async function http(
  method: string,
  path: string,
  o: { headers?: Record<string, string>; body?: string; base64?: boolean } = {},
): Promise<HttpRes> {
  const body = o.body === undefined ? undefined : o.base64 ? b64raw(o.body) : o.body;
  const event = {
    version: '2.0',
    routeKey: `${method} ${path}`,
    rawPath: path,
    rawQueryString: '',
    headers: { host: 'api.notes.example', ...o.headers },
    body,
    isBase64Encoded: !!o.base64,
    requestContext: { http: { method, path }, requestId: 'r1' },
  } as unknown as APIGatewayProxyEventV2;
  const res = (await handler(event)) as {
    statusCode: number;
    headers?: Record<string, string>;
    body?: string;
  };
  return { status: res.statusCode, headers: res.headers ?? {}, body: res.body ?? '' };
}

function b64raw(s: string): string {
  return Buffer.from(s, 'utf8').toString('base64');
}

let rpcId = 0;

/** One JSON-RPC request through the handler, as an MCP client would POST it. */
export async function rpc(
  method: string,
  params: Record<string, unknown> = {},
  o: { sub?: string; bearer?: string; base64?: boolean } = {},
): Promise<HttpRes & { json: Record<string, unknown> }> {
  const res = await http('POST', '/mcp', {
    headers: {
      authorization: `Bearer ${o.bearer ?? token({ sub: o.sub ?? 'u1' })}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-11-25',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
    base64: o.base64,
  });
  return { ...res, json: res.body ? JSON.parse(res.body) : {} };
}

export type ToolRes = {
  isError: boolean;
  text: string;
  // biome-ignore lint/suspicious/noExplicitAny: test convenience
  json: any;
};

/** Stores `sub`'s default connection (token()'s origin_jti) as approved, unless it exists. */
export async function approveDefaultConnection(sub: string): Promise<void> {
  const id = `conn-${sub}`;
  try {
    await ddb.send(
      new PutCommand({
        TableName: TABLE,
        Item: {
          PK: `USER#${sub}`,
          SK: `MCPCONN#${id}`,
          type: 'McpConn',
          id,
          userId: sub,
          status: 'approved',
          createdAt: new Date().toISOString(),
          approvedAt: new Date().toISOString(),
        },
        ConditionExpression: 'attribute_not_exists(PK)',
      }),
    );
  } catch (err) {
    if ((err as { name?: string }).name !== 'ConditionalCheckFailedException') throw err;
  }
}

/**
 * tools/call as `sub`'s default (approved) connection; `json` is the text content parsed as
 * JSON when it is JSON.
 */
export async function tool(
  name: string,
  args: Record<string, unknown>,
  sub = 'u1',
): Promise<ToolRes> {
  await approveDefaultConnection(sub);
  const res = await rpc('tools/call', { name, arguments: args }, { sub });
  if (res.status !== 200) throw new Error(`tools/call ${name}: HTTP ${res.status} ${res.body}`);
  const result = res.json.result as
    | { isError?: boolean; content: { type: string; text: string }[] }
    | undefined;
  if (!result) throw new Error(`tools/call ${name}: ${res.body}`);
  const text = result.content.map((c) => c.text).join('\n');
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { isError: result.isError === true, text, json };
}
