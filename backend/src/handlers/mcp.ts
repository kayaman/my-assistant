/**
 * McpFn: the remote MCP server (Streamable HTTP, stateless, JSON responses) and its OAuth
 * Protected Resource Metadata. These routes have no API Gateway JWT authorizer: the function
 * checks the bearer token itself (mcp/auth.ts) so it can answer with the WWW-Authenticate
 * challenge MCP clients use to discover the authorization server.
 *
 *   GET          /.well-known/oauth-protected-resource[/mcp]  -> metadata JSON (no token)
 *   POST         /mcp                                         -> JSON-RPC (bearer token)
 *   GET, DELETE  /mcp                                         -> 405 (no SSE stream, no sessions)
 */
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server';
import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';
import { json } from '../http';
import { authenticate, protectedResourceMetadata } from '../mcp/auth';
import { createMcpServer } from '../mcp/server';

const PRM_PATHS = new Set([
  '/.well-known/oauth-protected-resource',
  '/.well-known/oauth-protected-resource/mcp',
]);

function headerOf(event: APIGatewayProxyEventV2, name: string): string | undefined {
  const h = event.headers ?? {};
  return h[name] ?? Object.entries(h).find(([k]) => k.toLowerCase() === name)?.[1];
}

/** The API Gateway v2 event as a fetch Request (base64 bodies decoded). */
export function toRequest(event: APIGatewayProxyEventV2): Request {
  const headers = new Headers();
  for (const [k, v] of Object.entries(event.headers ?? {})) if (v !== undefined) headers.set(k, v);
  if (event.cookies?.length) headers.set('cookie', event.cookies.join('; '));
  const host = headerOf(event, 'host') ?? 'localhost';
  const qs = event.rawQueryString ? `?${event.rawQueryString}` : '';
  const method = event.requestContext.http.method;
  const body =
    event.body === undefined || method === 'GET' || method === 'HEAD'
      ? undefined
      : event.isBase64Encoded
        ? Buffer.from(event.body, 'base64')
        : event.body;
  return new Request(`https://${host}${event.rawPath}${qs}`, { method, headers, body });
}

/** The fetch Response as an API Gateway v2 result (text body; JSON-response mode only). */
export async function fromResponse(res: Response): Promise<APIGatewayProxyResultV2> {
  const headers: Record<string, string> = {};
  res.headers.forEach((v, k) => {
    headers[k] = v;
  });
  headers['cache-control'] = 'no-store';
  const body = await res.text();
  return { statusCode: res.status, headers, ...(body ? { body } : {}) };
}

/** A JSON array body (JSON-RPC batch). Unparseable bodies are left to the transport. */
function isBatch(event: APIGatewayProxyEventV2): boolean {
  if (!event.body) return false;
  const text = event.isBase64Encoded
    ? Buffer.from(event.body, 'base64').toString('utf8')
    : event.body;
  try {
    return Array.isArray(JSON.parse(text));
  } catch {
    return false;
  }
}

async function mcp(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
  const auth = await authenticate(headerOf(event, 'authorization'));
  if (!auth.ok) {
    return json(
      auth.status,
      { error: auth.error },
      auth.challenge ? { 'www-authenticate': auth.challenge } : {},
    );
  }
  if (isBatch(event)) {
    // The 2025-06-18+ protocol has no batches; one stateless request each keeps limits simple.
    return json(400, {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'Batch requests are not supported' },
    });
  }
  const server = createMcpServer(auth.sub, auth.originJti);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  try {
    await server.connect(transport);
    const res = await transport.handleRequest(toRequest(event), {
      authInfo: {
        token: auth.token,
        clientId: auth.clientId,
        scopes: auth.scopes,
        ...(auth.exp ? { expiresAt: auth.exp } : {}),
        extra: { sub: auth.sub },
      },
    });
    return await fromResponse(res);
  } finally {
    await server.close().catch((e) => console.warn('mcp server close failed', e));
  }
}

export async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
  const method = event.requestContext?.http?.method ?? '';
  const path = (event.rawPath ?? '').replace(/(.)\/+$/, '$1');
  try {
    if (PRM_PATHS.has(path)) {
      if (method !== 'GET') return json(405, { error: 'method_not_allowed' }, { allow: 'GET' });
      return json(200, protectedResourceMetadata());
    }
    if (path === '/mcp') {
      if (method !== 'POST') return json(405, { error: 'method_not_allowed' }, { allow: 'POST' });
      return await mcp(event);
    }
    return json(404, { error: 'not_found' });
  } catch (err) {
    console.error(err);
    return json(500, { error: 'internal' });
  }
}
