/**
 * One-time approval of a Claude connection. A connection is one Cognito sign-in of the MCP
 * client, identified by the access token's `origin_jti` (the same across refreshes; present
 * because McpClient has token revocation on). Every tool call first passes `gateConnection`:
 * only connections the user approved in My Assistant (Settings → Claude connections) run the tool;
 * any other call stores a pending connection and answers with instructions. initialize and
 * tools/list are not gated, so Claude can show the tools and relay the instructions.
 */

import type { McpServer } from '@modelcontextprotocol/server';
import { BRAND } from '@notes/core';
import { isDeleted } from '../db/guards';
import {
  ensurePending,
  getConnection,
  pendingExpired,
  TOUCH_INTERVAL_MS,
  touch,
} from '../repo/mcpConnections';
import { ACCOUNT_DELETED } from './resolve';
import { mcpHooks } from './tools';

type Result = { content: { type: 'text'; text: string }[]; isError?: boolean };
const fail = (text: string): Result => ({ content: [{ type: 'text', text }], isError: true });

/**
 * Where to approve, in both interface languages: the user's app may be in Portuguese, and these
 * labels must match web/src/i18n/messages (a test checks).
 */
export const SETTINGS_PATH = 'Settings → Claude connections';
export const SETTINGS_PATH_PT = 'Configurações → Conexões do Claude';
const WHERE = `Open ${BRAND} → ${SETTINGS_PATH} (in Portuguese: ${SETTINGS_PATH_PT})`;

export const UNVERIFIABLE =
  "This Claude connection can't be verified. Remove and re-add the connector in Claude to connect again.";
export const TOO_MANY = `This Claude connection can't be set up: too many connections are waiting for approval. ${WHERE}, revoke the ones you don't recognise, then try again.`;
export const REVOKED = `This Claude connection was revoked in ${BRAND}. To use your prompts and notes again, remove and re-add the connector in Claude (sign in again), then approve the new connection in ${BRAND}.`;
export const pendingText = (createdAt: string) =>
  `This Claude connection is waiting for your approval. ${WHERE}, check that the pending connection (requested ${createdAt}) is yours and approve it, then try again. Tell the user to do this; nothing was read or changed.`;

/** undefined: the connection is approved and the tool may run; otherwise the refusal. */
export async function gateConnection(
  sub: string,
  originJti: string | undefined,
): Promise<Result | undefined> {
  if (!originJti) return fail(UNVERIFIABLE);
  const now = mcpHooks.now();
  let cur = await getConnection(sub, originJti);
  if (cur?.status === 'approved') {
    const last = cur.lastUsedAt ? Date.parse(cur.lastUsedAt) : Number.NaN;
    if (!(now.getTime() - last < TOUCH_INTERVAL_MS)) {
      await touch(sub, originJti, now).catch((err) =>
        console.warn('mcp connection lastUsedAt update failed', err),
      );
    }
    return undefined;
  }
  if (cur?.status === 'revoked') return fail(REVOKED);
  if (cur && !pendingExpired(cur, now)) return fail(pendingText(cur.createdAt));
  // Unknown, or pending past its approval window: (re-)create it.
  if (!cur && (await isDeleted(sub))) return fail(ACCOUNT_DELETED);
  const r = await ensurePending(sub, originJti, now);
  if (r.ok) return fail(pendingText(r.item.createdAt));
  if (r.reason === 'too_many') return fail(TOO_MANY);
  // Approved or revoked meanwhile: decide again on what is stored now.
  cur = await getConnection(sub, originJti);
  if (cur?.status === 'approved') return undefined;
  return fail(cur?.status === 'revoked' ? REVOKED : UNVERIFIABLE);
}

type ToolCallback = (...args: unknown[]) => unknown;

/**
 * `server` with registerTool wrapped so each tool's callback runs only after gateConnection
 * let it through. Everything else is the server itself.
 */
export function gatedServer(server: McpServer, sub: string, originJti: string | undefined) {
  const register = ((name: string, config: unknown, cb: ToolCallback) =>
    (server.registerTool as (n: string, c: unknown, cb: ToolCallback) => unknown)(
      name,
      config,
      async (...args: unknown[]) => {
        let refusal: Result | undefined;
        try {
          refusal = await gateConnection(sub, originJti);
        } catch (err) {
          console.error(`mcp connection check for ${name} failed`, err);
          return fail('Unexpected server error. Try again later.');
        }
        return refusal ?? cb(...args);
      },
    )) as McpServer['registerTool'];
  return new Proxy(server, {
    get(target, prop) {
      if (prop === 'registerTool') return register;
      const v = Reflect.get(target, prop);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}
