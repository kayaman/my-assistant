import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import type { SQSEvent } from 'aws-lambda';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import { call, mkFileIn, mkNote, type World, world } from './harness';

process.env.MOVE_FUNCTION_NAME = 'notes-move';
const { handler: moveFn, moveHooks, moveLimits } = await import('../src/jobs/move');
const { handler: indexer } = await import('../src/handlers/indexer');

const lambda = mockClient(LambdaClient);
const ctx = { getRemainingTimeInMillis: () => 900_000 };

let w: World;
let consumed = 0;
beforeEach(() => {
  w = world();
  consumed = 0;
  lambda.reset();
  lambda.on(InvokeCommand).resolves({ StatusCode: 202 });
  moveHooks.afterNote = async () => {};
  moveHooks.afterPass = async () => {};
  moveHooks.afterFolders = async () => {};
  moveLimits.concurrency = 4;
});

const MOVE = 'POST /api/vaults/{vaultId}/folders/move';
const move = (body: unknown, sub = 'u1') => call(MOVE, { body, sub });
const jobOf = async (id: string) =>
  (await call('GET /api/vaults/{vaultId}/jobs/{jobId}', { params: { jobId: id } })).json.job;
const run = (jobId: string) => moveFn({ vaultId: 'v1', jobId }, ctx as never);

/** Starts the move through the API, runs the worker, returns the finished job. */
async function moveAndRun(from: string, to: string) {
  const res = await move({ from, to });
  expect(res.status, JSON.stringify(res.json)).toBe(202);
  await run(res.json.job.id);
  return jobOf(res.json.job.id);
}

const tree = async () => (await call('GET /api/vaults/{vaultId}/tree')).json;
const note = async (id: string) =>
  (await call('GET /api/vaults/{vaultId}/notes/{noteId}', { params: { noteId: id } })).json;
const sks = (prefix: string) =>
  w.table
    .all()
    .map((i) => String(i.SK))
    .filter((sk) => sk.startsWith(prefix))
    .sort();
const folderItems = () =>
  w.table
    .all()
    .filter((i) => String(i.SK).startsWith('FOLDER#'))
    .map((i) => i.path as string)
    .sort();
const mkFolder = (path: string) =>
  call('POST /api/vaults/{vaultId}/folders', { body: { path } }).then((r) => {
    expect(r.status).toBe(201);
  });

/** Feeds every index-queue message sent so far to the indexer (relinks included). */
async function drain(rounds = 8) {
  for (let r = 0; r < rounds; r++) {
    const msgs = w.sent().slice(consumed);
    if (!msgs.length) return;
    consumed += msgs.length;
    const res = await indexer({
      Records: msgs.map((m, i) => ({ messageId: `m${consumed}-${i}`, body: JSON.stringify(m) })),
    } as SQSEvent);
    expect(res.batchItemFailures).toEqual([]);
  }
}

/** A pending (not completed) upload in `folder`. */
function mkPending(id: string, folder: string, name: string) {
  const nameKey = `${folder}/${name}`.toLowerCase();
  w.table.put({
    PK: 'VAULT#v1',
    SK: `FILE#${id}`,
    type: 'File',
    id,
    name,
    folder,
    nameKey,
    size: 3,
    contentType: 'image/png',
    status: 'pending',
    createdAt: new Date().toISOString(),
    createdBy: 'u1',
  });
  w.table.put({ PK: 'VAULT#v1', SK: `FILENAME#${nameKey}`, type: 'FileName', fileId: id });
}

