import { beforeEach, describe, expect, it } from 'vitest';
import {
  approveDefaultConnection,
  call,
  mkNote,
  rpc,
  tool,
  type World,
  world,
} from './mcp-harness';

const { mcpHooks } = await import('../src/mcp/tools');

let w: World;
beforeEach(() => {
  w = world();
  mcpHooks.now = () => new Date('2026-12-08T10:00:00Z');
});

function secondVault(name: string, id = 'v2') {
  w.table.put({ PK: `VAULT#${id}`, SK: 'META', type: 'Vault', id, name, ownerId: 'u1' });
  w.table.put({
    PK: `VAULT#${id}`,
    SK: 'MEMBER#u1',
    GSI1PK: 'USER#u1',
    GSI1SK: `VAULT#${id}`,
    type: 'Member',
    vaultId: id,
    vaultName: name,
    role: 'owner',
    userId: 'u1',
  });
}

async function mkIn(vaultId: string, path: string, body: string) {
  const res = await call('POST /api/vaults/{vaultId}/notes', {
    params: { vaultId },
    body: { path, body },
  });
  expect(res.status).toBe(201);
}

type Listed = {
  name: string;
  title?: string;
  description?: string;
  arguments?: { name: string; required?: boolean }[];
};

async function listPrompts(sub = 'u1'): Promise<Listed[]> {
  await approveDefaultConnection(sub);
  const res = await rpc('prompts/list', {}, { sub });
  return (res.json.result as { prompts: Listed[] }).prompts;
}

async function getPrompt(name: string, args: Record<string, string> = {}, sub = 'u1') {
  await approveDefaultConnection(sub);
  return rpc('prompts/get', { name, arguments: args }, { sub });
}

const APPLY = `---
description: Draft a job application
tags: [prompt]
---
Write a cover letter for {{company}} as {{role}}, dated {{date}}.
Use my CV in [[CV]].`;

describe('prompts capability', () => {
  it('initialize declares prompts', async () => {
    const res = await rpc('initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 't', version: '1' },
    });
    expect(
      (res.json.result as { capabilities: Record<string, unknown> }).capabilities,
    ).toHaveProperty('prompts');
  });
});

describe('prompts/list', () => {
  it('lists notes under Prompts/ with description and arguments; others ignored', async () => {
    await mkNote('Prompts/apply.md', APPLY);
    await mkNote('Prompts/Jobs/Weekly Review.md', 'Summarise my week.\nMore lines.');
    await mkNote('Notes/apply.md', 'not a prompt {{x}}');
    const prompts = await listPrompts();
    expect(prompts).toEqual([
      {
        name: 'apply',
        title: 'apply',
        description: 'Draft a job application',
        arguments: [
          { name: 'company', required: false },
          { name: 'role', required: false },
        ],
      },
      {
        name: 'jobs-weekly-review',
        title: 'Weekly Review',
        description: 'Summarise my week.',
        arguments: [],
      },
    ]);
  });

  it('same name in two vaults: both get the vault name in front', async () => {
    secondVault('Work Stuff');
    await mkNote('Prompts/apply.md', 'a');
    await mkIn('v2', 'Prompts/apply.md', 'b');
    await mkIn('v2', 'Prompts/standup.md', 'c');
    const names = (await listPrompts()).map((p) => p.name).sort();
    expect(names).toEqual(['standup', 'v-apply', 'work-stuff-apply']);
  });

  it('a viewer sees them; a non-member sees none of that vault', async () => {
    await mkNote('Prompts/apply.md', 'a');
    expect((await listPrompts('u3')).map((p) => p.name)).toEqual(['apply']);
    expect(await listPrompts('u9')).toEqual([]);
  });

  it('an unapproved connection gets an empty list', async () => {
    await mkNote('Prompts/apply.md', 'a');
    const res = await rpc('prompts/list', {}, { sub: 'u2' });
    expect((res.json.result as { prompts: unknown[] }).prompts).toEqual([]);
  });
});

describe('prompts/get', () => {
  it('fills arguments and dates, drops frontmatter, asks for missing ones', async () => {
    await mkNote('Prompts/apply.md', APPLY);
    const res = await getPrompt('apply', { company: 'Acme' });
    const result = res.json.result as {
      description?: string;
      messages: { role: string; content: { type: string; text: string } }[];
    };
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0]?.role).toBe('user');
    const text = result.messages[0]?.content.text ?? '';
    expect(text).toContain('Saved prompt "apply" from library "V" (Prompts/apply.md)');
    expect(text).toContain(
      'Write a cover letter for Acme as [role: not given, ask the user], dated 2026-12-08.',
    );
    expect(text).toContain('Use my CV in [[CV]].');
    expect(text).not.toContain('description:');
  });

  it('unknown name: an error naming the prompts', async () => {
    await mkNote('Prompts/apply.md', 'a');
    const res = await getPrompt('nope');
    expect(res.json.error).toBeDefined();
    expect(JSON.stringify(res.json.error)).toMatch(/apply/);
  });

  it('an unapproved connection gets the approval error', async () => {
    await mkNote('Prompts/apply.md', 'a');
    const res = await rpc('prompts/get', { name: 'apply' }, { sub: 'u2' });
    expect(JSON.stringify(res.json.error)).toMatch(/approval/);
  });
});

describe('list_prompts / run_prompt tools', () => {
  it('list_prompts gives vault and path; filtered by vault', async () => {
    secondVault('Work');
    await mkNote('Prompts/apply.md', APPLY);
    await mkIn('v2', 'Prompts/standup.md', 'c');
    const all = await tool('list_prompts', {});
    expect(all.json.prompts).toEqual([
      expect.objectContaining({
        name: 'apply',
        vault: 'V',
        path: 'Prompts/apply.md',
        description: 'Draft a job application',
        arguments: ['company', 'role'],
      }),
      expect.objectContaining({ name: 'standup', vault: 'Work', path: 'Prompts/standup.md' }),
    ]);
    const one = await tool('list_prompts', { library: 'Work' });
    expect(one.json.prompts.map((p: { name: string }) => p.name)).toEqual(['standup']);
  });

  it('run_prompt by name, title or path returns the rendered text', async () => {
    await mkNote('Prompts/Jobs/Apply Now.md', 'For {{company}}.');
    for (const name of ['jobs-apply-now', 'Apply Now', 'Prompts/Jobs/Apply Now.md']) {
      const res = await tool('run_prompt', { name, arguments: { company: 'Acme' } });
      expect(res.isError).toBe(false);
      expect(res.text).toContain('For Acme.');
      expect(res.text).toContain('Follow it now');
    }
  });

  it('run_prompt with an ambiguous title lists the candidates', async () => {
    secondVault('Work');
    await mkNote('Prompts/apply.md', 'a');
    await mkIn('v2', 'Prompts/apply.md', 'b');
    const res = await tool('run_prompt', { name: 'apply' });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/v-apply/);
    expect(res.text).toMatch(/work-apply/);
    const pick = await tool('run_prompt', { name: 'apply', library: 'Work' });
    expect(pick.text).toContain('b');
  });

  it('run_prompt unknown: error listing what exists', async () => {
    await mkNote('Prompts/apply.md', 'a');
    const res = await tool('run_prompt', { name: 'nope' });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/apply/);
  });
});
