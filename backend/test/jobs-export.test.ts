import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  type GetObjectCommandInput,
  ListObjectVersionsCommand,
  PutObjectCommand,
  type PutObjectCommandInput,
  S3Client,
  UploadPartCommand,
  type UploadPartCommandInput,
} from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import * as yauzl from 'yauzl';
import { type FakeTable, fakeTable } from './fake-ddb';

process.env.TABLE_NAME = 'T';
process.env.DATA_BUCKET = 'B';
process.env.AWS_REGION = 'us-east-1';
const { handler } = await import('../src/jobs/export');

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
let table: FakeTable;
/** Object store: `${Key}@${VersionId ?? ''}` -> body. */
let objects: Map<string, string>;

const ctx = { getRemainingTimeInMillis: () => 900_000 };

function note(id: string, path: string, s3VersionId: string) {
  table.put({ PK: 'VAULT#v1', SK: `NOTE#${id}`, type: 'Note', id, path, s3VersionId, version: 2 });
}
function file(id: string, name: string, status = 'ready', folder?: string) {
  table.put({
    PK: 'VAULT#v1',
    SK: `FILE#${id}`,
    type: 'File',
    id,
    name,
    status,
    ...(folder === undefined ? {} : { folder }),
  });
}
function job(status = 'queued', folder?: string) {
  table.put({
    PK: 'VAULT#v1',
    SK: 'JOB#j1',
    id: 'j1',
    kind: 'export',
    status,
    createdAt: 'x',
    createdBy: 'u1',
    ...(folder === undefined ? {} : { folder }),
  });
}
const jobItem = () => table.get('VAULT#v1', 'JOB#j1');

async function unzip(buf: Buffer): Promise<Record<string, string>> {
  const zip = await yauzl.fromBufferPromise(buf, { lazyEntries: true });
  const out: Record<string, string> = {};
  for await (const entry of zip.eachEntry()) {
    const chunks: Buffer[] = [];
    for await (const c of await zip.openReadStreamPromise(entry)) chunks.push(c as Buffer);
    out[entry.fileName] = Buffer.concat(chunks).toString('utf8');
  }
  return out;
}

function uploaded(): { key: string; body: Buffer } {
  const calls = s3.commandCalls(PutObjectCommand);
  expect(calls).toHaveLength(1);
  const input = calls[0]!.args[0].input as PutObjectCommandInput;
  return { key: input.Key as string, body: Buffer.from(input.Body as Uint8Array) };
}

beforeEach(() => {
  ddb.reset();
  s3.reset();
  table = fakeTable(ddb);
  objects = new Map();
  table.put({ PK: 'VAULT#v1', SK: 'META', id: 'v1', name: 'V', ownerId: 'u1' });
  s3.on(GetObjectCommand).callsFake((input: GetObjectCommandInput) => {
    const body = objects.get(`${input.Key}@${input.VersionId ?? ''}`);
    if (body === undefined) throw Object.assign(new Error('nope'), { name: 'NoSuchKey' });
    return { Body: Readable.from([Buffer.from(body)]) };
  });
  s3.on(PutObjectCommand).resolves({ ETag: '"e"' });
});

