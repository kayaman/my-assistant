import { Readable } from 'node:stream';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  type GetObjectCommandInput,
  HeadObjectCommand,
  type HeadObjectCommandInput,
  PutObjectCommand,
  type PutObjectCommandInput,
  S3Client,
} from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ZipFile } from 'yazl';
import { type FakeTable, fakeTable } from './fake-ddb';

process.env.TABLE_NAME = 'T';
process.env.DATA_BUCKET = 'B';
process.env.AWS_REGION = 'us-east-1';
process.env.AWS_ACCESS_KEY_ID = 'AKIDTEST';
process.env.AWS_SECRET_ACCESS_KEY = 'secret';
const { handler, importLimits } = await import('../src/jobs/import');
const { txRetry } = await import('../src/db/tx');
txRetry.sleep = async () => {};

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
let table: FakeTable;
/** Objects written: key -> bytes (note bodies and attachment uploads). */
let written: Map<string, Buffer>;
let zipBytes: Buffer;
const defaults = { ...importLimits };

const ctx = { getRemainingTimeInMillis: () => 900_000 };
const run = () => handler({ vaultId: 'v1', jobId: 'j1' }, ctx as never);

type Spec = [name: string, content: string | Buffer, opts?: { mode?: number; compress?: boolean }];
async function makeZip(entries: Spec[]): Promise<Buffer> {
  const zip = new ZipFile();
  for (const [name, content, opts] of entries) {
    if (name.endsWith('/')) zip.addEmptyDirectory(name.slice(0, -1));
    else zip.addBuffer(Buffer.isBuffer(content) ? content : Buffer.from(content), name, opts);
  }
  zip.end();
  const chunks: Buffer[] = [];
  for await (const c of zip.outputStream as Readable) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

/** Renames an entry in place (local header + central directory); same length only. */
function patchName(zip: Buffer, from: string, to: string): Buffer {
  expect(from.length).toBe(to.length);
  const out = Buffer.from(zip);
  const a = Buffer.from(from);
  let i = out.indexOf(a);
  expect(i).toBeGreaterThanOrEqual(0);
  while (i >= 0) {
    out.write(to, i);
    i = out.indexOf(a, i + 1);
  }
  return out;
}

/** Sets the "encrypted" general purpose bit on every entry. */
function patchEncrypted(zip: Buffer): Buffer {
  const out = Buffer.from(zip);
  for (let i = 0; i < out.length - 4; i++) {
    const sig = out.readUInt32LE(i);
    if (sig === 0x04034b50) out.writeUInt16LE(out.readUInt16LE(i + 6) | 1, i + 6);
    if (sig === 0x02014b50) out.writeUInt16LE(out.readUInt16LE(i + 8) | 1, i + 8);
  }
  return out;
}

const items = (prefix: string) => table.all().filter((i) => String(i.SK).startsWith(prefix));
const notes = () =>
  Object.fromEntries(
    items('NOTE#').map((n) => [
      n.path as string,
      written.get(`vaults/v1/notes/${n.id}.md`)?.toString('utf8'),
    ]),
  );
const files = () =>
  Object.fromEntries(
    items('FILE#').map((f) => [
      f.folder ? `${f.folder}/${f.name}` : (f.name as string),
      {
        status: f.status,
        type: f.contentType,
        bytes: written.get(`vaults/v1/files/${f.id}`)?.toString('utf8'),
      },
    ]),
  );
const jobItem = () => table.get('VAULT#v1', 'JOB#j1');

beforeEach(() => {
  ddb.reset();
  s3.reset();
  table = fakeTable(ddb);
  written = new Map();
  Object.assign(importLimits, defaults);
  table.put({ PK: 'VAULT#v1', SK: 'META', id: 'v1', name: 'V', ownerId: 'u1' });
  table.put({
    PK: 'VAULT#v1',
    SK: 'JOB#j1',
    id: 'j1',
    kind: 'import',
    status: 'queued',
    createdAt: 'x',
    createdBy: 'u1',
    startedAt: 'x',
  });
  s3.on(GetObjectCommand).callsFake((input: GetObjectCommandInput) => {
    if (input.Key !== 'imports/v1/j1.zip')
      throw Object.assign(new Error('nf'), { name: 'NoSuchKey' });
    return { Body: Readable.from([zipBytes]), VersionId: 'zv1', ContentLength: zipBytes.length };
  });
  let n = 0;
  s3.on(PutObjectCommand).callsFake(async (input: PutObjectCommandInput) => {
    const body = input.Body;
    let buf: Buffer;
    if (typeof body === 'string') buf = Buffer.from(body);
    else if (body instanceof Uint8Array) buf = Buffer.from(body);
    else {
      const chunks: Buffer[] = [];
      for await (const c of body as Readable) chunks.push(Buffer.from(c as Uint8Array));
      buf = Buffer.concat(chunks);
    }
    written.set(input.Key as string, buf);
    return { VersionId: `sv${++n}`, ETag: '"e"' };
  });
  s3.on(HeadObjectCommand).callsFake((input: HeadObjectCommandInput) => {
    const b = written.get(input.Key as string);
    if (!b) throw Object.assign(new Error('nf'), { name: 'NotFound' });
    return { ContentLength: b.length };
  });
  s3.on(DeleteObjectCommand).resolves({});
});

afterEach(() => {
  Object.assign(importLimits, defaults);
});

const deletedUpload = () =>
  s3
    .commandCalls(DeleteObjectCommand)
    .map((c) => c.args[0].input)
    .filter((i) => i.Key === 'imports/v1/j1.zip');

describe('ImportFn: happy path', () => {
  it('notes keep their paths, attachments become files, zip deleted, stats', async () => {
    zipBytes = await makeZip([
      ['Welcome.md', '# Hi\n![[cat.png]]'],
      ['Projects/plan.md', 'see [[Welcome]]'],
      ['Projects/', ''],
      ['assets/cat.png', 'PNG'],
      ['docs/manual.pdf', 'PDF'],
    ]);
    expect(await run()).toBe('done');
    expect(notes()).toEqual({
      'Welcome.md': '# Hi\n![[cat.png]]',
      'Projects/plan.md': 'see [[Welcome]]',
    });
    // M11b: each attachment lands in its zip folder (created on the way).
    expect(files()).toEqual({
      'assets/cat.png': { status: 'ready', type: 'image/png', bytes: 'PNG' },
      'docs/manual.pdf': { status: 'ready', type: 'application/pdf', bytes: 'PDF' },
    });
    expect(table.get('VAULT#v1', 'FOLDER#assets')).toMatchObject({ path: 'assets' });
    expect(table.get('VAULT#v1', 'FOLDER#docs')).toMatchObject({ path: 'docs' });
    expect(items('NOTE#').every((n) => n.updatedBy === 'u1')).toBe(true);
    expect(jobItem()).toMatchObject({
      status: 'done',
      stats: { notes: 2, files: 2, skipped: 0, renamed: 0 },
    });
    expect(deletedUpload()).toEqual([{ Bucket: 'B', Key: 'imports/v1/j1.zip', VersionId: 'zv1' }]);
  });

  it('skips .obsidian/, .trash/, __MACOSX/, dotfiles, empty files and oversized ones', async () => {
    importLimits.maxFileBytes = 10;
    importLimits.maxNoteBytes = 20;
    zipBytes = await makeZip([
      ['.obsidian/app.json', '{}'],
      ['.trash/old.md', 'old'],
      ['__MACOSX/._a.md', 'x'],
      ['notes/.DS_Store', 'x'],
      ['.hidden.md', 'x'],
      ['empty.bin', ''],
      ['big.png', 'x'.repeat(11)],
      ['big.md', 'y'.repeat(21)],
      ['ok.md', 'ok'],
    ]);
    expect(await run()).toBe('done');
    expect(Object.keys(notes())).toEqual(['ok.md']);
    expect(files()).toEqual({});
    expect(jobItem()?.stats).toEqual({ notes: 1, files: 0, skipped: 8, renamed: 0 });
  });

  it('top-level entries go into Files/ (created): no file sits at the top level', async () => {
    zipBytes = await makeZip([
      ['n.md', '![[cat.png]]'],
      ['cat.png', 'CAT'],
    ]);
    expect(await run()).toBe('done');
    expect(files()).toEqual({
      'Files/cat.png': { status: 'ready', type: 'image/png', bytes: 'CAT' },
    });
    expect(table.get('VAULT#v1', 'FOLDER#files')).toMatchObject({ path: 'Files' });
    // The only cat.png in the vault: the embed still finds it.
    expect(notes()['n.md']).toBe('![[cat.png]]');
  });

  it('backslash paths are normalized', async () => {
    zipBytes = patchName(await makeZip([['a_b/c.md', 'c']]), 'a_b/c.md', 'a\\b\\c.md');
    expect(await run()).toBe('done');
    expect(Object.keys(notes())).toEqual(['a/b/c.md']);
  });
});

describe('ImportFn: conflicts', () => {
  function existingNote(path: string) {
    table.put({ PK: 'VAULT#v1', SK: `PATH#${path.toLowerCase()}`, noteId: 'old' });
  }
  function existingFile(name: string, folder = '', id = 'old') {
    const nameKey = (folder ? `${folder}/${name}` : name).toLowerCase();
    table.put({ PK: 'VAULT#v1', SK: `FILENAME#${nameKey}`, fileId: id });
    table.put({
      PK: 'VAULT#v1',
      SK: `FILE#${id}`,
      id,
      name,
      folder,
      nameKey,
      size: 1,
      contentType: 'image/png',
      status: 'ready',
    });
    if (folder) table.put({ PK: 'VAULT#v1', SK: `FOLDER#${folder.toLowerCase()}`, path: folder });
  }
  /** Only the files this import wrote. */
  const imported = () =>
    Object.fromEntries(Object.entries(files()).filter(([, f]) => f.bytes !== undefined));

  it("a taken note path becomes '<name> (imported)[ n].md'", async () => {
    existingNote('a.md');
    existingNote('a (imported).md');
    existingNote('dir/b.md');
    zipBytes = await makeZip([
      ['a.md', 'A'],
      ['dir/b.md', 'B'],
    ]);
    expect(await run()).toBe('done');
    expect(notes()).toEqual({ 'a (imported) 2.md': 'A', 'dir/b (imported).md': 'B' });
    expect(jobItem()?.stats).toEqual({ notes: 2, files: 0, skipped: 0, renamed: 2 });
  });

  it('a taken attachment name is renamed in its folder and the embeds follow it', async () => {
    existingFile('cat.png', 'Files');
    zipBytes = await makeZip([
      ['n.md', 'a ![[cat.png]] b ![[Cat.png|200]] c ![[/cat.png#x]] d [[cat.png]] e ![[dog.png]]'],
      ['cat.png', 'NEWCAT'],
      ['dog.png', 'DOG'],
    ]);
    expect(await run()).toBe('done');
    expect(imported()).toEqual({
      'Files/cat (imported).png': { status: 'ready', type: 'image/png', bytes: 'NEWCAT' },
      'Files/dog.png': { status: 'ready', type: 'image/png', bytes: 'DOG' },
    });
    expect(notes()['n.md']).toBe(
      'a ![[Files/cat (imported).png]] b ![[Files/cat (imported).png|200]] c ![[Files/cat (imported).png#x]] d [[cat.png]] e ![[dog.png]]',
    );
    expect(jobItem()?.stats).toEqual({ notes: 1, files: 2, skipped: 0, renamed: 1 });
  });

  it('names are per folder: the same name elsewhere in the vault is no clash', async () => {
    existingFile('cat.png', 'Pets');
    zipBytes = await makeZip([
      ['Trip/a.md', '![[cat.png]]'],
      ['Trip/cat.png', 'TRIPCAT'],
    ]);
    expect(await run()).toBe('done');
    expect(imported()).toEqual({
      'Trip/cat.png': { status: 'ready', type: 'image/png', bytes: 'TRIPCAT' },
    });
    expect(notes()['Trip/a.md']).toBe('![[cat.png]]');
    expect(jobItem()?.stats).toEqual({ notes: 1, files: 1, skipped: 0, renamed: 0 });
  });

  it('an embed the vault would resolve to another file is rewritten to the vault path', async () => {
    // The vault already has a root cat.png; the zip's cat.png lives in img/. From the root
    // note, ![[cat.png]] would now find the old root file first: point it at img/ instead.
    existingFile('cat.png');
    zipBytes = await makeZip([
      ['n.md', '![[cat.png]] ![[img/cat.png|9]] ![[dog.png]]'],
      ['img/cat.png', 'NEWCAT'],
      ['img/dog.png', 'DOG'],
    ]);
    expect(await run()).toBe('done');
    expect(imported()).toEqual({
      'img/cat.png': { status: 'ready', type: 'image/png', bytes: 'NEWCAT' },
      'img/dog.png': { status: 'ready', type: 'image/png', bytes: 'DOG' },
    });
    expect(notes()['n.md']).toBe('![[img/cat.png]] ![[img/cat.png|9]] ![[dog.png]]');
  });

  it('two attachments with the same basename in different zip folders keep their folders', async () => {
    zipBytes = await makeZip([
      ['a/x.png', '1'],
      ['b/x.png', '2'],
    ]);
    expect(await run()).toBe('done');
    expect(Object.keys(files()).sort()).toEqual(['a/x.png', 'b/x.png']);
  });

  it("top-level attachments/ goes to Files/; embeds of 'attachments/<name>' follow", async () => {
    zipBytes = await makeZip([
      ['Trip/a.md', '![[pic.png]] ![[attachments/pic.png]] ![[Attachments/sub/deep.png]]'],
      ['attachments/pic.png', 'PIC'],
      ['Attachments/sub/deep.png', 'DEEP'],
      ['Trip/attachments/local.png', 'LOCAL'],
    ]);
    expect(await run()).toBe('done');
    expect(files()).toEqual({
      'Files/pic.png': { status: 'ready', type: 'image/png', bytes: 'PIC' },
      'sub/deep.png': { status: 'ready', type: 'image/png', bytes: 'DEEP' },
      'Trip/attachments/local.png': { status: 'ready', type: 'image/png', bytes: 'LOCAL' },
    });
    expect(table.get('VAULT#v1', 'FOLDER#attachments')).toBeUndefined();
    expect(notes()['Trip/a.md']).toBe('![[pic.png]] ![[Files/pic.png]] ![[sub/deep.png]]');
  });

  it('a vault export round-trips: folder files, and root files under attachments/ into Files/', async () => {
    zipBytes = await makeZip([
      ['Trip/plan.md', '![[photo.jpg]] ![[logo.png]]'],
      ['Trip/photo.jpg', 'TRIP'],
      ['attachments/photo.jpg', 'ROOT'],
      ['attachments/logo.png', 'LOGO'],
    ]);
    expect(await run()).toBe('done');
    expect(Object.keys(files()).sort()).toEqual([
      'Files/logo.png',
      'Files/photo.jpg',
      'Trip/photo.jpg',
    ]);
    expect(notes()['Trip/plan.md']).toBe('![[photo.jpg]] ![[logo.png]]');
    expect(jobItem()?.stats).toEqual({ notes: 1, files: 3, skipped: 0, renamed: 0 });
  });
});

describe('ImportFn: hostile archives fail with invalid_archive and write nothing', () => {
  async function expectInvalid() {
    expect(await run()).toBe('failed');
    expect(jobItem()).toMatchObject({ status: 'failed', error: 'invalid_archive' });
    expect(items('NOTE#')).toEqual([]);
    expect(items('FILE#')).toEqual([]);
    expect(deletedUpload()).toHaveLength(1);
  }

  it('not a zip', async () => {
    zipBytes = Buffer.from('this is not a zip file at all, sorry');
    await expectInvalid();
  });

  it("a '..' segment (zip slip)", async () => {
    zipBytes = patchName(
      await makeZip([
        ['ok.md', 'x'],
        ['xx/evil.md', 'x'],
      ]),
      'xx/evil.md',
      '../evil.md',
    );
    await expectInvalid();
  });

  it('a nested .. segment', async () => {
    zipBytes = patchName(await makeZip([['a/xx/b.md', 'x']]), 'a/xx/b.md', 'a/../b.md');
    await expectInvalid();
  });

  it('an absolute path', async () => {
    zipBytes = patchName(await makeZip([['xetc/a.md', 'x']]), 'xetc/a.md', '/etc/a.md');
    await expectInvalid();
  });

  it('a drive-letter path', async () => {
    zipBytes = patchName(await makeZip([['xxa.md', 'x']]), 'xxa.md', 'C:a.md');
    await expectInvalid();
  });

  it('a symlink entry', async () => {
    zipBytes = await makeZip([
      ['ok.md', 'x'],
      ['link.md', '/etc/passwd', { mode: 0o120777 }],
    ]);
    await expectInvalid();
  });

  it('an encrypted entry', async () => {
    zipBytes = patchEncrypted(await makeZip([['a.md', 'x']]));
    await expectInvalid();
  });

  it('a zip bomb entry (huge compression ratio)', async () => {
    zipBytes = await makeZip([['bomb.bin', Buffer.alloc(4 * 1024 * 1024)]]);
    await expectInvalid();
  });

  it('total uncompressed size over the cap', async () => {
    importLimits.maxTotalBytes = 100;
    zipBytes = await makeZip([
      ['a.md', 'a'.repeat(60)],
      ['b.md', 'b'.repeat(60)],
    ]);
    await expectInvalid();
  });

  it('too many entries', async () => {
    importLimits.maxEntries = 2;
    zipBytes = await makeZip([
      ['a.md', 'a'],
      ['b.md', 'b'],
      ['c.md', 'c'],
    ]);
    await expectInvalid();
  });
});

describe('ImportFn: lifecycle', () => {
  it('upload missing: failed with upload_missing', async () => {
    s3.on(GetObjectCommand).rejects(Object.assign(new Error('nf'), { name: 'NoSuchKey' }));
    expect(await run()).toBe('failed');
    expect(jobItem()).toMatchObject({ status: 'failed', error: 'upload_missing' });
  });

  it('a vault deleted mid-import: failed with forbidden', async () => {
    table.put({ PK: 'VAULT#v1', SK: 'META', id: 'v1', deleting: 'x' });
    zipBytes = await makeZip([['a.md', 'a']]);
    expect(await run()).toBe('failed');
    expect(jobItem()).toMatchObject({ status: 'failed', error: 'forbidden' });
  });

  it('a duplicate delivery does nothing', async () => {
    table.put({ ...jobItem(), status: 'running' });
    zipBytes = await makeZip([['a.md', 'a']]);
    expect(await run()).toBe('skipped');
    expect(items('NOTE#')).toEqual([]);
  });
});
