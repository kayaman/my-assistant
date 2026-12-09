import { describe, expect, it } from 'vitest';
import { nextToReplay, noteIdOf, phaseOf } from '../src/offline/outbox';
import type { OutboxEntry, OutboxItem } from '../src/offline/store';

const save = (extra: Partial<Extract<OutboxEntry, { kind: 'save' }>> = {}): OutboxEntry => ({
  kind: 'save',
  noteId: 'n',
  baseVersion: 1,
  basePath: 'a.md',
  ...extra,
});

describe('outbox rules', () => {
  it('phaseOf orders mkdir, text, delete, rename, create, rmdir', () => {
    const entries: [string, OutboxEntry][] = [
      ['rmdir', { kind: 'rmdir', path: 'F' }],
      ['create', { kind: 'create', tempId: 't', path: 'c.md', body: '' }],
      ['save:path', save({ path: 'b.md' })],
      ['save:deleted', save({ deleted: true })],
      ['save:body', save({ body: 'x' })],
      ['mkdir', { kind: 'mkdir', path: 'F' }],
    ];
    let left: OutboxItem[] = entries.map(([, entry], i) => ({ seq: i + 1, vaultId: 'v', entry }));
    const names = new Map(left.map((i, k) => [i.seq, entries[k]?.[0]]));
    const order: (string | undefined)[] = [];
    for (let n = nextToReplay(left); n; n = nextToReplay(left)) {
      order.push(names.get(n.seq));
      left = left.filter((i) => i !== n);
    }
    expect(order).toEqual(['mkdir', 'save:body', 'save:deleted', 'save:path', 'create', 'rmdir']);
  });

  it('a save with body and path replays text first', () => {
    expect(phaseOf(save({ body: 'x', path: 'b.md' }))).toBe(2);
  });

  it('a deleted save is phase 3 whatever else it holds', () => {
    expect(phaseOf(save({ body: 'x', path: 'b.md', deleted: true }))).toBe(3);
  });

  it('deleted create is skipped', () => {
    const entry: OutboxEntry = {
      kind: 'create',
      tempId: 't',
      path: 'c.md',
      body: '',
      deleted: true,
    };
    expect(phaseOf(entry)).toBe(0);
    expect(nextToReplay([{ seq: 1, vaultId: 'v', entry }])).toBeUndefined();
  });

  it('failed items are skipped', () => {
    const failed = { status: 403, code: 'forbidden', message: 'no' };
    const items: OutboxItem[] = [
      { seq: 1, vaultId: 'v', entry: save({ body: 'x' }), failed },
      { seq: 2, vaultId: 'v', entry: { kind: 'mkdir', path: 'F' } },
    ];
    expect(nextToReplay(items)?.seq).toBe(2);
  });

  it('noteIdOf names saves and creates, not folders', () => {
    expect(noteIdOf(save())).toBe('n');
    expect(noteIdOf({ kind: 'create', tempId: 't', path: 'c.md', body: '' })).toBe('t');
    expect(noteIdOf({ kind: 'mkdir', path: 'F' })).toBeUndefined();
  });
});
