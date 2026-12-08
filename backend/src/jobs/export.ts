/**
 * ExportFn: zips a vault into exports/{v}/{job}.zip.
 *
 * Every note (NOTE# items; trashed notes live under TRASH# and are left out) at its path, read
 * at its pinned s3VersionId, plus every ready attachment under 'attachments/<name>'. The zip is
 * streamed: yazl pulls one object at a time (lazy read streams) and lib-storage's Upload sends
 * the output as a multipart upload, so memory stays bounded whatever the vault's size.
 * Vault liveness is checked before and again after the upload: a vault deleted meanwhile gets
 * no 'done' export, and its zip (every version) is deleted.
 *
 * A folder export (Job.folder) keeps only the notes under that folder (case-insensitive, any
 * depth), at paths relative to it, and only the ready attachments those notes embed: the
 * notes are read once up front (pinned versions, a few at a time) to collect their embeds,
 * then streamed again into the zip, so memory stays bounded here too.
 */
import { Readable } from 'node:stream';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { ATTACHMENTS_DIR, embedNames, pathKey } from '@notes/core';
import type { Context } from 'aws-lambda';
import { ZipFile } from 'yazl';
import { queryAll } from '../db/batch';
import { isVaultLive } from '../db/guards';
import { fileObjectKey, noteObjectKey } from '../db/keys';
import { BUCKET, deleteAllVersions, s3 } from '../db/s3';
import { checkAborted, JobError, type JobEvent, runJob } from './run';
import { exportObjectKey, getJob, type JobStats } from './store';

/** Notes read at once while collecting a folder's embeds. */
const READ_CONCURRENCY = 8;

type Entry = { path: string; key: string; versionId?: string; compress: boolean };

type Item = Record<string, unknown>;

/** Notes under `folder` (pathKey prefix), each with its path relative to the folder. */
function underFolder(notes: Item[], folder: string): Item[] {
  const prefix = `${pathKey(folder)}/`;
  return notes
    .filter((i) => typeof i.path === 'string' && pathKey(i.path).startsWith(prefix))
    .map((i) => ({ ...i, path: (i.path as string).slice(prefix.length) }));
}

/** Lowercased names of the attachments the notes embed (each read at its pinned version). */
async function embeddedNames(v: string, notes: Item[], signal: AbortSignal): Promise<Set<string>> {
  const out = new Set<string>();
  const queue = notes.filter((i) => typeof i.s3VersionId === 'string');
  const worker = async () => {
    for (let i = queue.shift(); i; i = queue.shift()) {
      checkAborted(signal);
      const body = await readText({
        path: '',
        key: noteObjectKey(v, i.id as string),
        versionId: i.s3VersionId as string,
        compress: true,
      });
      for (const name of embedNames(body)) out.add(name.toLowerCase());
    }
  };
  await Promise.all(Array.from({ length: READ_CONCURRENCY }, worker));
  return out;
}

async function plan(
  v: string,
  folder: string | undefined,
  signal: AbortSignal,
): Promise<{ entries: Entry[]; notes: number; files: number; skipped: number }> {
  const [allNotes, files] = await Promise.all([
    queryAll({
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
      ExpressionAttributeValues: { ':pk': `VAULT#${v}`, ':sk': 'NOTE#' },
    }),
    queryAll({
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
      ExpressionAttributeValues: { ':pk': `VAULT#${v}`, ':sk': 'FILE#' },
    }),
  ]);
  const notes = folder === undefined ? allNotes : underFolder(allNotes, folder);
  const wanted = folder === undefined ? undefined : await embeddedNames(v, notes, signal);
  const used = new Set<string>();
  const entries: Entry[] = [];
  let skipped = 0;
  const add = (e: Entry) => {
    const k = e.path.toLowerCase();
    if (used.has(k)) {
      skipped++;
      return false;
    }
    used.add(k);
    entries.push(e);
    return true;
  };
  let n = 0;
  for (const i of notes.sort((a, b) => String(a.path).localeCompare(String(b.path)))) {
    if (typeof i.path !== 'string' || typeof i.s3VersionId !== 'string') continue;
    if (
      add({
        path: i.path,
        key: noteObjectKey(v, i.id as string),
        versionId: i.s3VersionId,
        compress: true,
      })
    )
      n++;
  }
  let f = 0;
  for (const i of files.sort((a, b) => String(a.name).localeCompare(String(b.name)))) {
    if (i.status !== 'ready' || typeof i.name !== 'string') continue;
    if (wanted && !wanted.has(i.name.toLowerCase())) continue;
    // Most attachments (images, pdfs, media) are compressed already.
    if (
      add({
        path: `${ATTACHMENTS_DIR}/${i.name}`,
        key: fileObjectKey(v, i.id as string),
        compress: false,
      })
    )
      f++;
  }
  return { entries, notes: n, files: f, skipped };
}

async function openObject(e: Entry): Promise<NodeJS.ReadableStream> {
  const { Body } = await s3.send(
    new GetObjectCommand({ Bucket: BUCKET, Key: e.key, VersionId: e.versionId }),
  );
  if (!Body) return Readable.from([]);
  return Body as NodeJS.ReadableStream;
}

async function readText(e: Entry): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of await openObject(e)) chunks.push(Buffer.from(c as Uint8Array));
  return Buffer.concat(chunks).toString('utf8');
}

export async function exportVault(job: JobEvent, signal: AbortSignal): Promise<JobStats> {
  const { vaultId: v, jobId } = job;
  if (!(await isVaultLive(v))) throw new JobError('forbidden');
  const folder = (await getJob(v, jobId))?.folder;
  const { entries, notes, files, skipped } = await plan(v, folder, signal);
  checkAborted(signal);

  const zip = new ZipFile();
  const failed = new Promise<never>((_, reject) => {
    zip.on('error', reject);
    signal.addEventListener('abort', () => reject(new JobError('timeout')), { once: true });
  });
  failed.catch(() => {});
  const mtime = new Date();
  for (const e of entries) {
    zip.addReadStreamLazy(e.path, { mtime, compress: e.compress }, (cb) => {
      if (signal.aborted) return cb(new JobError('timeout'), Readable.from([]));
      openObject(e).then(
        (stream) => cb(null, stream),
        (err) => cb(err, Readable.from([])),
      );
    });
  }
  zip.end();

  const Key = exportObjectKey(v, jobId);
  const upload = new Upload({
    client: s3,
    params: {
      Bucket: BUCKET,
      Key,
      Body: zip.outputStream as Readable,
      ContentType: 'application/zip',
    },
    queueSize: 2,
    leavePartsOnError: false,
  });
  try {
    await Promise.race([upload.done(), failed]);
  } catch (err) {
    await upload.abort().catch(() => {});
    (zip.outputStream as Readable).destroy?.();
    throw err;
  }
  // The vault may have been marked deleting while we zipped it. Its purge sweeps exports/{v}/,
  // but a sweep that ran before the upload finished would miss the zip: delete it ourselves.
  if (!(await isVaultLive(v))) {
    await deleteAllVersions(Key, { exactKey: true });
    throw new JobError('forbidden');
  }
  return { notes, files, skipped, renamed: 0 };
}

export const handler = (event: unknown, ctx?: Context) => runJob('export', event, ctx, exportVault);
