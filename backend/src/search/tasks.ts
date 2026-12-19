/**
 * M9 tasks view. The indexer keeps one JSON document per vault at
 * vaults/{v}/tasks/index.json, built with core extractTasks from the same pinned bodies it
 * reads for the search index: { schema, notes: { [noteId]: { path, title, tasks } } } (notes
 * without tasks are left out). GET /api/vaults/{v}/tasks flattens and filters it; it is
 * eventually consistent like search.
 */
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { extractTasks, type TaskLine, type VaultTask } from '@notes/core';
import { BUCKET, s3 } from '../db/s3';
import { HttpError } from '../http';
import { INDEX_TAG } from './index';
import { enqueueRebuild } from './queue';

export const TASKS_SCHEMA = 1;
export const tasksKey = (v: string) => `vaults/${v}/tasks/index.json`;

export type TaskEntry = { path: string; title: string; tasks: TaskLine[] };
export type TasksIndex = { schema: number; notes: Record<string, TaskEntry> };

export const newTasks = (): TasksIndex => ({ schema: TASKS_SCHEMA, notes: {} });

/** The note's entry, or undefined when its body has no tasks. */
export function taskEntry(item: { path: unknown; title: unknown }, body: string) {
  const tasks = extractTasks(body);
  if (!tasks.length) return undefined;
  return { path: String(item.path ?? ''), title: String(item.title ?? ''), tasks };
}

export function setTasks(idx: TasksIndex, id: string, entry: TaskEntry | undefined): void {
  if (entry) idx.notes[id] = entry;
  else delete idx.notes[id];
}

export type LoadedTasks =
  | { kind: 'ok'; index: TasksIndex; text: string }
  | { kind: 'missing' }
  | { kind: 'corrupt'; error: unknown };

const status = (err: unknown) =>
  (err as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;

export async function loadTasks(v: string): Promise<LoadedTasks> {
  let text: string;
  try {
    const res = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: tasksKey(v) }));
    text = res?.Body ? await res.Body.transformToString('utf-8') : '';
  } catch (err) {
    const name = (err as { name?: string })?.name;
    if (name === 'NoSuchKey' || status(err) === 404) return { kind: 'missing' };
    throw err;
  }
  try {
    const parsed = JSON.parse(text) as TasksIndex;
    if (parsed?.schema !== TASKS_SCHEMA || !parsed.notes || typeof parsed.notes !== 'object') {
      throw new Error(`tasks index schema ${String(parsed?.schema)} != ${TASKS_SCHEMA}`);
    }
    return { kind: 'ok', index: parsed, text };
  } catch (error) {
    return { kind: 'corrupt', error };
  }
}

export function serializeTasks(idx: TasksIndex): string {
  return JSON.stringify(idx);
}

/** Uploads the tasks index (tagged like the search index, so old versions expire). */
export async function saveTasks(v: string, idx: TasksIndex): Promise<void> {
  await s3.send(
    new PutObjectCommand({
      Bucket: BUCKET,
      Key: tasksKey(v),
      Body: serializeTasks(idx),
      ContentType: 'application/json; charset=utf-8',
      Tagging: INDEX_TAG,
    }),
  );
}

export type TaskStatus = 'open' | 'done' | 'all';

export function parseTaskStatus(qs: Record<string, string | undefined> | undefined): TaskStatus {
  const s = qs?.status ?? 'open';
  if (s !== 'open' && s !== 'done' && s !== 'all') throw new HttpError(400, 'invalid_query');
  return s;
}

/** GET tasks: every task of the vault matching `st`, by path then line (`allowed` filters share-only callers). */
export async function listTasks(
  v: string,
  st: TaskStatus,
  allowed?: ReadonlySet<string>,
): Promise<VaultTask[]> {
  const loaded = await loadTasks(v);
  if (loaded.kind !== 'ok') {
    if (loaded.kind === 'corrupt') console.error(`tasks index of ${v} unreadable`, loaded.error);
    await enqueueRebuild(v);
    return [];
  }
  const out: VaultTask[] = [];
  for (const [noteId, e] of Object.entries(loaded.index.notes)) {
    if (allowed && !allowed.has(noteId)) continue;
    for (const t of e.tasks) {
      if (st === 'open' && t.done) continue;
      if (st === 'done' && !t.done) continue;
      out.push({ noteId, path: e.path, title: e.title, line: t.line, text: t.text, done: t.done });
    }
  }
  return out.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
}
