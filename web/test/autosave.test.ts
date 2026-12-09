import type { Note } from '@notes/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Autosaver, type SaveOutcome } from '../src/autosave';

type Pending = {
  body: string;
  version: number;
  resolve: (o: SaveOutcome) => void;
  reject: (e: unknown) => void;
};

type DraftCall = ['stash', string, number] | ['clear'];

function harness(start = { body: 'a', version: 1 }) {
  const drafts: DraftCall[] = [];
  const calls: Pending[] = [];
  const save = vi.fn(
    (body: string, version: number) =>
      new Promise<SaveOutcome>((resolve, reject) => calls.push({ body, version, resolve, reject })),
  );
  const states: string[] = [];
  const saver = new Autosaver({
    ...start,
    save,
    delayMs: 1000,
    onChange: (s) => states.push(s.status),
    draft: {
      stash: (body, baseVersion) => drafts.push(['stash', body, baseVersion]),
      clear: () => drafts.push(['clear']),
    },
  });
  /** Whether storage would hold a draft now, and which, after replaying the calls. */
  const stashed = () => {
    const last = drafts.at(-1);
    return last?.[0] === 'stash' ? { body: last[1], baseVersion: last[2] } : undefined;
  };
  return { saver, save, calls, states, drafts, stashed };
}

const server = (body: string, version: number): Note => ({
  id: 'n1',
  path: 'a.md',
  title: 'a',
  tags: [],
  version,
  updatedAt: '',
  updatedBy: 'other',
  body,
});

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('Autosaver', () => {
  it('waits 1 s after the last edit, then saves once with the current version', async () => {
    const { saver, save, calls } = harness();
    saver.edit('ab');
    await vi.advanceTimersByTimeAsync(600);
    saver.edit('abc');
    await vi.advanceTimersByTimeAsync(600);
    expect(save).not.toHaveBeenCalled();
    expect(saver.state.status).toBe('dirty');
    await vi.advanceTimersByTimeAsync(400);
    expect(save).toHaveBeenCalledTimes(1);
    expect(calls[0]).toMatchObject({ body: 'abc', version: 1 });
    expect(saver.state.status).toBe('saving');
    calls[0]!.resolve({ kind: 'saved', version: 2 });
    await vi.runAllTimersAsync();
    expect(saver.state).toMatchObject({ status: 'saved', version: 2 });
  });

  it('tracks the version from each response for the next save', async () => {
    const { saver, calls } = harness();
    saver.edit('b');
    await vi.advanceTimersByTimeAsync(1000);
    calls[0]!.resolve({ kind: 'saved', version: 5 });
    await vi.advanceTimersByTimeAsync(0);
    saver.edit('c');
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls[1]).toMatchObject({ body: 'c', version: 5 });
  });

  it('does not save when the text returns to what was last saved', async () => {
    const { saver, save } = harness();
    saver.edit('ab');
    saver.edit('a');
    await vi.advanceTimersByTimeAsync(2000);
    expect(save).not.toHaveBeenCalled();
    expect(saver.state.status).toBe('saved');
  });

  it('never runs two saves at once; edits during a save are saved after it', async () => {
    const { saver, save, calls } = harness();
    saver.edit('b');
    await vi.advanceTimersByTimeAsync(1000);
    saver.edit('bc');
    await vi.advanceTimersByTimeAsync(1000);
    expect(save).toHaveBeenCalledTimes(1);
    calls[0]!.resolve({ kind: 'saved', version: 2 });
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledTimes(2);
    expect(calls[1]).toMatchObject({ body: 'bc', version: 2 });
  });

  it('flush saves immediately and resolves when idle', async () => {
    const { saver, calls } = harness();
    saver.edit('now');
    const done = saver.flush();
    expect(calls[0]).toMatchObject({ body: 'now', version: 1 });
    calls[0]!.resolve({ kind: 'saved', version: 2 });
    await done;
    expect(saver.state).toMatchObject({ status: 'saved', version: 2 });
  });

  it('stops on conflict, exposes the server note, and keepMine re-saves with its version', async () => {
    const { saver, save, calls } = harness();
    saver.edit('mine');
    await vi.advanceTimersByTimeAsync(1000);
    calls[0]!.resolve({ kind: 'conflict', current: server('theirs', 7) });
    await vi.advanceTimersByTimeAsync(0);
    expect(saver.state.status).toBe('conflict');
    expect(saver.state.conflict?.version).toBe(7);

    saver.edit('mine!');
    await vi.advanceTimersByTimeAsync(5000);
    expect(save).toHaveBeenCalledTimes(1); // paused while the conflict is open

    const kept = saver.keepMine(7);
    expect(calls[1]).toMatchObject({ body: 'mine!', version: 7 });
    calls[1]!.resolve({ kind: 'saved', version: 8 });
    await kept;
    expect(saver.state).toMatchObject({ status: 'saved', version: 8 });
    expect(saver.state.conflict).toBeUndefined();
  });

  it('adoptServer closes a conflict when both sides hold the same text', async () => {
    const { saver, save, calls } = harness();
    saver.edit('same');
    await vi.advanceTimersByTimeAsync(1000);
    calls[0]!.resolve({ kind: 'conflict', current: server('same', 4) });
    await vi.advanceTimersByTimeAsync(0);
    saver.adoptServer(4, 'same');
    expect(saver.state).toMatchObject({ status: 'saved', version: 4 });
    await vi.advanceTimersByTimeAsync(5000);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('reports errors and retries on the next edit', async () => {
    const { saver, calls } = harness();
    saver.edit('x');
    await vi.advanceTimersByTimeAsync(1000);
    calls[0]!.reject(new Error('offline'));
    await vi.advanceTimersByTimeAsync(0);
    expect(saver.state.status).toBe('error');
    saver.edit('xy');
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls[1]).toMatchObject({ body: 'xy', version: 1 });
  });

  it('dispose cancels a pending save', async () => {
    const { saver, save } = harness();
    saver.edit('x');
    saver.dispose();
    await vi.advanceTimersByTimeAsync(5000);
    expect(save).not.toHaveBeenCalled();
  });
});

