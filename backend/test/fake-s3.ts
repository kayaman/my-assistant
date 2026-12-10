/**
 * An in-memory versioned bucket wired into an aws-sdk-client-mock of S3Client: Put (returns a
 * new VersionId), Get (exact version or latest; IfNoneMatch on the ETag), Head, Delete (a
 * version, or a delete marker without one), DeleteObjects (exact versions) and ListObjectVersions
 * by prefix (one page).
 */
import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectVersionsCommand,
  NoSuchKey,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import type { AwsClientStub } from 'aws-sdk-client-mock';

export type Version = { Key: string; VersionId: string; body: string; marker?: boolean };

export type FakeBucket = {
  versions: Version[];
  /** The latest non-marker body of `key`, or undefined. */
  latest(key: string): string | undefined;
  put(key: string, body: string): string;
  keys(): string[];
};

export function fakeBucket(s3: AwsClientStub<S3Client>): FakeBucket {
  let seq = 0;
  const b: FakeBucket = {
    versions: [],
    latest: (key) => {
      const v = b.versions.filter((x) => x.Key === key).at(-1);
      return v && !v.marker ? v.body : undefined;
    },
    put: (key, body) => {
      const VersionId = `ver${++seq}`;
      b.versions.push({ Key: key, VersionId, body });
      return VersionId;
    },
    keys: () => [...new Set(b.versions.map((v) => v.Key))],
  };
  const etag = (v: Version) => `"${v.Key}@${v.VersionId}"`;
  const missing = () =>
    new NoSuchKey({ message: 'no such key', $metadata: { httpStatusCode: 404 } });

  s3.on(PutObjectCommand).callsFake((input: { Key: string; Body: unknown }) => ({
    VersionId: b.put(input.Key, String(input.Body)),
  }));
  s3.on(GetObjectCommand).callsFake(
    (input: { Key: string; VersionId?: string; IfNoneMatch?: string }) => {
      const v = input.VersionId
        ? b.versions.find((x) => x.Key === input.Key && x.VersionId === input.VersionId)
        : b.versions.filter((x) => x.Key === input.Key).at(-1);
      if (!v || v.marker) throw missing();
      if (input.IfNoneMatch && input.IfNoneMatch === etag(v)) {
        throw Object.assign(new Error('not modified'), {
          name: 'NotModified',
          $metadata: { httpStatusCode: 304 },
        });
      }
      return {
        Body: {
          transformToString: async () => v.body,
          transformToByteArray: async () => new Uint8Array(Buffer.from(v.body, 'utf8')),
        },
        ETag: etag(v),
      };
    },
  );
  s3.on(HeadObjectCommand).callsFake((input: { Key: string }) => {
    const v = b.versions.filter((x) => x.Key === input.Key).at(-1);
    if (!v || v.marker) throw Object.assign(new Error('nf'), { name: 'NotFound' });
    return { ContentLength: v.body.length };
  });
  s3.on(DeleteObjectCommand).callsFake((input: { Key: string; VersionId?: string }) => {
    if (input.VersionId) {
      b.versions = b.versions.filter(
        (x) => !(x.Key === input.Key && x.VersionId === input.VersionId),
      );
    } else {
      b.versions.push({ Key: input.Key, VersionId: `ver${++seq}`, body: '', marker: true });
    }
    return {};
  });
  s3.on(DeleteObjectsCommand).callsFake(
    (input: { Delete?: { Objects?: { Key: string; VersionId?: string }[] } }) => {
      for (const o of input.Delete?.Objects ?? []) {
        b.versions = b.versions.filter((x) => !(x.Key === o.Key && x.VersionId === o.VersionId));
      }
      return {};
    },
  );
  s3.on(ListObjectVersionsCommand).callsFake((input: { Prefix?: string }) => {
    const all = b.versions.filter((x) => x.Key.startsWith(input.Prefix ?? ''));
    return {
      Versions: all.filter((x) => !x.marker).map(({ Key, VersionId }) => ({ Key, VersionId })),
      DeleteMarkers: all.filter((x) => x.marker).map(({ Key, VersionId }) => ({ Key, VersionId })),
      IsTruncated: false,
    };
  });
  return b;
}
