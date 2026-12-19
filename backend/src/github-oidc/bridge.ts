import { createHash, randomBytes } from 'node:crypto';

/** A deliberately narrow OIDC provider: one confidential Cognito client and GitHub login. */
export type BridgeConfig = {
  issuer: string;
  clientId: string;
  cognitoCallback: string;
  keyId: string;
};

export type Pending = {
  id: string;
  expiresAt: number;
  kind: 'state' | 'code';
  cognitoState?: string;
  nonce?: string;
  verifier: string;
  githubCode?: string;
  challenge?: string;
};

export type GitHubUser = { sub: string; email: string; name: string };

export type BridgeDependencies = {
  now: () => number;
  random: () => string;
  put: (item: Pending) => Promise<void>;
  /** Atomically consumes an unexpired record; TTL deletion alone is not an expiry check. */
  take: (id: string, now: number) => Promise<Pending | undefined>;
  exchange: (code: string, verifier: string, secret: string) => Promise<string | undefined>;
  user: (accessToken: string) => Promise<GitHubUser | undefined>;
  publicKey: () => Promise<JsonWebKey>;
  sign: (input: Uint8Array) => Promise<Uint8Array>;
};

export type BridgeRequest = {
  method: string;
  path: string;
  query: string;
  body?: string;
  authorization?: string;
  contentType?: string;
};

export type BridgeResponse = { statusCode: number; headers: Record<string, string>; body: string };

const json = (statusCode: number, value: unknown): BridgeResponse => ({
  statusCode,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  body: JSON.stringify(value),
});

const redirect = (url: string): BridgeResponse => ({
  statusCode: 302,
  headers: { location: url, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
  body: '',
});

const error = (code = 'invalid_request') => json(400, { error: code });
const digest = (s: string) => createHash('sha256').update(s).digest('base64url');
export const randomValue = () => randomBytes(32).toString('base64url');
const validRandom = (s: string) => /^[A-Za-z0-9_-]{43}$/.test(s);
const one = (params: URLSearchParams, name: string) => {
  const all = params.getAll(name);
  const first = all[0];
  return all.length === 1 && first !== undefined && first.length <= 2048 ? first : undefined;
};

function authorize(config: BridgeConfig, deps: BridgeDependencies, params: URLSearchParams) {
  const clientId = one(params, 'client_id');
  const state = one(params, 'state');
  const nonce = one(params, 'nonce');
  const challenge = one(params, 'code_challenge');
  const challengeMethod = one(params, 'code_challenge_method');
  const scope = one(params, 'scope');
  if (
    clientId !== config.clientId ||
    one(params, 'redirect_uri') !== config.cognitoCallback ||
    one(params, 'response_type') !== 'code' ||
    !state ||
    !scope?.split(/\s+/).includes('openid') ||
    (params.has('nonce') && !nonce) ||
    (params.has('code_challenge') &&
      (!challenge || !validRandom(challenge) || challengeMethod !== 'S256')) ||
    (!challenge && params.has('code_challenge_method'))
  )
    return Promise.resolve(error());

  const githubState = deps.random();
  const verifier = deps.random();
  const u = new URL('https://github.com/login/oauth/authorize');
  u.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: `${config.issuer}/callback`,
    scope: 'read:user user:email',
    state: githubState,
    code_challenge: digest(verifier),
    code_challenge_method: 'S256',
  }).toString();
  return deps
    .put({
      id: `state#${digest(githubState)}`,
      kind: 'state',
      expiresAt: deps.now() + 300,
      cognitoState: state,
      verifier,
      ...(nonce ? { nonce } : {}),
      ...(challenge ? { challenge } : {}),
    })
    .then(() => redirect(u.toString()));
}

async function callback(config: BridgeConfig, deps: BridgeDependencies, params: URLSearchParams) {
  const state = one(params, 'state');
  if (!state || !validRandom(state)) return error();
  const pending = await deps.take(`state#${digest(state)}`, deps.now());
  if (pending?.kind !== 'state' || !pending.cognitoState) return error();
  const target = new URL(config.cognitoCallback);
  target.searchParams.set('state', pending.cognitoState);
  const githubCode = one(params, 'code');
  if (!githubCode || params.has('error')) {
    target.searchParams.set('error', 'access_denied');
    return redirect(target.toString());
  }
  const code = deps.random();
  await deps.put({
    ...pending,
    id: `code#${digest(code)}`,
    kind: 'code',
    githubCode,
    expiresAt: deps.now() + 120,
  });
  target.searchParams.set('code', code);
  return redirect(target.toString());
}

