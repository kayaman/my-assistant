import { beforeEach, describe, expect, it } from 'vitest';
import { approveDefaultConnection, call, rpc, tool, type World, world } from './mcp-harness';

const { mcpHooks } = await import('../src/mcp/tools');
const { MAX_READ_BYTES } = await import('../src/mcp/promptFiles');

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
  return (res.json as { id: string }).id;
}

/** A ready attachment; `size` may claim more bytes than stored (for the too-big case). */
function file(
  id: string,
  folder: string,
  name: string,
  contentType: string,
  body: string,
  size = Buffer.byteLength(body),
) {
  w.table.put({
    PK: 'VAULT#v1',
    SK: `FILE#${id}`,
    type: 'File',
    id,
    name,
    folder,
    nameKey: `${folder}/${name}`.toLowerCase(),
    size,
    contentType,
    status: 'ready',
    createdAt: '2026-12-01T00:00:00Z',
    createdBy: 'u1',
  });
  w.bucket.put(`vaults/v1/files/${id}`, body);
}

const PDF = `---
name: pdf-forms
description: Fills in PDF forms. Use when the user asks to fill a form.
---

# Filling forms

Read forms/fields.md for the field names.
`;

type Block = {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
  uri?: string;
  name?: string;
  resource?: { uri: string; text?: string; blob?: string; mimeType: string };
};

async function blocks(name: string, args: Record<string, unknown>, sub = 'u1') {
  await approveDefaultConnection(sub);
  const res = await rpc('tools/call', { name, arguments: args }, { sub });
  return res.json.result as { content: Block[]; isError?: boolean };
}

async function pdfSkill() {
  await mkIn('v1', 'Skills/pdf/SKILL.md', PDF);
  await mkIn('v1', 'Skills/pdf/forms/fields.md', 'Name, Address, Date.');
  file('f1', 'Skills/pdf', 'logo.png', 'image/png', 'PNGDATA');
  file('f2', 'Skills/pdf/forms', 'w9.csv', 'text/csv', 'a,b\n1,2\n');
}

describe('list_skills', () => {
  it('lists each folder under Skills/ with a SKILL.md; deeper ones and others are not skills', async () => {
    await pdfSkill();
    await mkIn('v1', 'Skills/broken/SKILL.md', 'No frontmatter here.');
    await mkIn('v1', 'Skills/pdf/inner/SKILL.md', '---\nname: inner\ndescription: d\n---\n');
    await mkIn('v1', 'Skills/loose/README.md', 'Not a skill.');
    await mkIn('v1', 'Notes/SKILL.md', '---\nname: x\ndescription: d\n---\n');
    const res = await tool('list_skills', {});
    expect(res.isError).toBe(false);
    expect(res.json.skills).toEqual([
      {
        name: 'broken',
        description: '',
        library: 'V',
        path: 'Skills/broken/SKILL.md',
        files: 0,
        problems: ['No name in the frontmatter.', 'No description in the frontmatter.'],
      },
      {
        name: 'pdf-forms',
        description: 'Fills in PDF forms. Use when the user asks to fill a form.',
        library: 'V',
        path: 'Skills/pdf/SKILL.md',
        files: 4,
        problems: [],
      },
    ]);
  });

  it('same name in two libraries: both get the library name in front; filtered by library', async () => {
    secondVault('Work');
    await mkIn('v1', 'Skills/pdf/SKILL.md', PDF);
    await mkIn('v2', 'Skills/pdf/SKILL.md', PDF);
    const all = await tool('list_skills', {});
    expect(all.json.skills.map((s: { name: string }) => s.name)).toEqual([
      'v-pdf-forms',
      'work-pdf-forms',
    ]);
    const one = await tool('list_skills', { vault: 'Work' });
    expect(one.json.skills.map((s: { name: string }) => s.name)).toEqual(['pdf-forms']);
  });

  it('none yet: an empty list', async () => {
    expect((await tool('list_skills', {})).json).toEqual({ skills: [] });
  });
});

describe('use_skill', () => {
  it('gives the instructions, the list of files, and how to read one', async () => {
    await pdfSkill();
    for (const ref of ['pdf-forms', 'pdf', 'PDF-Forms']) {
      const res = await tool('use_skill', { skill: ref });
      expect(res.isError).toBe(false);
      expect(res.text).toContain(
        'Skill "pdf-forms" from library "V" (Skills/pdf/SKILL.md). Follow its instructions now.',
      );
      expect(res.text).toContain('# Filling forms\n\nRead forms/fields.md for the field names.');
      expect(res.text).toContain('read_skill_file');
      expect(res.text).toContain('- forms/fields.md (note)');
      expect(res.text).toContain('- forms/w9.csv (text/csv, 8 B)');
      expect(res.text).toContain('- logo.png (image/png, 7 B)');
    }
  });

  it('names the problems of a skill Claude would refuse', async () => {
    await mkIn('v1', 'Skills/broken/SKILL.md', 'Do the thing.');
    const res = await tool('use_skill', { skill: 'broken' });
    expect(res.text).toContain('Do the thing.');
    expect(res.text).toContain('No name in the frontmatter.');
  });

  it('unknown skill: an error naming the skills', async () => {
    await pdfSkill();
    const res = await tool('use_skill', { skill: 'nothing' });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('"pdf-forms"');
    await mkIn('v1', 'Other.md', 'x');
    const none = await tool('use_skill', { skill: 'x', vault: 'v1' });
    expect(none.isError).toBe(true);
  });
});

