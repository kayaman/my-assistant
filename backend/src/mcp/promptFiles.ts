/**
 * The files a saved prompt embeds (`![[name]]`) travel with it to Claude: images Claude can
 * read go inline as image content, text files as embedded text resources, and anything else
 * (PDFs, archives, big files) as a link that downloads it for URL_TTL seconds. A response stays
 * well under Lambda's 6 MB payload limit: inline bytes stop at INLINE_TOTAL_BYTES and the
 * rest falls back to links.
 */
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { embedNames, type FileMeta, parentFolder, resolveEmbed } from '@notes/core';
import { fileObjectKey } from '../db/keys';
import { BUCKET, s3 } from '../db/s3';
import { listFiles, signedFileUrl, URL_TTL } from '../repo/files';

/** Largest image sent inline. */
export const INLINE_IMAGE_BYTES = 2_500_000;
/** Largest text file sent inline. */
export const INLINE_TEXT_BYTES = 200_000;
/** All inline files of one prompt together (before base64). */
export const INLINE_TOTAL_BYTES = 3_500_000;
/** At most this many files are attached; more embeds are listed as left out. */
export const MAX_PROMPT_FILES = 10;

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const TEXT_TYPES = /^(text\/|application\/(json|xml|yaml|x-yaml|toml|javascript|typescript))/;
const TEXT_EXT = /\.(md|markdown|txt|csv|tsv|json|ya?ml|toml|xml|html?|css|js|ts|tsx|py|sql|sh)$/i;

export type PromptBlock =
  | { type: 'image'; data: string; mimeType: string }
  | { type: 'resource'; resource: { uri: string; mimeType: string; text: string } }
  | { type: 'text'; text: string };

export type AttachedFile = Pick<FileMeta, 'id' | 'name' | 'folder' | 'size' | 'contentType'>;

export type PromptFiles = {
  /** Ready files the prompt embeds, in order of first embed, at most MAX_PROMPT_FILES. */
  files: AttachedFile[];
  /** Embed targets that match no ready file. */
  missing: string[];
  /** Embeds past MAX_PROMPT_FILES. */
  leftOut: number;
};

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

/** How a file goes to Claude, by type and size, given the inline bytes still free. */
export function fileKind(f: AttachedFile, budget: number): 'image' | 'text' | 'link' {
  const type = f.contentType.toLowerCase().split(';')[0]?.trim() ?? '';
  if (IMAGE_TYPES.has(type) && f.size <= INLINE_IMAGE_BYTES && f.size <= budget) return 'image';
  const texty = TEXT_TYPES.test(type) || TEXT_EXT.test(f.name);
  if (texty && f.size <= INLINE_TEXT_BYTES && f.size <= budget) return 'text';
  return 'link';
}

const human = (n: number) =>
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

/** The vault's ready files, for pickPromptFiles. */
export async function readyFiles(vaultId: string): Promise<AttachedFile[]> {
  return (await listFiles(vaultId)).filter((f) => f.status === 'ready');
}

/**
 * The content blocks for a prompt's files: a short text block naming them (and any embed that
 * was not found), then one block per file. No files and nothing missing: no blocks.
 */
export async function promptFileBlocks(
  vaultId: string,
  picked: PromptFiles,
): Promise<PromptBlock[]> {
  const { files, missing, leftOut } = picked;
  if (!files.length && !missing.length) return [];
  let budget = INLINE_TOTAL_BYTES;
  const blocks: PromptBlock[] = [];
  const lines: string[] = [];
  for (const f of files) {
    const kind = fileKind(f, budget);
    const label = `${f.name} (${f.contentType || 'unknown type'}, ${human(f.size)})`;
    if (kind === 'link') {
      const url = await signedFileUrl(vaultId, f, true);
      lines.push(`- ${label}: not inline; download it within ${URL_TTL / 60} minutes at ${url}`);
      continue;
    }
    budget -= f.size;
    const bytes = await readBytes(vaultId, f.id);
    if (kind === 'image') {
      blocks.push({
        type: 'image',
        data: Buffer.from(bytes).toString('base64'),
        mimeType: f.contentType,
      });
      lines.push(`- ${label}: image below`);
    } else {
      blocks.push({
        type: 'resource',
        resource: {
          uri: `notes://${vaultId}/files/${encodeURIComponent(f.name)}`,
          mimeType: f.contentType || 'text/plain',
          text: Buffer.from(bytes).toString('utf8'),
        },
      });
      lines.push(`- ${label}: text below`);
    }
  }
  for (const m of missing) lines.push(`- ${m}: embedded, but no such file in the vault`);
  if (leftOut)
    lines.push(`- ${leftOut} more embedded file(s) left out (at most ${MAX_PROMPT_FILES})`);
  return [{ type: 'text', text: `Files attached to this prompt:\n${lines.join('\n')}` }, ...blocks];
}
