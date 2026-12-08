/**
 * PLACEHOLDER so the infra can bundle McpFn. The real MCP handler (backend/src/mcp/*) replaces
 * this file at merge.
 */
import type { APIGatewayProxyResultV2 } from 'aws-lambda';
import { json } from '../http';

export async function handler(): Promise<APIGatewayProxyResultV2> {
  return json(501, { error: 'not_implemented' });
}
