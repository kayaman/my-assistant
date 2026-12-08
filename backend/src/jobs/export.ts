/**
 * ExportFn: zips a vault into exports/{v}/{job}.zip.
 *
 * Every note (NOTE# items; trashed notes live under TRASH# and are left out) at its path, read
 * at its pinned s3VersionId, plus every ready attachment under 'attachments/<name>'. The zip is
 * streamed: yazl pulls one object at a time (lazy read streams) and lib-storage's Upload sends
 * the output as a multipart upload, so memory stays bounded whatever the vault's size.
 * Vault liveness is checked before and again after the upload: a vault deleted meanwhile gets
 * no 'done' export, and its zip (every version) is deleted.
 */
import { Readable } from 'node:stream';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import type { Context } from 'aws-lambda';
import { ZipFile } from 'yazl';
import { queryAll } from '../db/batch';
import { isVaultLive } from '../db/guards';
import { fileObjectKey, noteObjectKey } from '../db/keys';
import { BUCKET, deleteAllVersions, s3 } from '../db/s3';
import { checkAborted, JobError, type JobEvent, runJob } from './run';
import { exportObjectKey, type JobStats } from './store';

export const ATTACHMENTS_DIR = 'attachments';

type Entry = { path: string; key: string; versionId?: string; compress: boolean };

async function plan(
  v: string,
): Promise<{ entries: Entry[]; notes: number; files: number; skipped: number }> {
  const [notes, files] = await Promise.all([
    queryAll({
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
      ExpressionAttributeValues: { ':pk': `VAULT#${v}`, ':sk': 'NOTE#' },
    }),
    queryAll({
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
      ExpressionAttributeValues: { ':pk': `VAULT#${v}`, ':sk': 'FILE#' },
    }),
  ]);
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

export async function exportVault(job: JobEvent, signal: AbortSignal): Promise<JobStats> {
  const { vaultId: v, jobId } = job;
  if (!(await isVaultLive(v))) throw new JobError('forbidden');
  const { entries, notes, files, skipped } = await plan(v);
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
