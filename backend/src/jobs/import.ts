/**
 * ImportFn: turns imports/{v}/{job}.zip into notes and attachments.
 *
 *   1. The zip is copied to /tmp (ephemeral storage is sized for MAX_IMPORT_BYTES) and opened
 *      with yauzl, which reads the central directory and streams one entry at a time.
 *   2. Every entry is checked BEFORE anything is written. Any of these fails the whole job with
 *      'invalid_archive': an unreadable zip, too many entries, an absolute path, a '..' segment,
 *      a symlink, an encrypted or undecodable entry, a total uncompressed size over the cap, or
 *      an entry whose compression ratio says zip bomb. yauzl validates each entry's real size
 *      against the declared one while streaming, so the declared sizes can be trusted.
 *   3. Skipped (counted in stats.skipped): any path with a segment starting with '.'
 *      (.obsidian/, .trash/, dotfiles), __MACOSX/, notes over MAX_NOTE_BYTES, files over
 *      MAX_FILE_BYTES or empty, and anything the repo refuses (invalid path or name).
 *   4. Attachments first (M11b: attachments live in folders), each into its zip folder,
 *      created if needed; entries under a top-level 'attachments/' (ATTACHMENTS_DIR, where
 *      exports put root files) lose that segment. No file sits at the top level: what would
 *      land there ('x.png', 'attachments/x.png') goes into FILES_FOLDER instead.
 *      A name taken in that folder becomes '<name> (imported)[ n].<ext>'.
 *   5. Notes at their normalized paths through createNote; a taken path becomes
 *      '<name> (imported)[ n].md'. Before that, each ![[embed]] is resolved (resolveEmbed,
 *      from the note's folder) against the zip's own layout; when it points at an imported
 *      file that the vault would now resolve differently (renamed, moved out of
 *      'attachments/', or shadowed by an existing file nearer the note), it is rewritten to
 *      that file's name, or its vault path when it is not at the root.
 *   6. The uploaded zip is deleted (that exact version) and the temp file removed.
 */
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  type GetObjectCommandOutput,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import {
  ATTACHMENTS_DIR,
  FILES_FOLDER,
  MAX_FILE_BYTES,
  MAX_IMPORT_BYTES,
  MAX_NOTE_BYTES,
  parentFolder,
  resolveEmbed,
} from '@notes/core';
import type { Context } from 'aws-lambda';
import * as yauzl from 'yauzl';
import { fileObjectKey } from '../db/keys';
import { BUCKET, s3 } from '../db/s3';
import { HttpError } from '../http';
import { normalizePath } from '../lib/parse';
import { completeFile, createFile, listFiles } from '../repo/files';
import { createFolder } from '../repo/folders';
import { createNote } from '../repo/notes';
import { baseName, contentTypeOf, importedNames, rewriteEmbeds } from './names';
import { checkAborted, JobError, type JobEvent, runJob } from './run';
import { getJob, importObjectKey, type JobStats } from './store';

export const importLimits = {
  maxEntries: 20_000,
  maxTotalBytes: 2 * 1024 ** 3,
  /** Uncompressed/compressed above this, for entries over `ratioMinBytes`, is a zip bomb. */
  maxRatio: 500,
  ratioMinBytes: 1024 * 1024,
  maxNoteBytes: MAX_NOTE_BYTES,
  maxFileBytes: MAX_FILE_BYTES,
  /** Attempts per note/file when the repo answers 503 busy. */
  busyAttempts: 3,
};

const invalid = () => new JobError('invalid_archive');

type Planned = { entry: yauzl.Entry; path: string };
type Plan = { notes: Planned[]; files: Planned[]; skipped: number };

const S_IFMT = 0o170000;
const S_IFLNK = 0o120000;

/** Validates one entry (throws invalid_archive) and classifies it. */
function classify(entry: yauzl.Entry, plan: Plan, total: { bytes: number }): void {
  const name = entry.fileName.replaceAll('\\', '/');
  if (name.startsWith('/') || /^[a-z]:/i.test(name)) throw invalid();
  const segments = name.split('/');
  if (segments.includes('..')) throw invalid();
  if (entry.isEncrypted() || !entry.canDecodeFileData()) throw invalid();
  if (((entry.externalFileAttributes >>> 16) & S_IFMT) === S_IFLNK) throw invalid();
  const size = entry.uncompressedSize;
  total.bytes += size;
  if (total.bytes > importLimits.maxTotalBytes) throw invalid();
  if (size > importLimits.ratioMinBytes) {
    if (entry.compressedSize <= 0) throw invalid();
    if (size / entry.compressedSize > importLimits.maxRatio) throw invalid();
  }
  if (name.endsWith('/')) return; // a directory entry; folders come from note paths
  const parts = segments.filter((s) => s !== '' && s !== '.');
  if (parts.some((s) => s.startsWith('.')) || parts[0] === '__MACOSX') {
    plan.skipped++;
    return;
  }
  const path = parts.join('/');
  if (/\.md$/i.test(path)) {
    if (size > importLimits.maxNoteBytes) plan.skipped++;
    else plan.notes.push({ entry, path });
  } else if (size < 1 || size > importLimits.maxFileBytes) {
    plan.skipped++;
  } else {
    plan.files.push({ entry, path });
  }
}

