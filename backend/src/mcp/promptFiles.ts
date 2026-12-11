/**
 * Attachments over MCP. A file reaches Claude in one of four ways, chosen by fileKind:
 * - images Claude reads (PNG, JPEG, GIF, WebP): an image block;
 * - text files: an embedded text resource;
 * - anything else (PDF, Word, archives…): an embedded blob resource, base64 bytes;
 * - too big for one response: a resource_link to `assistant://vaults/{vault}/files/{id}` plus a
 *   short-lived download URL. The file can still be read whole with read_attachment or
 *   resources/read on its own when it fits MAX_READ_BYTES.
 * Saved prompts send the files they embed (`![[name]]`) along this way; the read_attachment
 * tool and resources/read (resources.ts) read one file. A response stays under Lambda's 6 MB
 * payload limit: base64 grows bytes by a third.
 */
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { BRAND_SCHEME, embedNames, type FileMeta, parentFolder, resolveEmbed } from '@notes/core';
import { fileObjectKey } from '../db/keys';
import { BUCKET, s3 } from '../db/s3';
import { listFiles, signedFileUrl, URL_TTL } from '../repo/files';

/** Largest file sent whole in one read (read_attachment, resources/read). */
export const MAX_READ_BYTES = 4_000_000;
/** All files of one prompt sent inline together; the rest are links. */
export const INLINE_TOTAL_BYTES = 3_500_000;
/** Text files above this are sent as bytes (blob), not text. */
export const MAX_TEXT_BYTES = 1_000_000;
/** At most this many files are attached to a prompt; more embeds are listed as left out. */
export const MAX_PROMPT_FILES = 10;

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const TEXT_TYPES =
  /^(text\/|application\/(json|xml|yaml|x-yaml|toml|javascript|typescript|x-sh|sql|csv))/;
const TEXT_EXT = /\.(md|markdown|txt|csv|tsv|json|ya?ml|toml|xml|html?|css|js|ts|tsx|py|sql|sh)$/i;

export type FileBlock =
  | { type: 'image'; data: string; mimeType: string }
  | { type: 'resource'; resource: { uri: string; mimeType: string; text: string } }
  | { type: 'resource'; resource: { uri: string; mimeType: string; blob: string } }
  | {
      type: 'resource_link';
      uri: string;
      name: string;
      mimeType: string;
      size: number;
      description: string;
    }
  | { type: 'text'; text: string };

/** Kept for callers that only care about prompt content. */
export type PromptBlock = FileBlock;

export type AttachedFile = Pick<FileMeta, 'id' | 'name' | 'folder' | 'size' | 'contentType'>;

export type PromptFiles = {
  /** Ready files the prompt embeds, in order of first embed, at most MAX_PROMPT_FILES. */
  files: AttachedFile[];
  /** Embed targets that match no ready file. */
  missing: string[];
  /** Embeds past MAX_PROMPT_FILES. */
  leftOut: number;
};

export const fileUri = (vaultId: string, fileId: string) =>
  `${BRAND_SCHEME}://vaults/${encodeURIComponent(vaultId)}/files/${encodeURIComponent(fileId)}`;

/**
 * `assistant://vaults/{vault}/files/{id}` → its parts; anything else → undefined. The
 * `notes://` addresses handed out before the rename are read the same way.
 */
