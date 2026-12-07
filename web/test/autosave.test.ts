import type { Note } from '@notes/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Autosaver, type SaveOutcome } from '../src/autosave';

type Pending = {
  body: string;
  version: number;
  resolve: (o: SaveOutcome) => void;
  reject: (e: unknown) => void;
};

function harness(start = { body: 'a', version: 1 }) {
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
  });
  return { saver, save, calls, states };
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