async function readPlan(zip: yauzl.ZipFile): Promise<Plan> {
  if (zip.entryCount > importLimits.maxEntries) throw invalid();
  const plan: Plan = { notes: [], files: [], skipped: 0 };
  const total = { bytes: 0 };
  let count = 0;
  try {
    for await (const entry of zip.eachEntry()) {
      if (++count > importLimits.maxEntries) throw invalid();
      classify(entry, plan, total);
    }
  } catch (err) {
    if (err instanceof JobError) throw err;
    throw invalid(); // yauzl: bad central directory, invalid file name, ...
  }
  return plan;
}

async function readEntry(zip: yauzl.ZipFile, entry: yauzl.Entry): Promise<Buffer> {
  const chunks: Buffer[] = [];
  try {
    const stream = await zip.openReadStreamPromise(entry);
    for await (const chunk of stream) chunks.push(chunk as Buffer);
  } catch {
    throw invalid(); // corrupt data, size mismatch
  }
  return Buffer.concat(chunks);
}

/** Runs a repo call, retrying 503 busy a few times. */
async function retryBusy<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (!(err instanceof HttpError && err.status === 503) || attempt >= importLimits.busyAttempts)
        throw err;
    }
  }
}

/** The repo refused the write because the vault is gone/being deleted: stop the whole job. */
function stopIfGone(err: unknown): void {
  if (err instanceof HttpError && err.status === 403) throw new JobError('forbidden');
}

/**
 * The vault folder for a zip folder: a leading 'attachments' segment (any case) is dropped,
 * and the top level becomes FILES_FOLDER.
 */
export function targetFolder(zipFolder: string): string {
  const segs = zipFolder.split('/').filter(Boolean);
  if (segs[0]?.toLowerCase() === ATTACHMENTS_DIR) segs.shift();
  return segs.join('/') || FILES_FOLDER;
}

/**
 * The folder (stored casing) an attachment goes to, created if needed; undefined when the
 * repo refuses the path. Results are cached per lowercased path.
 */
async function ensureFolder(
  v: string,
  folder: string,
  cache: Map<string, string | undefined>,
): Promise<string | undefined> {
  if (!folder) return '';
  const key = folder.toLowerCase();
  if (cache.has(key)) return cache.get(key);
  let out: string | undefined;
  try {
    out = await retryBusy(() => createFolder(v, folder));
  } catch (err) {
    stopIfGone(err);
    if (!(err instanceof HttpError && err.status < 500)) throw err;
  }
  cache.set(key, out);
  return out;
}

type Imported = { id: string; name: string; folder: string };

async function importFile(
  v: string,
  sub: string,
  zip: yauzl.ZipFile,
  f: Planned,
  folder: string,
): Promise<Imported | undefined> {
  const original = baseName(f.path);
  const contentType = contentTypeOf(original);
  let created: Imported | undefined;
  for (const name of importedNames(original)) {
    try {
      const res = await retryBusy(() =>
        createFile(v, sub, { name, size: f.entry.uncompressedSize, contentType, folder }),
      );
      created = { id: res.file.id, name: res.file.name, folder: res.file.folder };
      break;
    } catch (err) {
      stopIfGone(err);
      if (err instanceof HttpError && err.status === 409) continue; // name taken
      if (err instanceof HttpError && err.status < 500) return undefined; // invalid name/size
      throw err;
    }
  }
  if (!created) return undefined;
  let stream: Readable;
  try {
    stream = await zip.openReadStreamPromise(f.entry);
  } catch {
    throw invalid();
  }
  await new Upload({
    client: s3,
    params: {
      Bucket: BUCKET,
      Key: fileObjectKey(v, created.id),
      Body: stream,
      ContentType: contentType,
    },
    queueSize: 2,
  }).done();
  await completeFile(v, created.id);
  return created;
}