describe('POST folders/move', () => {
  it('editor: 202 queued move job carrying from/to, MoveFn invoked asynchronously', async () => {
    await mkNote('Projects/Old/a.md');
    const res = await move({ from: ' projects/old/ ', to: 'Archive/Old' }, 'u2');
    expect(res.status).toBe(202);
    // `from` takes the stored casing; `to` is normalized.
    expect(res.json.job).toMatchObject({
      kind: 'move',
      status: 'queued',
      from: 'Projects/Old',
      to: 'Archive/Old',
    });
    const calls = lambda.commandCalls(InvokeCommand).map((c) => c.args[0].input);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ FunctionName: 'notes-move', InvocationType: 'Event' });
    expect(JSON.parse(new TextDecoder().decode(calls[0]?.Payload as Uint8Array))).toEqual({
      vaultId: 'v1',
      jobId: res.json.job.id,
    });
    expect(await jobOf(res.json.job.id)).toMatchObject({ from: 'Projects/Old', to: 'Archive/Old' });
  });

  it('viewer: 403, no job', async () => {
    await mkNote('A/x.md');
    const res = await move({ from: 'A', to: 'B' }, 'u3');
    expect(res.status).toBe(403);
    expect(sks('JOB#')).toEqual([]);
  });

  it('bad bodies: invalid_body for non-strings, invalid_path for bad paths', async () => {
    await mkNote('A/x.md');
    for (const body of [{ from: 'A' }, { from: 1, to: 'B' }, { from: 'A', to: null }]) {
      const res = await move(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.json.error).toBe('invalid_body');
    }
    for (const body of [
      { from: 'A', to: '' },
      { from: 'A', to: '.hidden' },
      { from: 'A', to: 'x:y' },
    ]) {
      const res = await move(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.json.error).toBe('invalid_path');
    }
  });

  it('into itself or onto itself: 400 invalid_path', async () => {
    await mkNote('A/B/x.md');
    for (const to of ['A/B', 'A/B/C', 'a/b/c', 'a/B']) {
      const res = await move({ from: 'A/B', to });
      expect(res.status, to).toBe(400);
      expect(res.json.error).toBe('invalid_path');
    }
    expect(sks('JOB#')).toEqual([]);
  });

  it('unknown source folder: 404 folder_not_found', async () => {
    const res = await move({ from: 'Nope', to: 'Other' });
    expect(res.status).toBe(404);
    expect(res.json.error).toBe('folder_not_found');
  });

  it('a folder at the target (any case): 409 path_taken, never merged', async () => {
    await mkNote('A/x.md');
    await mkNote('Archive/y.md');
    const res = await move({ from: 'A', to: 'archive' });
    expect(res.status).toBe(409);
    expect(res.json.error).toBe('path_taken');
    expect(sks('JOB#')).toEqual([]);
  });

  it('a note at the target: 409 path_taken', async () => {
    await mkNote('A/x.md');
    await mkNote('Done.md');
    const res = await move({ from: 'A', to: 'done.MD' });
    expect(res.status).toBe(409);
    expect(res.json.error).toBe('path_taken');
  });

  it('another move queued or running: 409 job_running with its id', async () => {
    await mkNote('A/x.md');
    await mkNote('B/y.md');
    const first = await move({ from: 'A', to: 'C' });
    expect(first.status).toBe(202);
    const res = await move({ from: 'B', to: 'D' });
    expect(res.status).toBe(409);
    expect(res.json).toEqual({ error: 'job_running', jobId: first.json.job.id });
  });
});