describe('ExportFn', () => {
  it('zips every note at its pinned version and ready attachments under attachments/', async () => {
    job();
    note('n1', 'a.md', 'sv-a');
    note('n2', 'Projects/b.md', 'sv-b');
    objects.set('vaults/v1/notes/n1.md@sv-a', '# A');
    objects.set('vaults/v1/notes/n1.md@', 'LATEST, must not be used');
    objects.set('vaults/v1/notes/n2.md@sv-b', 'see [[a]]');
    file('f1', 'pic.png');
    file('f2', 'pending.png', 'pending');
    objects.set('vaults/v1/files/f1@', 'PNGDATA');
    // Trashed note: not under NOTE#, never exported.
    table.put({ PK: 'VAULT#v1', SK: 'TRASH#NOTE#n3', id: 'n3', path: 'gone.md', s3VersionId: 's' });
    table.put({ PK: 'VAULT#v1', SK: 'NOTEVER#n1#00000001', s3VersionId: 'old' });
    table.put({ PK: 'VAULT#v1', SK: 'FILENAME#pic.png', fileId: 'f1' });

    expect(await handler({ vaultId: 'v1', jobId: 'j1' }, ctx as never)).toBe('done');
    const { key, body } = uploaded();
    expect(key).toBe('exports/v1/j1.zip');
    expect(await unzip(body)).toEqual({
      'a.md': '# A',
      'Projects/b.md': 'see [[a]]',
      'attachments/pic.png': 'PNGDATA',
    });
    expect(jobItem()).toMatchObject({
      status: 'done',
      stats: { notes: 2, files: 1, skipped: 0, renamed: 0 },
    });
    expect(jobItem()?.finishedAt).toBeDefined();
  });

  it('a large export streams as a multipart upload', async () => {
    job();
    file('f1', 'big.bin');
    const big = randomBytes(4.5 * 1024 * 1024).toString('base64'); // 6 MB: two parts
    objects.set('vaults/v1/files/f1@', big);
    const parts = new Map<number, Buffer>();
    s3.on(CreateMultipartUploadCommand).resolves({ UploadId: 'up1' });
    s3.on(UploadPartCommand).callsFake(async (input: UploadPartCommandInput) => {
      const body = input.Body as Uint8Array | Readable;
      let buf: Buffer;
      if (body instanceof Uint8Array) buf = Buffer.from(body);
      else {
        const chunks: Buffer[] = [];
        for await (const c of body) chunks.push(Buffer.from(c as Uint8Array));
        buf = Buffer.concat(chunks);
      }
      parts.set(input.PartNumber as number, buf);
      return { ETag: `"p${input.PartNumber}"` };
    });
    s3.on(CompleteMultipartUploadCommand).resolves({});

    expect(await handler({ vaultId: 'v1', jobId: 'j1' }, ctx as never)).toBe('done');
    expect(s3.commandCalls(CreateMultipartUploadCommand)[0]!.args[0].input.Key).toBe(
      'exports/v1/j1.zip',
    );
    expect(parts.size).toBeGreaterThan(1);
    const whole = Buffer.concat([...parts.entries()].sort((a, b) => a[0] - b[0]).map((p) => p[1]));
    expect((await unzip(whole))['attachments/big.bin']).toBe(big);
  });

  it('an empty vault exports an empty zip', async () => {
    job();
    expect(await handler({ vaultId: 'v1', jobId: 'j1' }, ctx as never)).toBe('done');
    expect(await unzip(uploaded().body)).toEqual({});
  });

  it("releases the vault's export lock when the job is done or failed", async () => {
    job();
    table.put({ PK: 'VAULT#v1', SK: 'JOBLOCK#export', jobId: 'j1', expiresAt: 9e9 });
    expect(await handler({ vaultId: 'v1', jobId: 'j1' }, ctx as never)).toBe('done');
    expect(table.get('VAULT#v1', 'JOBLOCK#export')).toBeUndefined();

    table.put({ PK: 'VAULT#v1', SK: 'JOB#j2', id: 'j2', kind: 'export', status: 'queued' });
    table.put({ PK: 'VAULT#v1', SK: 'JOBLOCK#export', jobId: 'j2', expiresAt: 9e9 });
    note('n1', 'a.md', 'missing');
    expect(await handler({ vaultId: 'v1', jobId: 'j2' }, ctx as never)).toBe('failed');
    expect(table.get('VAULT#v1', 'JOBLOCK#export')).toBeUndefined();
  });

  it('never releases a lock held by another job', async () => {
    job();
    table.put({ PK: 'VAULT#v1', SK: 'JOBLOCK#export', jobId: 'other', expiresAt: 9e9 });
    expect(await handler({ vaultId: 'v1', jobId: 'j1' }, ctx as never)).toBe('done');
    expect(table.get('VAULT#v1', 'JOBLOCK#export')).toMatchObject({ jobId: 'other' });
  });

  it('a duplicate delivery (job no longer queued) does nothing', async () => {
    job('running');
    expect(await handler({ vaultId: 'v1', jobId: 'j1' }, ctx as never)).toBe('skipped');
    expect(s3.commandCalls(PutObjectCommand)).toHaveLength(0);
  });

  it('a missing object fails the job with internal, no partial zip left', async () => {
    job();
    note('n1', 'a.md', 'sv-a');
    expect(await handler({ vaultId: 'v1', jobId: 'j1' }, ctx as never)).toBe('failed');
    expect(jobItem()).toMatchObject({ status: 'failed', error: 'internal' });
  });

  it('a vault being deleted fails with forbidden', async () => {
    job();
    table.put({ PK: 'VAULT#v1', SK: 'META', id: 'v1', deleting: 'x' });
    expect(await handler({ vaultId: 'v1', jobId: 'j1' }, ctx as never)).toBe('failed');
    expect(jobItem()).toMatchObject({ status: 'failed', error: 'forbidden' });
  });

  it('the vault is deleted while the export runs: the zip is deleted (every version), job failed', async () => {
    job();
    note('n1', 'a.md', 'sv-a');
    objects.set('vaults/v1/notes/n1.md@sv-a', '# A');
    s3.on(PutObjectCommand).callsFake(() => {
      // Account deletion marks the vault (and its purge sweeps exports/v1/) mid-upload.
      table.put({ PK: 'VAULT#v1', SK: 'META', id: 'v1', deleting: 'x' });
      return { ETag: '"e"', VersionId: 'z1' };
    });
    s3.on(ListObjectVersionsCommand).resolves({
      Versions: [
        { Key: 'exports/v1/j1.zip', VersionId: 'z1' },
        { Key: 'exports/v1/j1.zip.other', VersionId: 'q' },
      ],
      DeleteMarkers: [{ Key: 'exports/v1/j1.zip', VersionId: 'z0' }],
      IsTruncated: false,
    });
    s3.on(DeleteObjectsCommand).resolves({});

    expect(await handler({ vaultId: 'v1', jobId: 'j1' }, ctx as never)).toBe('failed');
    expect(jobItem()).toMatchObject({ status: 'failed', error: 'forbidden' });
    expect(s3.commandCalls(ListObjectVersionsCommand)[0]!.args[0].input.Prefix).toBe(
      'exports/v1/j1.zip',
    );
    const deleted = s3
      .commandCalls(DeleteObjectsCommand)
      .flatMap((c) => c.args[0].input.Delete?.Objects ?? []);
    expect(deleted).toEqual([
      { Key: 'exports/v1/j1.zip', VersionId: 'z1' },
      { Key: 'exports/v1/j1.zip', VersionId: 'z0' },
    ]);
  });

  it('runs out of time mid-export: marked failed with timeout', async () => {
    job();
    note('n1', 'a.md', 'sv-a');
    s3.on(GetObjectCommand).callsFake(async () => {
      await new Promise((r) => setTimeout(r, 300));
      return { Body: Readable.from([Buffer.from('slow')]) };
    });
    const { runLimits } = await import('../src/jobs/run');
    const reserve = runLimits.reserveMs;
    runLimits.reserveMs = 950; // 50 ms of budget
    try {
      const res = await handler({ vaultId: 'v1', jobId: 'j1' }, {
        getRemainingTimeInMillis: () => 1000,
      } as never);
      expect(res).toBe('failed');
      expect(jobItem()).toMatchObject({ status: 'failed', error: 'timeout' });
    } finally {
      runLimits.reserveMs = reserve;
    }
  });

  it('no time left at all: failed with timeout before any work', async () => {
    job();
    const res = await handler({ vaultId: 'v1', jobId: 'j1' }, {
      getRemainingTimeInMillis: () => 1000,
    } as never);
    expect(res).toBe('failed');
    expect(jobItem()).toMatchObject({ status: 'failed', error: 'timeout' });
    expect(s3.commandCalls(PutObjectCommand)).toHaveLength(0);
  });

  it('a bad event is ignored', async () => {
    expect(await handler({ vaultId: 'v1' }, ctx as never)).toBe('skipped');
  });
});