async function importNote(
  v: string,
  sub: string,
  path: string,
  body: string,
): Promise<{ renamed: boolean } | undefined> {
  let normalized: string;
  try {
    normalized = normalizePath(path);
  } catch {
    return undefined;
  }
  for (const candidate of importedNames(normalized)) {
    try {
      await retryBusy(() => createNote(v, sub, { path: candidate, body }));
      return { renamed: candidate !== normalized };
    } catch (err) {
      stopIfGone(err);
      if (err instanceof HttpError && err.status === 409) continue; // path taken
      if (err instanceof HttpError && err.status < 500) return undefined; // invalid path, too large
      throw err;
    }
  }
  return undefined;
}

/** Copies the uploaded zip to a fresh temp dir; returns its path and the S3 version read. */
async function download(v: string, jobId: string, dir: string) {
  const file = join(dir, 'import.zip');
  let res: GetObjectCommandOutput;
  try {
    res = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: importObjectKey(v, jobId) }));
  } catch (err) {
    const e = err as { name?: string };
    if (e?.name === 'NoSuchKey' || e?.name === 'NotFound') throw new JobError('upload_missing');
    throw err;
  }
  if ((res.ContentLength ?? 0) > MAX_IMPORT_BYTES) throw new JobError('import_too_large');
  if (!res.Body) throw new JobError('upload_missing');
  await pipeline(res.Body as Readable, createWriteStream(file));
  return { file, versionId: res.VersionId };
}

async function deleteUpload(v: string, jobId: string, versionId: string | undefined) {
  try {
    await s3.send(
      new DeleteObjectCommand({
        Bucket: BUCKET,
        Key: importObjectKey(v, jobId),
        ...(versionId ? { VersionId: versionId } : {}),
      }),
    );
  } catch (e) {
    console.warn(`could not delete import upload ${v}/${jobId}`, e);
  }
}

export async function importVault(job: JobEvent, signal: AbortSignal): Promise<JobStats> {
  const { vaultId: v, jobId } = job;
  const item = await getJob(v, jobId);
  if (!item) throw new JobError('job_not_found');
  const sub = item.createdBy;
  const dir = await mkdtemp(join(tmpdir(), 'import-'));
  let versionId: string | undefined;
  let zip: yauzl.ZipFile | undefined;
  try {
    const dl = await download(v, jobId, dir);
    versionId = dl.versionId;
    try {
      zip = await yauzl.openPromise(dl.file, {
        lazyEntries: true,
        autoClose: false,
        strictFileNames: false,
        validateEntrySizes: true,
        decodeStrings: true,
      });
    } catch {
      throw invalid();
    }
    const plan = await readPlan(zip);
    const stats: JobStats = { notes: 0, files: 0, skipped: plan.skipped, renamed: 0 };

    // Each imported file as the zip has it (name, folder) and where it landed (`to`).
    type Source = { id: string; name: string; folder: string; to: Imported };
    const sources: Source[] = [];
    const folders = new Map<string, string | undefined>();
    for (const f of plan.files) {
      checkAborted(signal);
      const zipFolder = parentFolder(f.path);
      const folder = await ensureFolder(v, targetFolder(zipFolder), folders);
      const done = folder === undefined ? undefined : await importFile(v, sub, zip, f, folder);
      if (!done) {
        stats.skipped++;
        continue;
      }
      stats.files++;
      const original = baseName(f.path);
      if (done.name !== original) stats.renamed++;
      sources.push({ id: done.id, name: original, folder: zipFolder, to: done });
    }

    // Where every embed points in the vault now (imported and existing ready files).
    const vaultFiles = sources.length
      ? (await listFiles(v)).filter((f) => f.status === 'ready')
      : [];
    for (const n of plan.notes) {
      checkAborted(signal);
      const raw = (await readEntry(zip, n.entry)).toString('utf8').replace(/^\uFEFF/, '');
      const noteFolder = parentFolder(n.path);
      const body = rewriteEmbeds(raw, (target) => {
        const meant = resolveEmbed(target, noteFolder, sources);
        if (!meant || resolveEmbed(target, noteFolder, vaultFiles)?.id === meant.id) return;
        return meant.to.folder ? `${meant.to.folder}/${meant.to.name}` : meant.to.name;
      });
      const done = await importNote(v, sub, n.path, body);
      if (!done) {
        stats.skipped++;
        continue;
      }
      stats.notes++;
      if (done.renamed) stats.renamed++;
    }
    return stats;
  } finally {
    zip?.close();
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    await deleteUpload(v, jobId, versionId);
  }
}

export const handler = (event: unknown, ctx?: Context) => runJob('import', event, ctx, importVault);