export function parseFileUri(uri: string): { vaultId: string; fileId: string } | undefined {
  const m = /^(?:assistant|notes):\/\/vaults\/([^/]+)\/files\/([^/?#]+)$/.exec(uri);
  if (!m?.[1] || !m[2]) return undefined;
  try {
    return { vaultId: decodeURIComponent(m[1]), fileId: decodeURIComponent(m[2]) };
  } catch {
    return undefined;
  }
}

/** Which ready files of the vault the prompt at `path` embeds. */
export function pickPromptFiles(
  text: string,
  path: string,
  all: readonly AttachedFile[],
): PromptFiles {
  const folder = parentFolder(path);
  const files: AttachedFile[] = [];
  const missing: string[] = [];
  let leftOut = 0;
  for (const target of embedNames(text)) {
    const hit = resolveEmbed(target, folder, all);
    if (!hit) {
      if (!missing.includes(target)) missing.push(target);
    } else if (!files.some((f) => f.id === hit.id)) {
      if (files.length < MAX_PROMPT_FILES) files.push(hit);
      else leftOut++;
    }
  }
  return { files, missing, leftOut };
}

const baseType = (f: AttachedFile) => f.contentType.toLowerCase().split(';')[0]?.trim() ?? '';

/** How a file goes to Claude, by type and size, given the bytes still free in the response. */
export function fileKind(f: AttachedFile, budget: number): 'image' | 'text' | 'blob' | 'link' {
  if (f.size > budget) return 'link';
  if (IMAGE_TYPES.has(baseType(f))) return 'image';
  const texty = TEXT_TYPES.test(baseType(f)) || TEXT_EXT.test(f.name);
  if (texty && f.size <= MAX_TEXT_BYTES) return 'text';
  return 'blob';
}

export const human = (n: number) =>
  n < 1024
    ? `${n} B`
    : n < 1024 * 1024
      ? `${Math.round(n / 1024)} KB`
      : `${(n / 1048576).toFixed(1)} MB`;

async function readBytes(vaultId: string, id: string): Promise<Uint8Array> {
  const { Body } = await s3.send(
    new GetObjectCommand({ Bucket: BUCKET, Key: fileObjectKey(vaultId, id) }),
  );
  if (!Body) return new Uint8Array();
  return (Body as { transformToByteArray(): Promise<Uint8Array> }).transformToByteArray();
}

/** The vault's ready files. */
export async function readyFiles(vaultId: string): Promise<AttachedFile[]> {
  return (await listFiles(vaultId)).filter((f) => f.status === 'ready');
}

/**
 * One file as content: the block itself and a line saying how it was sent. `budget`: the
 * bytes it may use inline; past it, a resource_link and a download URL.
 */
export async function fileBlock(
  vaultId: string,
  f: AttachedFile,
  budget: number,
): Promise<{ block: FileBlock; kind: ReturnType<typeof fileKind>; line: string }> {
  const kind = fileKind(f, budget);
  const uri = fileUri(vaultId, f.id);
  const mimeType = f.contentType || 'application/octet-stream';
  const label = `${f.name} (${mimeType}, ${human(f.size)})`;
  if (kind === 'link') {
    const url = await signedFileUrl(vaultId, f, true);
    const whole =
      f.size <= MAX_READ_BYTES
        ? `read it with read_attachment (file id ${f.id})`
        : `too big to read here (over ${human(MAX_READ_BYTES)})`;
    return {
      kind,
      block: {
        type: 'resource_link',
        uri,
        name: f.name,
        mimeType,
        size: f.size,
        description: `Attachment ${f.name}; ${whole}.`,
      },
      line: `- ${label}: not included; ${whole}, or download it within ${URL_TTL / 60} minutes at ${url}`,
    };
  }
  const bytes = Buffer.from(await readBytes(vaultId, f.id));
  if (kind === 'image') {
    return {
      kind,
      block: { type: 'image', data: bytes.toString('base64'), mimeType },
      line: `- ${label}: image below`,
    };
  }
  if (kind === 'text') {
    return {
      kind,
      block: { type: 'resource', resource: { uri, mimeType, text: bytes.toString('utf8') } },
      line: `- ${label}: text below`,
    };
  }
  return {
    kind,
    block: { type: 'resource', resource: { uri, mimeType, blob: bytes.toString('base64') } },
    line: `- ${label}: file below (${mimeType}, base64)`,
  };
}

/**
 * The content blocks for a prompt's files: a short text block naming them (and any embed that
 * was not found), then one block per file. No files and nothing missing: no blocks.
 */
export async function promptFileBlocks(vaultId: string, picked: PromptFiles): Promise<FileBlock[]> {
  const { files, missing, leftOut } = picked;
  if (!files.length && !missing.length) return [];
  let budget = INLINE_TOTAL_BYTES;
  const blocks: FileBlock[] = [];
  const lines: string[] = [];
  for (const f of files) {
    const { block, kind, line } = await fileBlock(vaultId, f, budget);
    // Text can grow when escaped in JSON (newlines, quotes): it counts double.
    if (kind !== 'link') budget -= kind === 'text' ? f.size * 2 : f.size;
    blocks.push(block);
    lines.push(line);
  }
  for (const m of missing) lines.push(`- ${m}: embedded, but no such file in the library`);
  if (leftOut) {
    lines.push(`- ${leftOut} more embedded file(s) left out (at most ${MAX_PROMPT_FILES})`);
  }
  return [{ type: 'text', text: `Files attached to this prompt:\n${lines.join('\n')}` }, ...blocks];
}