describe('MoveFn', () => {
  it('moves a nested folder: notes, subfolders (empty ones too), ready and pending files', async () => {
    const a = await mkNote('Projects/Old/a.md', 'A body ![[pic.png]]');
    const b = await mkNote('Projects/Old/sub/b.md', 'B body');
    const outside = await mkNote('Projects/Older/x.md', 'x');
    await mkFolder('Projects/Old/empty');
    mkFileIn(w, 'f1', 'Projects/Old', 'pic.png');
    mkFileIn(w, 'f2', 'Projects/Old/sub', 'doc.png');
    mkPending('f3', 'Projects/Old/sub', 'up.png');

    const job = await moveAndRun('Projects/Old', 'Archive/Old');
    expect(job).toMatchObject({
      status: 'done',
      from: 'Projects/Old',
      to: 'Archive/Old',
      stats: { notes: 2, files: 3, skipped: 0, renamed: 0 },
    });

    expect(folderItems()).toEqual([
      'Archive',
      'Archive/Old',
      'Archive/Old/empty',
      'Archive/Old/sub',
      'Projects',
      'Projects/Older',
    ]);
    const t = await tree();
    expect(t.notes.map((n: { path: string }) => n.path)).toEqual([
      'Archive/Old/a.md',
      'Archive/Old/sub/b.md',
      'Projects/Older/x.md',
    ]);
    // Same body, a new version with a history entry, by the mover.
    const na = await note(a.id);
    expect(na).toMatchObject({ body: 'A body ![[pic.png]]', version: 2, updatedBy: 'u1' });
    expect((await note(b.id)).version).toBe(2);
    expect((await note(outside.id)).version).toBe(1);
    expect(sks('PATH#')).toEqual([
      'PATH#archive/old/a.md',
      'PATH#archive/old/sub/b.md',
      'PATH#projects/older/x.md',
    ]);
    // Files keep their ids; their name locks follow them.
    const files = w.table.all().filter((i) => String(i.SK).startsWith('FILE#'));
    expect(Object.fromEntries(files.map((f) => [f.id, f.folder]))).toEqual({
      f1: 'Archive/Old',
      f2: 'Archive/Old/sub',
      f3: 'Archive/Old/sub',
    });
    expect(sks('FILENAME#')).toEqual([
      'FILENAME#archive/old/pic.png',
      'FILENAME#archive/old/sub/doc.png',
      'FILENAME#archive/old/sub/up.png',
    ]);
    // Search index updates were queued for each moved note.
    const upserts = w.sent().filter((m) => m.op === 'upsert' && m.noteId === a.id);
    expect(upserts.length).toBeGreaterThanOrEqual(2);
    // The lock is released.
    expect(sks('JOBLOCK#')).toEqual([]);
  });

  it('moves a folder to the root and into another existing folder', async () => {
    await mkNote('Deep/Er/Inbox/n.md');
    await mkNote('Target/t.md');
    expect((await moveAndRun('Deep/Er/Inbox', 'Inbox')).status).toBe('done');
    expect((await moveAndRun('Inbox', 'target/Inbox')).status).toBe('done');
    // The existing parent keeps its casing.
    const t = await tree();
    expect(t.notes.map((n: { path: string }) => n.path).sort()).toEqual([
      'Target/Inbox/n.md',
      'Target/t.md',
    ]);
    expect(folderItems()).toEqual(['Deep', 'Deep/Er', 'Target', 'Target/Inbox']);
  });

  it('rewrites [[path links]] in other notes; [[title]] links stay', async () => {
    const plan = await mkNote('Projects/Old/Plan.md', 'plan');
    const idx = await mkNote('Index.md', 'see [[Projects/Old/Plan]] and [[Plan]]');
    await drain();
    expect((await moveAndRun('Projects/Old', 'Archive/Old')).status).toBe('done');
    expect(w.sent()).toContainEqual({
      type: 'relink',
      vaultId: 'v1',
      noteId: plan.id,
      fromPath: 'Projects/Old/Plan.md',
      toPath: 'Archive/Old/Plan.md',
      userId: 'u1',
    });
    await drain();
    expect((await note(idx.id)).body).toBe('see [[Archive/Old/Plan]] and [[Plan]]');
  });

  it('case-only rename: rewrites the display casing of folders, notes and files', async () => {
    const a = await mkNote('Work/projects/a.md', 'a');
    await mkNote('Work/projects/Sub/b.md', 'b');
    mkFileIn(w, 'f1', 'Work/projects/Sub', 'pic.png');
    const before = sks('FOLDER#');

    const job = await moveAndRun('work/projects', 'Work/Projects');
    expect(job).toMatchObject({ status: 'done', from: 'Work/projects', to: 'Work/Projects' });
    expect(job.stats).toMatchObject({ notes: 2, files: 1 });
    expect(sks('FOLDER#')).toEqual(before);
    expect(folderItems()).toEqual(['Work', 'Work/Projects', 'Work/Projects/Sub']);
    const t = await tree();
    expect(t.notes.map((n: { path: string }) => n.path)).toEqual([
      'Work/Projects/a.md',
      'Work/Projects/Sub/b.md',
    ]);
    expect(t.files[0]).toMatchObject({ id: 'f1', folder: 'Work/Projects/Sub' });
    expect((await note(a.id)).version).toBe(2);
    expect(w.sent().filter((m) => m.type === 'relink')).toEqual([]);
  });

  it('a rerun after a partial move (dead worker) completes it', async () => {
    await mkNote('Old/a.md');
    await mkNote('Old/b.md');
    await mkNote('Old/sub/c.md');
    mkFileIn(w, 'f1', 'Old/sub', 'pic.png');
    moveLimits.concurrency = 1; // one note in flight when the worker dies
    let moved = 0;
    moveHooks.afterNote = async () => {
      if (++moved === 1) throw new Error('crash');
    };
    const first = await moveAndRun('Old', 'New');
    expect(first).toMatchObject({ status: 'failed', error: 'internal' });
    const half = (await tree()).notes.map((n: { path: string }) => n.path);
    expect(half.filter((p: string) => p.startsWith('New/'))).toHaveLength(1);
    expect(half.filter((p: string) => p.startsWith('Old/'))).toHaveLength(2);

    // Another move onto the half-built target is still refused...
    await mkNote('Other/z.md');
    expect((await move({ from: 'Other', to: 'New' })).json.error).toBe('path_taken');
    // ...but the same move again resumes it.
    moveHooks.afterNote = async () => {};
    const again = await moveAndRun('Old', 'New');
    expect(again).toMatchObject({ status: 'done', stats: { notes: 2, files: 1 } });
    expect((await tree()).notes.map((n: { path: string }) => n.path)).toEqual([
      'New/a.md',
      'New/b.md',
      'New/sub/c.md',
      'Other/z.md',
    ]);
    expect(folderItems()).toEqual(['New', 'New/sub', 'Other']);
  });

  it('a rerun after a partial case-only rename completes it', async () => {
    await mkNote('old/a.md');
    await mkNote('old/b.md');
    moveLimits.concurrency = 1;
    let moved = 0;
    moveHooks.afterNote = async () => {
      if (++moved === 1) throw new Error('crash');
    };
    expect((await moveAndRun('old', 'Old')).status).toBe('failed');
    // The folder already shows 'Old', one note still says 'old/'.
    expect(folderItems()).toEqual(['Old']);
    moveHooks.afterNote = async () => {};
    const again = await moveAndRun('old', 'Old');
    expect(again).toMatchObject({ status: 'done', stats: { notes: 1 } });
    expect((await tree()).notes.map((n: { path: string }) => n.path)).toEqual([
      'Old/a.md',
      'Old/b.md',
    ]);
  });

  it('the worker itself is idempotent: running it again over a finished move changes nothing', async () => {
    const a = await mkNote('Old/a.md');
    await moveAndRun('Old', 'New');
    const { moveFolder } = await import('../src/jobs/move');
    const stats = await moveFolder('v1', 'Old', 'New', 'u1', new AbortController().signal);
    expect(stats).toMatchObject({ notes: 0, files: 0 });
    expect((await note(a.id)).version).toBe(2);
    expect(folderItems()).toEqual(['New']);
  });

  it('a note created under the old folder mid-move is swept up', async () => {
    await mkNote('Old/a.md');
    let late: { id: string } | undefined;
    moveHooks.afterPass = async (pass) => {
      if (pass === 0) late = await mkNote('Old/deeper/late.md', 'late');
    };
    const job = await moveAndRun('Old', 'New');
    expect(job).toMatchObject({ status: 'done', stats: { notes: 2 } });
    expect((await note(late?.id ?? '')).path).toBe('New/deeper/late.md');
    expect(folderItems()).toEqual(['New', 'New/deeper']);
  });

  it('a name clash at the target is skipped and its old folder kept', async () => {
    await mkNote('Old/a.md');
    await mkNote('Old/b.md');
    // Someone creates New/b.md while Old/b.md is still to be moved.
    moveHooks.afterFolders = async () => {
      await mkNote('New/b.md');
    };
    const job = await moveAndRun('Old', 'New');
    expect(job.status).toBe('done');
    expect(job.stats).toMatchObject({ notes: 1, skipped: 1 });
    const paths = (await tree()).notes.map((n: { path: string }) => n.path);
    expect(paths).toEqual(['New/a.md', 'New/b.md', 'Old/b.md']);
    expect(folderItems()).toEqual(['New', 'Old']);
  });

  it('trashed notes keep their old path', async () => {
    const gone = await mkNote('Old/gone.md');
    await mkNote('Old/kept.md');
    const del = await call('DELETE /api/vaults/{vaultId}/notes/{noteId}', {
      params: { noteId: gone.id },
    });
    expect(del.status).toBe(204);
    expect((await moveAndRun('Old', 'New')).stats).toMatchObject({ notes: 1 });
    const trashed = w.table.get('VAULT#v1', `TRASH#NOTE#${gone.id}`);
    expect(trashed?.path).toBe('Old/gone.md');
  });
});
