import { DEFAULT_VAULT_SETTINGS, MAX_PINS } from '@notes/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { call, mkNote, type World, world } from './harness';

const { refreshMe } = await import('../src/repo/users');

let w: World;
beforeEach(() => {
  w = world();
});

const PATCH = 'PATCH /api/vaults/{vaultId}';
const PINS = 'PUT /api/vaults/{vaultId}/pins';

describe('PATCH vault settings', () => {
  it('rename only: defaults for settings, caller pins', async () => {
    w.table.put({ ...w.table.get('VAULT#v1', 'MEMBER#u1'), pins: ['n9'] });
    const res = await call(PATCH, { body: { name: 'New' } });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      id: 'v1',
      name: 'New',
      role: 'owner',
      settings: DEFAULT_VAULT_SETTINGS,
      pins: ['n9'],
    });
    expect(w.table.get('VAULT#v1', 'MEMBER#u2')?.vaultName).toBe('New');
  });

  it('settings only: merged over defaults and over what is stored', async () => {
    let res = await call(PATCH, { body: { settings: { dailyFolder: 'Daily/Log' } } });
    expect(res.status).toBe(200);
    expect(res.json.name).toBe('V');
    expect(res.json.settings).toEqual({ ...DEFAULT_VAULT_SETTINGS, dailyFolder: 'Daily/Log' });

    res = await call(PATCH, {
      body: { settings: { dailyFormat: 'YYYY/MM/DD dddd', dailyTemplate: 'Templates/Day.md' } },
    });
    expect(res.json.settings).toEqual({
      dailyFolder: 'Daily/Log',
      dailyFormat: 'YYYY/MM/DD dddd',
      dailyTemplate: 'Templates/Day.md',
      templatesFolder: 'Templates',
    });
    // Clearing the template.
    res = await call(PATCH, { body: { settings: { dailyTemplate: null, templatesFolder: '' } } });
    expect(res.json.settings).toEqual({
      dailyFolder: 'Daily/Log',
      dailyFormat: 'YYYY/MM/DD dddd',
      templatesFolder: '',
    });
  });

  it('normalizes folders; "" is the vault root', async () => {
    const res = await call(PATCH, {
      body: { settings: { dailyFolder: '/Journal//2026/', templatesFolder: '' } },
    });
    expect(res.json.settings).toMatchObject({ dailyFolder: 'Journal/2026', templatesFolder: '' });
  });

  it.each([
    [{ dailyFolder: '../x' }],
    [{ dailyFolder: 'a/.hidden' }],
    [{ dailyFolder: 3 }],
    [{ dailyFormat: '' }],
    [{ dailyFormat: '[..]' }],
    [{ dailyFormat: 'YYYY/../DD' }],
    [{ dailyFormat: 'x'.repeat(200) }],
    [{ dailyTemplate: 'Templates/Day' }],
    [{ templatesFolder: 'a\u0000b' }],
    [{ bogus: 'x' }],
    ['nope'],
  ])('400 for bad settings %j', async (settings) => {
    const res = await call(PATCH, { body: { settings } });
    expect(res.status).toBe(400);
  });

  it('400 when neither name nor settings is given', async () => {
    expect((await call(PATCH, { body: {} })).status).toBe(400);
  });

  it('owner only', async () => {
    const res = await call(PATCH, { body: { settings: { dailyFolder: 'x' } }, sub: 'u2' });
    expect(res.status).toBe(403);
  });

  it('403 on a vault being deleted', async () => {
    w.table.put({ ...w.table.get('VAULT#v1', 'META'), deleting: '2026-12-01T00:00:00Z' });
    const res = await call(PATCH, { body: { settings: { dailyFolder: 'x' } } });
    expect(res.status).toBe(403);
  });
});

describe('VaultSummary in /me and POST vaults', () => {
  it('createVault answers defaults and no pins', async () => {
    const res = await call('POST /api/vaults', { body: { name: 'Second' } });
    expect(res.status).toBe(201);
    expect(res.json).toMatchObject({ role: 'owner', settings: DEFAULT_VAULT_SETTINGS, pins: [] });
  });

  it('refreshMe lists settings (from META) and the caller pins (from Member)', async () => {
    await call(PATCH, { body: { settings: { dailyFolder: 'D' } } });
    await call(PINS, { body: { noteIds: [] }, sub: 'u2' });
    const n = await mkNote('a.md');
    await call(PINS, { body: { noteIds: [n.id] }, sub: 'u2' });
    const me = await refreshMe({ id: 'u2', email: 'b@x.y', name: 'B', emailVerified: false });
    expect(me.vaults).toEqual([
      {
        id: 'v1',
        name: 'V',
        role: 'editor',
        settings: { ...DEFAULT_VAULT_SETTINGS, dailyFolder: 'D' },
        pins: [n.id],
      },
    ]);
  });
});

describe('PUT pins', () => {
  it('viewer may pin; unknown ids dropped, duplicates removed, order kept', async () => {
    const a = await mkNote('a.md');
    const b = await mkNote('b.md');
    const res = await call(PINS, { body: { noteIds: [b.id, 'nope', a.id, b.id] }, sub: 'u3' });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ noteIds: [b.id, a.id] });
    expect(w.table.get('VAULT#v1', 'MEMBER#u3')?.pins).toEqual([b.id, a.id]);
    // Role untouched.
    expect(w.table.get('VAULT#v1', 'MEMBER#u3')?.role).toBe('viewer');
  });

  it('trashed notes are dropped', async () => {
    const a = await mkNote('a.md');
    const b = await mkNote('b.md');
    await call('DELETE /api/vaults/{vaultId}/notes/{noteId}', { params: { noteId: a.id } });
    const res = await call(PINS, { body: { noteIds: [a.id, b.id] } });
    expect(res.json).toEqual({ noteIds: [b.id] });
  });

  it('400 too_many_pins over MAX_PINS distinct ids', async () => {
    const ids = Array.from({ length: MAX_PINS + 1 }, (_, i) => `n${i}`);
    const res = await call(PINS, { body: { noteIds: ids } });
    expect(res.status).toBe(400);
    expect(res.json.error).toBe('too_many_pins');
  });

  it('400 for a malformed body', async () => {
    expect((await call(PINS, { body: { noteIds: 'x' } })).status).toBe(400);
    expect((await call(PINS, { body: { noteIds: [1] } })).status).toBe(400);
  });

  it('403 for a non-member', async () => {
    expect((await call(PINS, { body: { noteIds: [] }, sub: 'zz' })).status).toBe(403);
  });
});
