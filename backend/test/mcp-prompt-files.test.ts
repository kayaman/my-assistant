import { beforeEach, describe, expect, it } from 'vitest';
import { approveDefaultConnection, call, rpc, type World, world } from './mcp-harness';

const { mcpHooks } = await import('../src/mcp/tools');
const { fileKind, pickPromptFiles, INLINE_TEXT_BYTES } = await import('../src/mcp/promptFiles');

let w: World;
beforeEach(() => {
  w = world();
  mcpHooks.now = () => new Date('2026-12-08T10:00:00Z');
});

function file(id: string, name: string, contentType: string, body: string, folder = '') {
  w.table.put({
    PK: 'VAULT#v1',
    SK: `FILE#${id}`,
    type: 'File',
    id,
    name,
    folder,
    nameKey: `${folder}/${name}`.toLowerCase(),
    size: Buffer.byteLength(body),
    contentType,
    status: 'ready',
    createdAt: '2026-12-01T00:00:00Z',
    createdBy: 'u1',
  });
  w.bucket.put(`vaults/v1/files/${id}`, body);
}

async function mkPrompt(path: string, body: string) {
  const res = await call('POST /api/vaults/{vaultId}/notes', {
    params: { vaultId: 'v1' },
    body: { path, body },
  });
  expect(res.status).toBe(201);
}

type Block = {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
  resource?: { text: string; mimeType: string };
};

async function runPrompt(name: string): Promise<Block[]> {
  await approveDefaultConnection('u1');
  const res = await rpc('tools/call', { name: 'run_prompt', arguments: { name } }, { sub: 'u1' });
  return (res.json.result as { content: Block[] }).content;
}

describe('prompt attachments', () => {
  it('a prompt without embeds is one text block, as before', async () => {
    await mkPrompt('Prompts/Plain.md', 'Say hi.');
    const blocks = await runPrompt('plain');
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.type).toBe('text');
  });

  it('images go inline, text files as resources, other files as a download link', async () => {
    file('f1', 'logo.png', 'image/png', 'PNGDATA');
    file('f2', 'style.md', 'text/markdown', '# House style\nShort sentences.');
    file('f3', 'brief.pdf', 'application/pdf', '%PDF-1.7');
    await mkPrompt(
      'Prompts/Brand.md',
      'Redesign this logo ![[logo.png]] following ![[style.md]] and the brief ![[brief.pdf]]. Again: ![[logo.png]]',
    );
    const blocks = await runPrompt('brand');
    expect(blocks.map((b) => b.type)).toEqual(['text', 'text', 'image', 'resource']);
    const list = blocks[1]?.text ?? '';
    expect(list).toContain('logo.png (image/png, 7 B): image below');
    expect(list).toContain('style.md (text/markdown');
    expect(list).toMatch(
      /brief\.pdf \(application\/pdf, 8 B\): not inline; download it within 5 minutes at https:\/\//,
    );
    expect(blocks[2]).toMatchObject({
      mimeType: 'image/png',
      data: Buffer.from('PNGDATA').toString('base64'),
    });
    expect(blocks[3]?.resource).toMatchObject({
      mimeType: 'text/markdown',
      text: '# House style\nShort sentences.',
    });
  });

  it('names embeds that match no file', async () => {
    await mkPrompt('Prompts/Gone.md', 'Use ![[nowhere.png]].');
    const blocks = await runPrompt('gone');
    expect(blocks).toHaveLength(2);
    expect(blocks[1]?.text).toContain('nowhere.png: embedded, but no such file in the vault');
  });

  it('prompts/get sends one user message per block', async () => {
    file('f1', 'logo.png', 'image/png', 'PNGDATA');
    await mkPrompt('Prompts/Look.md', 'Describe ![[logo.png]]');
    await approveDefaultConnection('u1');
    const res = await rpc('prompts/get', { name: 'look', arguments: {} }, { sub: 'u1' });
    const msgs = (res.json.result as { messages: { role: string; content: Block }[] }).messages;
    expect(msgs.map((m) => [m.role, m.content.type])).toEqual([
      ['user', 'text'],
      ['user', 'text'],
      ['user', 'image'],
    ]);
  });

  it('an embed resolves from the prompt folder first', () => {
    const all = [
      { id: 'a', name: 'x.png', folder: '', size: 1, contentType: 'image/png' },
      { id: 'b', name: 'x.png', folder: 'Prompts', size: 1, contentType: 'image/png' },
    ];
    expect(pickPromptFiles('![[x.png]]', 'Prompts/P.md', all).files.map((f) => f.id)).toEqual([
      'b',
    ]);
  });

  it('big or unknown files fall back to links; the inline budget is shared', () => {
    const f = (contentType: string, size: number, name = 'f') => ({
      id: 'i',
      name,
      folder: '',
      size,
      contentType,
    });
    expect(fileKind(f('image/png', 10), 100)).toBe('image');
    expect(fileKind(f('image/png', 10), 5)).toBe('link');
    expect(fileKind(f('image/svg+xml', 10), 100)).toBe('link');
    expect(fileKind(f('application/octet-stream', 10, 'notes.csv'), 100)).toBe('text');
    expect(fileKind(f('text/plain', INLINE_TEXT_BYTES + 1), 1e9)).toBe('link');
  });
});
