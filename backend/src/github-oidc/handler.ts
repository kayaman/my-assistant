import { createPublicKey } from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { GetPublicKeyCommand, KMSClient, SignCommand } from '@aws-sdk/client-kms';
import { DeleteCommand, DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';
import {
  type BridgeConfig,
  type BridgeDependencies,
  bridge,
  type GitHubUser,
  randomValue,
} from './bridge';

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const kms = new KMSClient({});
const table = process.env.GITHUB_OIDC_TABLE ?? '';
const keyId = process.env.GITHUB_OIDC_KEY_ID ?? '';
const config: BridgeConfig = {
  issuer: process.env.GITHUB_OIDC_ISSUER ?? '',
  clientId: process.env.GITHUB_CLIENT_ID ?? '',
  cognitoCallback: process.env.GITHUB_COGNITO_CALLBACK ?? '',
  keyId,
};

const headers = (accessToken: string) => ({
  accept: 'application/vnd.github+json',
  authorization: `Bearer ${accessToken}`,
  'user-agent': 'assistant-mcp-github-signin',
  'x-github-api-version': '2022-11-28',
});

export async function githubUser(accessToken: string): Promise<GitHubUser | undefined> {
  if (!accessToken || accessToken.length > 4096) return undefined;
  const [user, emails] = await Promise.all([
    fetch('https://api.github.com/user', {
      headers: headers(accessToken),
      signal: AbortSignal.timeout(6000),
    }),
    fetch('https://api.github.com/user/emails', {
      headers: headers(accessToken),
      signal: AbortSignal.timeout(6000),
    }),
  ]);
  if (!user.ok || !emails.ok) return undefined;
  const profile: unknown = await user.json();
  const addresses: unknown = await emails.json();
  if (!profile || typeof profile !== 'object' || !Array.isArray(addresses)) return undefined;
  const p = profile as Record<string, unknown>;
  const email = addresses.find(
    (a) => a && typeof a === 'object' && a.primary === true && a.verified === true,
  );
  if (
    !Number.isSafeInteger(p.id) ||
    (p.id as number) <= 0 ||
    !email ||
    typeof email.email !== 'string' ||
    !email.email ||
    email.email.length > 320
  )
    return undefined;
  const trimmedName = typeof p.name === 'string' ? p.name.trim() : '';
  const name = trimmedName || p.login;
  return {
    sub: String(p.id),
    email: email.email,
    name: typeof name === 'string' ? name.slice(0, 256) : email.email,
  };
}

let cachedPublicKey: JsonWebKey | undefined;
const deps: BridgeDependencies = {
  now: () => Math.floor(Date.now() / 1000),
  random: randomValue,
  put: async (item) => {
    await ddb.send(
      new PutCommand({
        TableName: table,
        Item: item,
        ConditionExpression: 'attribute_not_exists(id)',
      }),
    );
  },
  take: async (id, now) => {
    try {
      const { Attributes } = await ddb.send(
        new DeleteCommand({
          TableName: table,
          Key: { id },
          ConditionExpression: 'attribute_exists(id) AND expiresAt > :now',
          ExpressionAttributeValues: { ':now': now },
          ReturnValues: 'ALL_OLD',
        }),
      );
      return Attributes as Awaited<ReturnType<BridgeDependencies['take']>>;
    } catch (e) {
      if ((e as { name?: string }).name === 'ConditionalCheckFailedException') return undefined;
      throw e;
    }
  },
  exchange: async (code, verifier, secret) => {
    const body = new URLSearchParams({
      client_id: config.clientId,
      client_secret: secret,
      code,
      code_verifier: verifier,
      redirect_uri: `${config.issuer}/callback`,
    });
    const result = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(6000),
    });
    if (!result.ok) return undefined;
    const data: unknown = await result.json();
    if (!data || typeof data !== 'object') return undefined;
    const token = (data as Record<string, unknown>).access_token;
    return typeof token === 'string' && token.length <= 4096 ? token : undefined;
  },
  user: githubUser,
  publicKey: async () => {
    if (!cachedPublicKey) {
      const { PublicKey } = await kms.send(new GetPublicKeyCommand({ KeyId: keyId }));
      if (!PublicKey) throw new Error('Public key unavailable');
      cachedPublicKey = createPublicKey({
        key: Buffer.from(PublicKey),
        format: 'der',
        type: 'spki',
      }).export({ format: 'jwk' });
    }
    return cachedPublicKey;
  },
  sign: async (input) => {
    const { Signature } = await kms.send(
      new SignCommand({
        KeyId: keyId,
        Message: input,
        MessageType: 'RAW',
        SigningAlgorithm: 'RSASSA_PKCS1_V1_5_SHA_256',
      }),
    );
    if (!Signature) throw new Error('Signing failed');
    return Signature;
  },
};

function header(headers: Record<string, string | undefined>, name: string): string | undefined {
  return headers[name] ?? Object.entries(headers).find(([k]) => k.toLowerCase() === name)?.[1];
}

export async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
  try {
    if (!table || !keyId || !config.issuer || !config.clientId || !config.cognitoCallback)
      throw new Error('GitHub OIDC bridge is not configured');
    const body =
      event.isBase64Encoded && event.body
        ? Buffer.from(event.body, 'base64').toString('utf8')
        : event.body;
    const reqHeaders = event.headers ?? {};
    return await bridge(config, deps, {
      method: event.requestContext.http.method,
      path: event.rawPath,
      query: event.rawQueryString ?? '',
      body,
      authorization: header(reqHeaders, 'authorization'),
      contentType: header(reqHeaders, 'content-type'),
    });
  } catch (err) {
    // Never log requests, OAuth codes, secrets, GitHub responses or provider access tokens.
    const name = err instanceof Error ? err.name : 'UnknownError';
    console.error('GitHub OIDC bridge request failed:', name);
    return {
      statusCode: 500,
      headers: { 'cache-control': 'no-store', 'content-type': 'application/json' },
      body: JSON.stringify({ error: 'server_error' }),
    };
  }
}
