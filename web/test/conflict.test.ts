import type { Note } from '@notes/core';
import { describe, expect, it } from 'vitest';
import { resolveConflict } from '../src/conflict';

const server: Note = {
  id: 'n1',
  path: 'a.md',
  title: 'a',
  tags: [],
  version: 3,
  updatedAt: '',
  updatedBy: 'other',
  body: 'theirs',
};

describe('resolveConflict baseline', () => {
  it('asks the user', () => {
    expect(resolveConflict('mine', server)).toEqual({ kind: 'ask' });
  });
});
