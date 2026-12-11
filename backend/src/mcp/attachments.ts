/**
 * Reading one attachment over MCP: the read_attachment tool and the resources capability
 * (resources/list: the files saved prompts embed; resources/templates/list; resources/read
 * of `assistant://vaults/{vault}/files/{id}`). The same delivery rules as prompts (promptFiles.ts),
 * with one whole file allowed up to MAX_READ_BYTES.
 */
import { INVALID_PARAMS, type McpServer, ProtocolError } from '@modelcontextprotocol/server';
import { BRAND_SCHEME, promptFileNames, resolveEmbed } from '@notes/core';
import { HttpError } from '../http';
import { gateConnection } from './connections';
import {
  type AttachedFile,
  type FileBlock,
  fileBlock,
  fileUri,
  human,
  MAX_READ_BYTES,
  parseFileUri,
  pickPromptFiles,
  readyFiles,
} from './promptFiles';
import { collectPrompts } from './prompts';
import { resolveVault, ToolError, type VaultRef } from './resolve';

/** At most this many files in resources/list. */
export const MAX_LISTED_RESOURCES = 200;

const quoted = (s: string) => JSON.stringify(s);

/** The ready file `ref` names in the vault: its id, its path, or an embed name from `folder`. */
export function findAttachment(
  files: readonly AttachedFile[],
  ref: string,
  folder: string,
): AttachedFile | undefined {
  const r = ref.trim().replace(/^!?\[\[|\]\]$/g, '');
  return files.find((f) => f.id === r) ?? resolveEmbed(r, folder, files);
}

/** read_attachment: a line saying what the file is, then the file. */
export async function readAttachment(
  vault: VaultRef,
  ref: string,
  folder: string,
): Promise<FileBlock[]> {
  const files = await readyFiles(vault.id);
  const f = findAttachment(files, ref, folder);
  if (!f) {
    // Similar names: the same stem (name without its extension), any folder.
    const stem = (ref.trim().split('/').pop() ?? '').replace(/\.[^.]*$/, '').toLowerCase();
    const near = files
      .filter((x) => stem && x.name.toLowerCase().includes(stem))
      .slice(0, 10)
      .map((x) => quoted(x.folder ? `${x.folder}/${x.name}` : x.name));
    throw new ToolError(
      `No attachment ${quoted(ref)} in ${quoted(vault.name)}.${near.length ? ` Similar: ${near.join(', ')}.` : ''} Pass the file id, its path in the library, or the note that embeds it.`,
    );
  }
  const { block, line } = await fileBlock(vault.id, f, MAX_READ_BYTES);
  return [{ type: 'text', text: `Attachment in ${quoted(vault.name)}:\n${line}` }, block];
}

/** resources/read contents for one file: text, base64 bytes, or (too big) a note with a link. */
async function readResource(sub: string, uri: string) {
  const parts = parseFileUri(uri);
  if (!parts) throw new ProtocolError(INVALID_PARAMS, `Unknown resource ${quoted(uri)}.`);
  let vault: VaultRef;
  try {
    vault = await resolveVault(sub, parts.vaultId, 'viewer');
  } catch {
    throw new ProtocolError(INVALID_PARAMS, `No such resource ${quoted(uri)}.`);
  }
  const f = (await readyFiles(vault.id)).find((x) => x.id === parts.fileId);
  if (!f) throw new ProtocolError(INVALID_PARAMS, `No such resource ${quoted(uri)}.`);
  const { block, line } = await fileBlock(vault.id, f, MAX_READ_BYTES);
  const mimeType = f.contentType || 'application/octet-stream';
  switch (block.type) {
    case 'image':
      return [{ uri, mimeType, blob: block.data }];
    case 'resource':
      return [block.resource];
    default:
      return [
        {
          uri,
          mimeType: 'text/plain',
          text: `${f.name} is ${human(f.size)}, over the ${human(MAX_READ_BYTES)} that can be read here.\n${line}`,
        },
      ];
  }
}

/** Every file a saved prompt embeds, once, for resources/list. */
async function promptResources(sub: string) {
  const prompts = await collectPrompts(sub);
  const byVault = new Map<string, AttachedFile[]>();
  const out: {
    uri: string;
    name: string;
    title: string;
    description: string;
    mimeType: string;
    size: number;
  }[] = [];
  const seen = new Set<string>();
  for (const p of prompts) {
    if (!promptFileNames(p.text).length) continue;
    let files = byVault.get(p.vaultId);
    if (!files) {
      files = await readyFiles(p.vaultId);
      byVault.set(p.vaultId, files);
    }
    for (const f of pickPromptFiles(p.text, p.path, files).files) {
      const uri = fileUri(p.vaultId, f.id);
      if (seen.has(uri) || out.length >= MAX_LISTED_RESOURCES) continue;
      seen.add(uri);
      out.push({
        uri,
        name: f.name,
        title: f.name,
        description: `Attached to the prompt ${quoted(p.name)} (${p.vaultName}: ${p.path}).`,
        mimeType: f.contentType || 'application/octet-stream',
        size: f.size,
      });
    }
  }
  return out;
}

/**
 * resources/list, resources/templates/list and resources/read for `sub`, gated on the
 * connection's approval like the tools and prompts.
 */
export function registerResourceHandlers(
  server: McpServer,
  sub: string,
  originJti: string | undefined,
): void {
  server.server.setRequestHandler('resources/list', async () => {
    if (await gateConnection(sub, originJti)) return { resources: [] };
    return { resources: await promptResources(sub) };
  });
  server.server.setRequestHandler('resources/templates/list', async () => ({
    resourceTemplates: [
      {
        uriTemplate: `${BRAND_SCHEME}://vaults/{vaultId}/files/{fileId}`,
        name: 'attachment',
        title: 'Attachment',
        description:
          'A file attached in a library, by library id and file id (from a prompt or read_attachment).',
      },
    ],
  }));
  server.server.setRequestHandler('resources/read', async (req) => {
    const refusal = await gateConnection(sub, originJti);
    if (refusal) throw new ProtocolError(INVALID_PARAMS, refusal.content[0]?.text ?? 'Refused.');
    try {
      return { contents: await readResource(sub, req.params.uri) };
    } catch (err) {
      if (err instanceof HttpError) throw new ProtocolError(INVALID_PARAMS, 'Not available.');
      throw err;
    }
  });
}