describe('read_skill_file', () => {
  it('reads a note as text, a text file as text and an image as an image', async () => {
    await pdfSkill();
    const note = await blocks('read_skill_file', { skill: 'pdf-forms', path: 'forms/fields.md' });
    expect(note.isError).toBeFalsy();
    expect(note.content.map((b) => b.type)).toEqual(['text']);
    expect(note.content[0]?.text).toContain('Name, Address, Date.');

    const csv = await blocks('read_skill_file', { skill: 'pdf', path: 'forms/W9.csv' });
    expect(csv.content.map((b) => b.type)).toEqual(['text', 'resource']);
    expect(csv.content[1]?.resource).toMatchObject({ mimeType: 'text/csv', text: 'a,b\n1,2\n' });

    const img = await blocks('read_skill_file', { skill: 'pdf', path: 'logo.png' });
    expect(img.content.map((b) => b.type)).toEqual(['text', 'image']);
    expect(img.content[1]).toMatchObject({
      mimeType: 'image/png',
      data: Buffer.from('PNGDATA').toString('base64'),
    });
  });

  it('a file too big to send comes as a link', async () => {
    await mkIn('v1', 'Skills/pdf/SKILL.md', PDF);
    file('big', 'Skills/pdf', 'scan.pdf', 'application/pdf', '%PDF', MAX_READ_BYTES + 1);
    const res = await blocks('read_skill_file', { skill: 'pdf', path: 'scan.pdf' });
    expect(res.content.map((b) => b.type)).toEqual(['text', 'resource_link']);
    expect(res.content[1]).toMatchObject({ uri: 'assistant://vaults/v1/files/big' });
    expect(res.content[0]?.text).toMatch(/download it within 5 minutes at https:\/\//);
  });

  it('reads SKILL.md itself, and a note path without ".md" or with the skill folder', async () => {
    await pdfSkill();
    const skill = await blocks('read_skill_file', { skill: 'pdf', path: 'SKILL.md' });
    expect(skill.content[0]?.text).toContain('name: pdf-forms');
    const bare = await blocks('read_skill_file', { skill: 'pdf', path: 'forms/fields' });
    expect(bare.content[0]?.text).toContain('Name, Address, Date.');
    const full = await blocks('read_skill_file', { skill: 'pdf', path: 'Skills/pdf/logo.png' });
    expect(full.content[1]?.type).toBe('image');
  });

  it('unknown path: an error listing the files', async () => {
    await pdfSkill();
    const res = await tool('read_skill_file', { skill: 'pdf', path: 'nope.txt' });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('"forms/fields.md"');
    expect(res.text).toContain('"logo.png"');
  });
});

describe('save_skill', () => {
  it('saves Skills/<name>/SKILL.md; list_skills shows it', async () => {
    const res = await tool('save_skill', {
      vault: 'v1',
      name: 'cover-letters',
      description: "Writes cover letters. Use when the user's applying for a job.",
      instructions: '# Steps\n\n1. Ask for the job ad.',
    });
    expect(res.isError).toBe(false);
    expect(res.json).toEqual(
      expect.objectContaining({ path: 'Skills/cover-letters/SKILL.md', version: 1 }),
    );
    const list = await tool('list_skills', { vault: 'v1' });
    expect(list.json.skills).toEqual([
      expect.objectContaining({
        name: 'cover-letters',
        description: "Writes cover letters. Use when the user's applying for a job.",
        problems: [],
      }),
    ]);
    const used = await tool('use_skill', { skill: 'cover-letters' });
    expect(used.text).toContain('# Steps\n\n1. Ask for the job ad.');
  });

  it('refuses a name Claude would refuse, suggesting one; and a taken name', async () => {
    const bad = await tool('save_skill', {
      vault: 'v1',
      name: 'Cover Letters',
      description: 'd',
      instructions: 'x',
    });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain('"cover-letters"');
    const long = await tool('save_skill', {
      vault: 'v1',
      name: 'ok',
      description: 'd'.repeat(1025),
      instructions: 'x',
    });
    expect(long.isError).toBe(true);
    expect(long.text).toContain('1024');
    const args = { vault: 'v1', name: 'ok', description: 'd', instructions: 'x' };
    expect((await tool('save_skill', args)).isError).toBe(false);
    const again = await tool('save_skill', args);
    expect(again.isError).toBe(true);
    expect(again.text).toContain('update_note');
  });

  it('a viewer cannot save one', async () => {
    const res = await tool(
      'save_skill',
      { vault: 'v1', name: 'ok', description: 'd', instructions: 'x' },
      'u3',
    );
    expect(res.isError).toBe(true);
  });
});