describe('Autosaver drafts (never lose unsaved text)', () => {
  it('stashes every unacknowledged edit with the version it is based on', () => {
    const { saver, stashed } = harness();
    saver.edit('ab');
    expect(stashed()).toEqual({ body: 'ab', baseVersion: 1 });
    saver.edit('abc');
    expect(stashed()).toEqual({ body: 'abc', baseVersion: 1 });
  });

  it('clears the draft once a save succeeds with that exact text', async () => {
    const { saver, calls, stashed, drafts } = harness();
    saver.edit('ab');
    await vi.advanceTimersByTimeAsync(1000);
    calls[0]!.resolve({ kind: 'saved', version: 2 });
    await vi.advanceTimersByTimeAsync(0);
    expect(stashed()).toBeUndefined();
    expect(drafts.at(-1)).toEqual(['clear']);
  });

  it('keeps the newer text stashed when typing continued during the save', async () => {
    const { saver, calls, stashed } = harness();
    saver.edit('ab');
    await vi.advanceTimersByTimeAsync(1000);
    saver.edit('abc');
    calls[0]!.resolve({ kind: 'saved', version: 2 });
    await vi.advanceTimersByTimeAsync(0);
    expect(stashed()).toEqual({ body: 'abc', baseVersion: 2 });
  });

  it('clears when the text goes back to what the server has', () => {
    const { saver, stashed } = harness();
    saver.edit('ab');
    saver.edit('a');
    expect(stashed()).toBeUndefined();
  });

  it('keeps edits made during a conflict stashed through flush and dispose (leaving the note)', async () => {
    const { saver, calls, stashed } = harness();
    saver.edit('mine');
    await vi.advanceTimersByTimeAsync(1000);
    calls[0]!.resolve({ kind: 'conflict', current: server('theirs', 7) });
    await vi.advanceTimersByTimeAsync(0);
    saver.edit('mine, typed after the 409');
    await saver.flush();
    saver.dispose();
    expect(stashed()).toEqual({ body: 'mine, typed after the 409', baseVersion: 1 });
  });

  it('keeps the text stashed when saving fails (offline) and the note is left', async () => {
    const { saver, calls, stashed } = harness();
    saver.edit('offline text');
    const done = saver.flush();
    calls[0]!.reject(new Error('offline'));
    await done;
    saver.dispose();
    expect(saver.state.status).toBe('error');
    expect(stashed()).toEqual({ body: 'offline text', baseVersion: 1 });
  });

  it('touches storage no more after dispose', async () => {
    const { saver, calls, drafts } = harness();
    saver.edit('x');
    await vi.advanceTimersByTimeAsync(1000);
    saver.dispose();
    const n = drafts.length;
    calls[0]!.resolve({ kind: 'saved', version: 2 });
    await vi.advanceTimersByTimeAsync(0);
    saver.edit('y');
    expect(drafts).toHaveLength(n);
  });

  it('recover() opens a conflict with the draft as yours; keepMine saves it and clears', async () => {
    const { saver, calls, stashed } = harness({ body: 'server text', version: 5 });
    saver.recover('draft text', server('server text', 5));
    expect(saver.text).toBe('draft text');
    expect(saver.state).toMatchObject({ status: 'conflict', version: 5 });
    expect(saver.state.conflict?.body).toBe('server text');
    expect(stashed()).toEqual({ body: 'draft text', baseVersion: 5 });

    const kept = saver.keepMine(5);
    expect(calls[0]).toMatchObject({ body: 'draft text', version: 5 });
    calls[0]!.resolve({ kind: 'saved', version: 6 });
    await kept;
    expect(stashed()).toBeUndefined();
  });

  it('adoptServer with different local text re-stashes it against the adopted version', async () => {
    const { saver, calls, stashed } = harness();
    saver.edit('mine');
    await vi.advanceTimersByTimeAsync(1000);
    calls[0]!.resolve({ kind: 'conflict', current: server('theirs', 4) });
    await vi.advanceTimersByTimeAsync(0);
    saver.adoptServer(4, 'theirs');
    expect(stashed()).toEqual({ body: 'mine', baseVersion: 4 });
  });
});

