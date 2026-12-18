import { beforeEach, describe, expect, it } from 'vitest';
import { CLIENT, http, ISSUER, POOL, RESOURCE, rpc, SCOPE, token, world } from './mcp-harness';

beforeEach(() => {
  world();
});

const PRM_URL = 'https://notes.example/.well-known/oauth-protected-resource/mcp';
const challenge = `Bearer resource_metadata="${PRM_URL}", scope="${SCOPE}"`;

const post = (headers: Record<string, string>) =>
  http('POST', '/mcp', {
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  });

describe('protected resource metadata', () => {
  for (const path of [
    '/.well-known/oauth-protected-resource',
    '/.well-known/oauth-protected-resource/mcp',
  ]) {
    it(`GET ${path} needs no token and describes the resource`, async () => {
      const res = await http('GET', path);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/^application\/json/);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(JSON.parse(res.body)).toEqual({
        resource: RESOURCE,
        authorization_servers: [ISSUER],
        scopes_supported: [SCOPE],
        bearer_methods_supported: ['header'],
      });
      expect(ISSUER).toContain(POOL);
    });
  }
});

describe('bearer auth', () => {
  it('no token: 401 with the resource_metadata challenge', async () => {
    const res = await post({});
    expect(res.status).toBe(401);
    expect(JSON.parse(res.body)).toEqual({ error: 'unauthorized' });
    expect(res.headers['www-authenticate']).toBe(challenge);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('a non-Bearer authorization header counts as no token', async () => {
    const res = await post({ authorization: 'Basic dXNlcjpwYXNz' });
    expect(res.status).toBe(401);
    expect(res.headers['www-authenticate']).toBe(challenge);
  });

  const invalid: [string, () => string][] = [
    ['garbage', () => 'not-a-jwt'],
    ['another client (the web app)', () => token({ client_id: 'web-client' })],
    [
      'a real web/app access token (scope "openid email profile")',
      () => token({ client_id: 'web-client', scope: 'openid email profile' }),
    ],
    ['expired', () => token({ exp: Math.floor(Date.now() / 1000) - 60 })],
    ['an id token', () => token({ token_use: 'id' })],
    [
      'a real id token (aud = web client, no scope, no client_id)',
      () =>
        token({
          token_use: 'id',
          aud: 'web-client',
          client_id: undefined,
          scope: undefined,
          email: 'a@example.com',
        }),
    ],
    [
      'an id token of the MCP client (aud = MCP client, no scope)',
      () => token({ token_use: 'id', aud: CLIENT, client_id: undefined, scope: undefined }),
    ],
    ['an access token whose aud is another resource', () => token({ aud: 'https://elsewhere' })],
    ['another pool', () => token({ iss: `https://cognito-idp.us-east-1.amazonaws.com/x_Y` })],
    ['no sub', () => token({ sub: undefined })],
  ];
  for (const [name, mk] of invalid) {
    it(`${name}: 401 invalid_token`, async () => {
      const res = await post({ authorization: `Bearer ${mk()}` });
      expect(res.status).toBe(401);
      expect(JSON.parse(res.body)).toEqual({ error: 'unauthorized' });
      expect(res.headers['www-authenticate']).toBe(`${challenge}, error="invalid_token"`);
    });
  }

  it('valid token without the MCP scope: 403 insufficient_scope', async () => {
    const res = await post({ authorization: `Bearer ${token({ scope: 'openid' })}` });
    expect(res.status).toBe(403);
    expect(JSON.parse(res.body)).toEqual({ error: 'insufficient_scope' });
    expect(res.headers['www-authenticate']).toBe(`${challenge}, error="insufficient_scope"`);
  });

  it('MCP client token with no scope claim at all: 403 insufficient_scope', async () => {
    const res = await post({ authorization: `Bearer ${token({ scope: undefined })}` });
    expect(res.status).toBe(403);
    expect(res.headers['www-authenticate']).toBe(`${challenge}, error="insufficient_scope"`);
  });

  it('an access token whose aud is the MCP resource gets through', async () => {
    const res = await post({ authorization: `Bearer ${token({ aud: RESOURCE })}` });
    expect(res.status).toBe(200);
  });

  it('a valid token gets through; the header name is case-insensitive', async () => {
    const res = await post({ Authorization: `Bearer ${token()}` });
    expect(res.status).toBe(200);
    expect(CLIENT).toBe(process.env.MCP_CLIENT_ID);
  });
});

describe('routing', () => {
  for (const method of ['GET', 'DELETE']) {
    it(`${method} /mcp: 405, Allow: POST (no SSE stream, no sessions)`, async () => {
      const res = await http(method, '/mcp', { headers: { authorization: `Bearer ${token()}` } });
      expect(res.status).toBe(405);
      expect(res.headers.allow).toBe('POST');
    });
  }

  it('unknown path: 404', async () => {
    const res = await http('GET', '/nope');
    expect(res.status).toBe(404);
  });
});

describe('MCP over Streamable HTTP (stateless, JSON responses)', () => {
  it('initialize: server info, tools capability and instructions', async () => {
    const res = await rpc('initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'test', version: '1' },
    });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    const result = res.json.result as {
      serverInfo: { name: string; title?: string };
      capabilities: { tools?: unknown };
      instructions: string;
    };
    expect(result.serverInfo).toMatchObject({ name: 'assistant', title: 'My Assistant' });
    expect(result.capabilities.tools).toBeDefined();
    expect(result.instructions).toMatch(/expected_version/);
    expect(result.instructions).toMatch(/library/i);
  });

  for (const base64 of [false, true]) {
    it(`a JSON-RPC batch is refused with 400 -32600${base64 ? ' (base64 body)' : ''}`, async () => {
      const res = await http('POST', '/mcp', {
        headers: {
          authorization: `Bearer ${token()}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2025-11-25',
        },
        body: JSON.stringify([
          { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
          { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
        ]),
        base64,
      });
      expect(res.status).toBe(400);
      expect(res.headers['content-type']).toMatch(/^application\/json/);
      expect(JSON.parse(res.body)).toEqual({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Batch requests are not supported' },
      });
    });
  }

  it('a batch without a token is still a 401', async () => {
    const res = await http('POST', '/mcp', {
      headers: { 'content-type': 'application/json' },
      body: '[]',
    });
    expect(res.status).toBe(401);
  });

  it('a base64-encoded body (API Gateway binary payloads) is decoded', async () => {
    const res = await rpc('tools/list', {}, { base64: true });
    expect(res.status).toBe(200);
    expect(Array.isArray((res.json.result as { tools: unknown[] }).tools)).toBe(true);
  });
});
