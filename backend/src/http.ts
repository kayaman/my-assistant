import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyResultV2 } from 'aws-lambda';

export function json(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): APIGatewayProxyResultV2 {
  return {
    statusCode: status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
    body: JSON.stringify(body),
  };
}

export function empty(status: number): APIGatewayProxyResultV2 {
  return { statusCode: status, headers: { 'cache-control': 'no-store' } };
}

/** Thrown anywhere in a request; the router turns it into `{ error, ...extra }` with `status`. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly error: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(error);
  }
}

/** Claims from the Cognito access token, already validated by the API Gateway JWT authorizer. */
export function claims(event: APIGatewayProxyEventV2WithJWTAuthorizer): {
  sub: string;
  username: string;
} {
  const c = event.requestContext.authorizer.jwt.claims;
  return { sub: String(c.sub), username: String(c.username) };
}

/** JSON object request body; 400 when missing, malformed or not an object. */
export function readJson(event: APIGatewayProxyEventV2WithJWTAuthorizer): Record<string, unknown> {
  if (!event.body) throw new HttpError(400, 'invalid_json');
  const raw = event.isBase64Encoded
    ? Buffer.from(event.body, 'base64').toString('utf8')
    : event.body;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'invalid_json');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, 'invalid_json');
  }
  return parsed as Record<string, unknown>;
}

/** If-Match as a version number. Accepts `"3"`, `3` and `W/"3"`; 428 when absent, 400 when garbage. */
export function ifMatch(event: APIGatewayProxyEventV2WithJWTAuthorizer): number {
  const v = optionalIfMatch(event);
  if (v === undefined) throw new HttpError(428, 'if_match_required');
  return v;
}

/** Same parser as `ifMatch`, but an absent (or blank) header yields `undefined` instead of 428. */
export function optionalIfMatch(
  event: APIGatewayProxyEventV2WithJWTAuthorizer,
): number | undefined {
  const h = event.headers ?? {};
  const raw = h['if-match'] ?? Object.entries(h).find(([k]) => k.toLowerCase() === 'if-match')?.[1];
  if (raw === undefined || raw.trim() === '') return undefined;
  const m = /^(?:W\/)?"?(\d{1,15})"?$/.exec(raw.trim());
  if (!m) throw new HttpError(400, 'invalid_if_match');
  return Number(m[1]);
}