describe('Autosaver offline queue (M10)', () => {
  it('a queued save is handed off: no resave, status queued, the draft stays', async () => {
    const { saver, save, calls, stashed } = harness();
    saver.edit('ab');
    await vi.advanceTimersByTimeAsync(1000);
    calls[0]?.resolve({ kind: 'queued' });
    await vi.advanceTimersByTimeAsync(5000);
    expect(save).toHaveBeenCalledTimes(1);
    expect(saver.state).toEqual({ status: 'queued', version: 1 });
    expect(stashed()).toEqual({ body: 'ab', baseVersion: 1 });
    expect(saver.hasLocalChanges).toBe(true);
  });

  it('edits after a queued save are saved (queued) again on the same version', async () => {
    const { saver, calls } = harness();
    saver.edit('ab');
    await vi.advanceTimersByTimeAsync(1000);
    calls[0]?.resolve({ kind: 'queued' });
    await vi.advanceTimersByTimeAsync(0);
    saver.edit('abc');
    expect(saver.state.status).toBe('dirty');
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls[1]).toMatchObject({ body: 'abc', version: 1 });
  });

  it('acked() once the outbox delivered that text: saved, draft cleared, new version used', async () => {
    const { saver, calls, stashed } = harness();
    saver.edit('ab');
    await vi.advanceTimersByTimeAsync(1000);
    calls[0]?.resolve({ kind: 'queued' });
    await vi.advanceTimersByTimeAsync(0);
    saver.acked(2, 'ab');
    expect(saver.state).toEqual({ status: 'saved', version: 2 });
    expect(stashed()).toBeUndefined();
    expect(saver.hasLocalChanges).toBe(false);
    saver.edit('abc');
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls[1]).toMatchObject({ body: 'abc', version: 2 });
  });

  it('acked() for older text keeps the newer queued text queued', async () => {
    const { saver, save, calls, stashed } = harness();
    saver.edit('ab');
    await vi.advanceTimersByTimeAsync(1000);
    calls[0]?.resolve({ kind: 'queued' });
    await vi.advanceTimersByTimeAsync(0);
    saver.edit('abc');
    await vi.advanceTimersByTimeAsync(1000);
    calls[1]?.resolve({ kind: 'queued' });
    await vi.advanceTimersByTimeAsync(0);
    saver.acked(2, 'ab');
    expect(saver.state).toEqual({ status: 'queued', version: 2 });
    expect(stashed()).toEqual({ body: 'abc', baseVersion: 2 });
    await vi.advanceTimersByTimeAsync(5000);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('starts queued when the note opens with text still in the outbox', async () => {
    const drafts: string[] = [];
    const save = vi.fn();
    const saver = new Autosaver({
      body: 'queued text',
      version: 3,
      queued: true,
      save,
      draft: { stash: (b) => drafts.push(b), clear: () => drafts.push('<clear>') },
    });
    expect(saver.state).toEqual({ status: 'queued', version: 3 });
    expect(saver.hasLocalChanges).toBe(true);
    await saver.flush();
    expect(save).not.toHaveBeenCalled();
    saver.acked(4, 'queued text');
    expect(saver.state.status).toBe('saved');
    expect(drafts.at(-1)).toBe('<clear>');
  });

  it('hasLocalChanges is false only when the server holds exactly the text', async () => {
    const { saver, calls } = harness();
    expect(saver.hasLocalChanges).toBe(false);
    saver.edit('ab');
    expect(saver.hasLocalChanges).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    calls[0]?.resolve({ kind: 'saved', version: 2 });
    await vi.advanceTimersByTimeAsync(0);
    expect(saver.hasLocalChanges).toBe(false);
  });
});