describe('ExportFn with a folder', () => {
  function vault() {
    note('n1', 'Projects/plan.md', 's1');
    note('n2', 'projects/Deep/Nested/spec.md', 's2');
    note('n3', 'Projects2/other.md', 's3');
    note('n4', 'root.md', 's4');
    objects.set('vaults/v1/notes/n1.md@s1', 'see ![[Pic.PNG|200]] and ![[doc.pdf#page=2]]');
    objects.set(
      'vaults/v1/notes/n2.md@s2',
      '![[pic.png]]\n```\n![[fenced.png]]\n```\n![[pending.png]]',
    );
    objects.set('vaults/v1/notes/n3.md@s3', '![[unused.png]]');
    objects.set('vaults/v1/notes/n4.md@s4', '![[root.png]]');
    for (const [id, name, status] of [
      ['f1', 'pic.png', 'ready'],
      ['f2', 'doc.pdf', 'ready'],
      ['f3', 'unused.png', 'ready'],
      ['f4', 'fenced.png', 'ready'],
      ['f5', 'pending.png', 'pending'],
      ['f6', 'root.png', 'ready'],
    ] as const) {
      file(id, name, status);
      objects.set(`vaults/v1/files/${id}@`, name.toUpperCase());
    }
  }

  it('zips only the notes under the folder (any depth, any case), at paths relative to it', async () => {
    job('queued', 'Projects');
    vault();
    expect(await handler({ vaultId: 'v1', jobId: 'j1' }, ctx as never)).toBe('done');
    expect(await unzip(uploaded().body)).toEqual({
      'plan.md': 'see ![[Pic.PNG|200]] and ![[doc.pdf#page=2]]',
      'Deep/Nested/spec.md': '![[pic.png]]\n```\n![[fenced.png]]\n```\n![[pending.png]]',
      'attachments/doc.pdf': 'DOC.PDF',
      'attachments/pic.png': 'PIC.PNG',
    });
    expect(jobItem()).toMatchObject({
      status: 'done',
      stats: { notes: 2, files: 2, skipped: 0, renamed: 0 },
    });
  });

  it('a nested folder exports just its subtree', async () => {
    job('queued', 'Projects/Deep');
    vault();
    expect(await handler({ vaultId: 'v1', jobId: 'j1' }, ctx as never)).toBe('done');
    expect(await unzip(uploaded().body)).toEqual({
      'Nested/spec.md': '![[pic.png]]\n```\n![[fenced.png]]\n```\n![[pending.png]]',
      'attachments/pic.png': 'PIC.PNG',
    });
  });

  it('a folder without notes exports an empty zip', async () => {
    job('queued', 'Empty');
    vault();
    expect(await handler({ vaultId: 'v1', jobId: 'j1' }, ctx as never)).toBe('done');
    expect(await unzip(uploaded().body)).toEqual({});
    expect(jobItem()).toMatchObject({ stats: { notes: 0, files: 0, skipped: 0, renamed: 0 } });
  });

  it('without a folder the vault export is unchanged: every note and every ready file', async () => {
    job();
    vault();
    expect(await handler({ vaultId: 'v1', jobId: 'j1' }, ctx as never)).toBe('done');
    expect(Object.keys(await unzip(uploaded().body)).sort()).toEqual([
      'Projects/plan.md',
      'Projects2/other.md',
      'attachments/doc.pdf',
      'attachments/fenced.png',
      'attachments/pic.png',
      'attachments/root.png',
      'attachments/unused.png',
      'projects/Deep/Nested/spec.md',
      'root.md',
    ]);
  });
});

