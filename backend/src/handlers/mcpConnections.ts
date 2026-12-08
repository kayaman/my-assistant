import type { McpConnectionRes, McpConnectionsRes } from '@notes/core';
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyResultV2 } from 'aws-lambda';
import { isDeleted } from '../db/guards';
import { HttpError, json } from '../http';
import { approve, listConnections, revoke } from '../repo/mcpConnections';

type Ctx = {
  event: APIGatewayProxyEventV2WithJWTAuthorizer;
  sub: string;
  params: Record<string, string>;
};
type Route = (c: Ctx) => Promise<APIGatewayProxyResultV2>;

const connection = (c: Ctx) => c.params.connectionId ?? '';

/**
 * Approving / revoking Claude (MCP) connections (packages/core/src/api.ts "MCP connections"),
 * spread into the router in handlers/api.ts. Per user, no vault: the caller's own only.
 */
export const mcpConnectionRoutes: Record<string, Route> = {
  'GET /api/mcp/connections': async (c) => {
    // A success would skip the router's tombstone check (handlers/api.ts refusal).
    if (await isDeleted(c.sub)) throw new HttpError(401, 'account_deleted');
    const res: McpConnectionsRes = { connections: await listConnections(c.sub) };
    return json(200, res);
  },

  'POST /api/mcp/connections/{connectionId}/approve': async (c) => {
    const res: McpConnectionRes = { connection: await approve(c.sub, connection(c)) };
    return json(200, res);
  },

  'POST /api/mcp/connections/{connectionId}/revoke': async (c) => {
    const res: McpConnectionRes = { connection: await revoke(c.sub, connection(c)) };
    return json(200, res);
  },
};
