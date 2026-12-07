import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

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