async function token(config: BridgeConfig, deps: BridgeDependencies, request: BridgeRequest) {
  if (
    !request.contentType?.toLowerCase().startsWith('application/x-www-form-urlencoded') ||
    !request.body ||
    request.body.length > 8192
  )
    return error();
  const form = new URLSearchParams(request.body);
  const code = one(form, 'code');
  const secret = one(form, 'client_secret');
  if (
    one(form, 'grant_type') !== 'authorization_code' ||
    one(form, 'client_id') !== config.clientId ||
    one(form, 'redirect_uri') !== config.cognitoCallback ||
    !secret ||
    !code ||
    !validRandom(code)
  ) {
    return error();
  }
  const pending = await deps.take(`code#${digest(code)}`, deps.now());
  if (pending?.kind !== 'code' || !pending.githubCode) return error('invalid_grant');
  if (pending.challenge) {
    const verifier = one(form, 'code_verifier');
    if (
      !verifier ||
      !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) ||
      digest(verifier) !== pending.challenge
    )
      return error('invalid_grant');
  }
  // GitHub validates the client secret against this app while redeeming its one-use code.
  const accessToken = await deps.exchange(pending.githubCode, pending.verifier, secret);
  if (!accessToken) return error('invalid_grant');
  const user = await deps.user(accessToken);
  if (!user) return error('invalid_grant');
  const now = deps.now();
  const header = Buffer.from(
    JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: config.keyId }),
  ).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      iss: config.issuer,
      aud: config.clientId,
      sub: user.sub,
      iat: now,
      exp: now + 300,
      ...(pending.nonce ? { nonce: pending.nonce } : {}),
    }),
  ).toString('base64url');
  const input = `${header}.${payload}`;
  const signature = await deps.sign(Buffer.from(input));
  return json(200, {
    access_token: accessToken,
    token_type: 'Bearer',
    expires_in: 300,
    scope: 'openid email profile',
    id_token: `${input}.${Buffer.from(signature).toString('base64url')}`,
  });
}

/** No caller-supplied host, redirect destination, or key is trusted. */
export async function bridge(
  config: BridgeConfig,
  deps: BridgeDependencies,
  request: BridgeRequest,
) {
  const base = new URL(config.issuer).pathname;
  const route = request.path.startsWith(`${base}/`) ? request.path.slice(base.length) : '';
  if (request.method === 'GET' && route === '/.well-known/openid-configuration') {
    return json(200, {
      issuer: config.issuer,
      authorization_endpoint: `${config.issuer}/authorize`,
      token_endpoint: `${config.issuer}/token`,
      userinfo_endpoint: `${config.issuer}/userinfo`,
      jwks_uri: `${config.issuer}/jwks`,
      response_types_supported: ['code'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['RS256'],
      token_endpoint_auth_methods_supported: ['client_secret_post'],
      scopes_supported: ['openid', 'email', 'profile'],
    });
  }
  if (request.method === 'GET' && route === '/jwks') {
    const key = await deps.publicKey();
    return json(200, { keys: [{ ...key, kid: config.keyId, use: 'sig', alg: 'RS256' }] });
  }
  if (request.method === 'GET' && route === '/authorize')
    return authorize(config, deps, new URLSearchParams(request.query));
  if (request.method === 'GET' && route === '/callback')
    return callback(config, deps, new URLSearchParams(request.query));
  if (request.method === 'POST' && route === '/token') return token(config, deps, request);
  if (request.method === 'GET' && route === '/userinfo') {
    const match = /^Bearer ([^\s]+)$/i.exec(request.authorization ?? '');
    const user = match?.[1] ? await deps.user(match[1]) : undefined;
    if (!user) return json(401, { error: 'invalid_token' });
    return json(200, { sub: user.sub, email: user.email, email_verified: true, name: user.name });
  }
  return json(404, { error: 'not_found' });
}