describe('M11b: files in folders', () => {
  function vault() {
    note('n1', 'Trip/plan.md', 's1');
    note('n2', 'Trip/Day 1/log.md', 's2');
    note('n3', 'Work/w.md', 's3');
    objects.set(
      'vaults/v1/notes/n1.md@s1',
      '![[photo.jpg]] ![[logo.png]] ![[Work/chart.png]] ![[shared.png]]',
    );
    objects.set('vaults/v1/notes/n2.md@s2', '![[photo.jpg]] ![[map.png]]');
    objects.set('vaults/v1/notes/n3.md@s3', '![[chart.png]]');
    for (const [id, name, folder] of [
      ['f1', 'photo.jpg', 'Trip'],
      ['f2', 'photo.jpg', 'Trip/Day 1'],
      ['f3', 'logo.png', ''],
      ['f4', 'chart.png', 'Work'],
      ['f5', 'map.png', 'Other'],
      ['f6', 'unused.png', 'Trip/Day 1'],
      ['f7', 'shared.png', undefined], // pre-M11b item: root
      ['f8', 'photo.jpg', ''],
    ] as const) {
      file(id, name, 'ready', folder);
      objects.set(`vaults/v1/files/${id}@`, `${folder ?? ''}|${name}`);
    }
  }

  it('vault export: files at <folder>/<name>, root files under attachments/', async () => {
    job();
    vault();
    expect(await handler({ vaultId: 'v1', jobId: 'j1' }, ctx as never)).toBe('done');
    const zip = await unzip(uploaded().body);
    expect(Object.keys(zip).sort()).toEqual([
      'Other/map.png',
      'Trip/Day 1/log.md',
      'Trip/Day 1/photo.jpg',
      'Trip/Day 1/unused.png',
      'Trip/photo.jpg',
      'Trip/plan.md',
      'Work/chart.png',
      'Work/w.md',
      'attachments/logo.png',
      'attachments/photo.jpg',
      'attachments/shared.png',
    ]);
    expect(zip['Trip/Day 1/photo.jpg']).toBe('Trip/Day 1|photo.jpg');
    expect(zip['attachments/photo.jpg']).toBe('|photo.jpg');
    expect(jobItem()).toMatchObject({ stats: { notes: 3, files: 8, skipped: 0 } });
  });

  it('folder export: the subtree files at relative paths + embedded files from elsewhere', async () => {
    job('queued', 'trip');
    vault();
    expect(await handler({ vaultId: 'v1', jobId: 'j1' }, ctx as never)).toBe('done');
    const zip = await unzip(uploaded().body);
    expect(Object.keys(zip).sort()).toEqual([
      'Day 1/log.md',
      'Day 1/photo.jpg',
      'Day 1/unused.png',
      'attachments/chart.png',
      'attachments/logo.png',
      'attachments/map.png',
      'attachments/shared.png',
      'photo.jpg',
      'plan.md',
    ]);
    // photo.jpg resolves inside the folder (no root copy), chart.png by its vault path.
    expect(zip['photo.jpg']).toBe('Trip|photo.jpg');
    expect(zip['attachments/chart.png']).toBe('Work|chart.png');
    expect(jobItem()).toMatchObject({ stats: { notes: 2, files: 7, skipped: 0 } });
  });

  it('folder export: two embedded files of the same name from elsewhere: the second is skipped', async () => {
    job('queued', 'A');
    note('n1', 'A/x.md', 's1');
    objects.set('vaults/v1/notes/n1.md@s1', '![[B/pic.png]] ![[C/pic.png]]');
    file('f1', 'pic.png', 'ready', 'B');
    file('f2', 'pic.png', 'ready', 'C');
    objects.set('vaults/v1/files/f1@', 'B');
    objects.set('vaults/v1/files/f2@', 'C');
    expect(await handler({ vaultId: 'v1', jobId: 'j1' }, ctx as never)).toBe('done');
    expect(await unzip(uploaded().body)).toEqual({
      'x.md': '![[B/pic.png]] ![[C/pic.png]]',
      'attachments/pic.png': 'B',
    });
    expect(jobItem()).toMatchObject({ stats: { notes: 1, files: 1, skipped: 1 } });
  });
});
