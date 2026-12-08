/**
 * MCP resource-server side of OAuth: the Protected Resource Metadata document (RFC 9728) and
 * bearer access-token checks. Cognito is the authorization server; the MCP client is a
 * dedicated pre-registered app client, so a token is accepted only when it is a Cognito access
 * token of this pool, issued to MCP_CLIENT_ID and carrying MCP_SCOPE. Tokens of the web/app
 * clients are refused here (and MCP tokens are refused by the API's JWT authorizer).
 */
import { CognitoJwtVerifier } from 'aws-jwt-verify';
import { FetchError, JwtBaseError } from 'aws-jwt-verify/error';

type Config = { poolId: string; region: string; clientId: string; scope: string; resource: string };

function config(): Config {
  const need = (name: string) => {
    const v = process.env[name];
    if (!v) throw new Error(`${name} is not set`);
    return v;
  };
  const poolId = need('USER_POOL_ID');
  return {
    poolId,
    // The pool id is '<region>_<id>'; AWS_REGION is the Lambda's (same region).
    region: poolId.split('_')[0] || need('AWS_REGION'),
    clientId: need('MCP_CLIENT_ID'),
    scope: need('MCP_SCOPE'),
    resource: need('MCP_RESOURCE'),
  };
}

/** RFC 9728 metadata URL for the resource: path-inserted after the well-known prefix. */
export function metadataUrl(resource: string): string {
  const u = new URL(resource);
  const path = u.pathname.replace(/\/+$/, '');
  return `${u.origin}/.well-known/oauth-protected-resource${path}`;
}

export function protectedResourceMetadata() {
  const c = config();
  return {
    resource: c.resource,
    authorization_servers: [`https://cognito-idp.${c.region}.amazonaws.com/${c.poolId}`],
    scopes_supported: [c.scope],
    bearer_methods_supported: ['header'],
  };
}

type Verifier = ReturnType<typeof makeVerifier>;
const makeVerifier = (c: Config) =>
  CognitoJwtVerifier.create({
    userPoolId: c.poolId,
    tokenUse: 'access',
    clientId: c.clientId,
    // The scope is checked after verify(): the library checks it before token_use and
    // client_id, so tokens of the web/app clients would get 403 instead of 401.
    scope: null,
  });

let cached: { key: string; verifier: Verifier } | undefined;

/** One verifier per warm Lambda (it caches the pool's JWKS). */
export function jwtVerifier(): Verifier {
  const c = config();
  const key = `${c.poolId}|${c.clientId}`;
  if (cached?.key !== key) cached = { key, verifier: makeVerifier(c) };
  return cached.verifier;
}

export type AuthResult =
  | {
      ok: true;
      sub: string;
      token: string;
      scopes: string[];
      clientId: string;
      exp?: number;
      /** Same for every token of one sign-in (refreshes included): the Claude connection. */
      originJti?: string;
    }
  | {
      ok: false;
      status: 401 | 403 | 503;
      error: 'unauthorized' | 'insufficient_scope' | 'unavailable';
      challenge?: string;
    };

/** WWW-Authenticate value for a refused request (RFC 6750 + MCP's resource_metadata). */
function challenge(code?: 'invalid_token' | 'insufficient_scope'): string {
  const c = config();
  const base = `Bearer resource_metadata="${metadataUrl(c.resource)}", scope="${c.scope}"`;
  return code ? `${base}, error="${code}"` : base;
}

/** Checks `Authorization: Bearer <access token>`. */
export async function authenticate(authorization: string | undefined): Promise<AuthResult> {
  const m = /^Bearer[ ]+(\S+)\s*$/i.exec(authorization ?? '');
  if (!m?.[1]) return { ok: false, status: 401, error: 'unauthorized', challenge: challenge() };
  const token = m[1];
  const invalid: AuthResult = {
    ok: false,
    status: 401,
    error: 'unauthorized',
    challenge: challenge('invalid_token'),
  };
  try {
    const p = await jwtVerifier().verify(token);
    if (typeof p.sub !== 'string' || !p.sub) return invalid;
    // Cognito access tokens carry no aud unless bound to a resource: then it must be ours.
    const aud = (p as { aud?: unknown }).aud;
    if (aud !== undefined) {
      const auds = Array.isArray(aud) ? aud : [aud];
      if (!auds.includes(config().resource)) return invalid;
    }
    const scopes = typeof p.scope === 'string' ? p.scope.split(' ').filter(Boolean) : [];
    if (!scopes.includes(config().scope)) {
      return {
        ok: false,
        status: 403,
        error: 'insufficient_scope',
        challenge: challenge('insufficient_scope'),
      };
    }
    const originJti = typeof p.origin_jti === 'string' && p.origin_jti ? p.origin_jti : undefined;
    return {
      ok: true,
      sub: p.sub,
      token,
      scopes,
      clientId: String(p.client_id),
      exp: p.exp,
      ...(originJti ? { originJti } : {}),
    };
  } catch (err) {
    if (err instanceof FetchError) {
      // The pool's JWKS could not be fetched: our problem, not the token's.
      console.error('jwks fetch failed', err);
      return { ok: false, status: 503, error: 'unavailable' };
    }
    if (!(err instanceof JwtBaseError)) {
      console.error('token verification failed unexpectedly', err);
    }
    return invalid;
  }
}
