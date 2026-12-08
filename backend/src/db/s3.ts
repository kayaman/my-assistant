import {
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectVersionsCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';

export const s3 = new S3Client({});

export const BUCKET = process.env.DATA_BUCKET as string;

/** Writes a new object version and returns its VersionId (the bucket must be versioned). */
export async function putBody(key: string, body: string): Promise<string> {
  const { VersionId } = await s3.send(
    new PutObjectCommand({
      Bucket: BUCKET,
      Key: key,
      Body: body,
      ContentType: 'text/markdown; charset=utf-8',
    }),
  );
  if (!VersionId) throw new Error(`no VersionId for ${key}: is the data bucket versioned?`);
  return VersionId;
}

/** Reads one exact object version; never "latest" (a failed save may leave a stray latest). */
export async function getBody(key: string, versionId: string): Promise<string> {
  const { Body } = await s3.send(
    new GetObjectCommand({ Bucket: BUCKET, Key: key, VersionId: versionId }),
  );
  return Body ? await Body.transformToString('utf-8') : '';
}

/**
 * Deletes every object version and delete marker under `prefix` (or, with `exactKey`, of the
 * one object named `prefix`; a prefix also matches longer keys), with ListObjectVersions +
 * DeleteObjects (up to 1000 per call). Returns false when `outOfTime()` said to stop between
 * pages (call again to continue: only deletes, so restarting is safe). A partial DeleteObjects
 * failure throws.
 */
export async function deleteAllVersions(
  prefix: string,
  opts: { exactKey?: boolean; outOfTime?: () => boolean } = {},
): Promise<boolean> {
  let KeyMarker: string | undefined;
  let VersionIdMarker: string | undefined;
  do {
    const res = await s3.send(
      new ListObjectVersionsCommand({
        Bucket: BUCKET,
        Prefix: prefix,
        MaxKeys: 1000,
        KeyMarker,
        VersionIdMarker,
      }),
    );
    const objects = [...(res.Versions ?? []), ...(res.DeleteMarkers ?? [])]
      .filter((o) => !opts.exactKey || o.Key === prefix)
      .map((o) => ({ Key: o.Key as string, VersionId: o.VersionId }));
    for (let i = 0; i < objects.length; i += 1000) {
      const out = await s3.send(
        new DeleteObjectsCommand({
          Bucket: BUCKET,
          Delete: { Objects: objects.slice(i, i + 1000), Quiet: true },
        }),
      );
      if (out?.Errors?.length) {
        const e = out.Errors[0];
        throw new Error(
          `DeleteObjects: ${out.Errors.length} failed, e.g. ${e?.Key}@${e?.VersionId}: ${e?.Code} ${e?.Message ?? ''}`,
        );
      }
    }
    const more = res.IsTruncated === true;
    KeyMarker = more ? res.NextKeyMarker : undefined;
    VersionIdMarker = more ? res.NextVersionIdMarker : undefined;
    if (more && opts.outOfTime?.()) return false;
  } while (KeyMarker);
  return true;
}
