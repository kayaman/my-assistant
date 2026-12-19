import { DEFAULT_VAULT_SETTINGS, type Me, promptArgs, promptDescription } from '@notes/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { call, mkNote, type World, world } from './harness';

const { seedStarterPrompt, STARTER_PROMPT_PATH, STARTER_PROMPT_PATH_PT } = await import(
  '../src/repo/starter'
);
const { DEFAULT_VAULT_NAME } = await import('../src/repo/users');

let w: World;
beforeEach(() => {
  w = world();
});

const meWith = (vaults: Me['vaults']): Me => ({
  user: { id: 'u1', email: 'a@b.c', name: 'A' },
  vaults,
});
const vault = (id: string, name: string, role: 'owner' | 'editor' = 'owner') => ({
  id,
  name,
  role,
  settings: { ...DEFAULT_VAULT_SETTINGS },
  pins: [],
});

const tree = async () =>
  (await call('GET /api/vaults/{vaultId}/tree')).json as { notes: { id: string; path: string }[] };
const bodyOf = async (id: string) =>
  (
    (await call('GET /api/vaults/{vaultId}/notes/{noteId}', { params: { noteId: id } })).json as {
      body: string;
    }
  ).body;

describe('seedStarterPrompt', () => {
  it('puts one prompt, with a description and an argument, in the new default vault', async () => {
    await seedStarterPrompt(meWith([vault('v1', DEFAULT_VAULT_NAME)]));
    const notes = (await tree()).notes;
    expect(notes.map((n) => n.path)).toEqual([STARTER_PROMPT_PATH]);
    expect(STARTER_PROMPT_PATH).toMatch(/^Prompts\//);
    const body = await bodyOf(notes[0]!.id);
    expect(promptArgs(body)).toEqual(['topic']);
    expect(promptDescription(body)).toMatch(/run prompt/i);
    expect(promptDescription(body).length).toBeLessThan(100);
    expect(w.sent()).toContainEqual(expect.objectContaining({ noteId: notes[0]!.id })); // indexed
  });

  it('in Portuguese for a pt-BR first sign-in, still in the Prompts folder', async () => {
    await seedStarterPrompt(meWith([vault('v1', DEFAULT_VAULT_NAME)]), 'pt-BR');
    const notes = (await tree()).notes;
    expect(notes.map((n) => n.path)).toEqual([STARTER_PROMPT_PATH_PT]);
    expect(STARTER_PROMPT_PATH_PT).toMatch(/^Prompts\//);
    const body = await bodyOf(notes[0]!.id);
    expect(promptArgs(body)).toEqual(['tema']);
    expect(promptDescription(body)).toMatch(/rodar o prompt/);
    expect(promptDescription(body).length).toBeLessThan(100);
  });

  it('a second first-sign-in (a race) leaves the one prompt alone', async () => {
    await mkNote(STARTER_PROMPT_PATH, 'mine');
    await seedStarterPrompt(meWith([vault('v1', DEFAULT_VAULT_NAME)]));
    const notes = (await tree()).notes;
    expect(notes).toHaveLength(1);
    expect(await bodyOf(notes[0]!.id)).toBe('mine');
  });

  it('never writes into a vault shared with the user (accepted invites), only their own', async () => {
    await seedStarterPrompt(meWith([vault('v1', DEFAULT_VAULT_NAME, 'editor')]));
    expect((await tree()).notes).toEqual([]);
  });
});
