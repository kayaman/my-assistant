import { beforeEach, describe, expect, it } from 'vitest';
import { approveDefaultConnection, call, rpc, type World, world } from './mcp-harness';

const { mcpHooks } = await import('../src/mcp/tools');
const { fileKind, pickPromptFiles, MAX_TEXT_BYTES, INLINE_TOTAL_BYTES } = await import(
  '../src/mcp/promptFiles'
);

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
  uri?: string;
  name?: string;
  resource?: { uri: string; text?: string; blob?: string; mimeType: string };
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

  it('images inline, text files as text, other files (PDF) as their bytes', async () => {
    file('f1', 'logo.png', 'image/png', 'PNGDATA');
    file('f2', 'style.md', 'text/markdown', '# House style\nShort sentences.');
    file('f3', 'brief.pdf', 'application/pdf', '%PDF-1.7');
    await mkPrompt(
      'Prompts/Brand.md',
      'Redesign this logo ![[logo.png]] following ![[style.md]] and the brief ![[brief.pdf]]. Again: ![[logo.png]]',
    );
    const blocks = await runPrompt('brand');
    expect(blocks.map((b) => b.type)).toEqual(['text', 'text', 'image', 'resource', 'resource']);
    const list = blocks[1]?.text ?? '';
    expect(list).toContain('logo.png (image/png, 7 B): image below');
    expect(list).toContain('style.md (text/markdown');
    expect(list).toContain(
      'brief.pdf (application/pdf, 8 B): file below (application/pdf, base64)',
    );
    expect(blocks[2]).toMatchObject({
      mimeType: 'image/png',
      data: Buffer.from('PNGDATA').toString('base64'),
    });
    expect(blocks[3]?.resource).toMatchObject({
      mimeType: 'text/markdown',
      text: '# House style\nShort sentences.',
      uri: 'assistant://vaults/v1/files/f2',
    });
    expect(blocks[4]?.resource).toEqual({
      uri: 'assistant://vaults/v1/files/f3',
      mimeType: 'application/pdf',
      blob: Buffer.from('%PDF-1.7').toString('base64'),
    });
  });

  it('files past the inline budget come as resource links to read on their own', async () => {
    file('big', 'scan.pdf', 'application/pdf', 'x'.repeat(INLINE_TOTAL_BYTES + 1));
    await mkPrompt('Prompts/Scan.md', 'Summarise ![[scan.pdf]]');
    const blocks = await runPrompt('scan');
    expect(blocks.map((b) => b.type)).toEqual(['text', 'text', 'resource_link']);
    expect(blocks[2]).toMatchObject({ uri: 'assistant://vaults/v1/files/big', name: 'scan.pdf' });
    expect(blocks[1]?.text).toMatch(
      /read it with read_attachment \(file id big\), or download it within 5 minutes at https:\/\//,
    );
  });

  it('names embeds that match no file', async () => {
    await mkPrompt('Prompts/Gone.md', 'Use ![[nowhere.png]].');
    const blocks = await runPrompt('gone');
    expect(blocks).toHaveLength(2);
    expect(blocks[1]?.text).toContain('nowhere.png: embedded, but no such file in the library');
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

  it('the budget decides links; text-like files are text, the rest bytes', () => {
    const f = (contentType: string, size: number, name = 'f') => ({
      id: 'i',
      name,
      folder: '',
      size,
      contentType,
    });
    expect(fileKind(f('image/png', 10), 100)).toBe('image');
    expect(fileKind(f('image/png', 10), 5)).toBe('link');
    expect(fileKind(f('image/svg+xml', 10), 100)).toBe('blob');
    expect(fileKind(f('application/octet-stream', 10, 'notes.csv'), 100)).toBe('text');
    expect(fileKind(f('text/plain', MAX_TEXT_BYTES + 1), 1e9)).toBe('blob');
    expect(fileKind(f('application/pdf', 10), 100)).toBe('blob');
  });
});

async function callTool(name: string, args: Record<string, unknown>) {
  await approveDefaultConnection('u1');
  const res = await rpc('tools/call', { name, arguments: args }, { sub: 'u1' });
  return res.json.result as { content: Block[]; isError?: boolean };
}

describe('read_attachment', () => {
  it('reads a file by embed name from the note that embeds it, by path and by id', async () => {
    file('a', 'cv.pdf', 'application/pdf', '%PDF-A');
    file('b', 'cv.pdf', 'application/pdf', '%PDF-B', 'Prompts');
    await mkPrompt('Prompts/Apply.md', 'Use ![[cv.pdf]]');
    const byNote = await callTool('read_attachment', {
      library: 'v1',
      file: 'cv.pdf',
      note: 'Prompts/Apply',
    });
    expect(byNote.content[1]?.resource).toMatchObject({
      blob: Buffer.from('%PDF-B').toString('base64'),
    });
    const byPath = await callTool('read_attachment', { library: 'v1', file: 'cv.pdf' });
    expect(byPath.content[1]?.resource?.blob).toBe(Buffer.from('%PDF-A').toString('base64'));
    const byId = await callTool('read_attachment', { library: 'v1', file: 'b' });
    expect(byId.content[1]?.resource?.uri).toBe('assistant://vaults/v1/files/b');
  });

  it('says what exists when the file is not found', async () => {
    file('a', 'cv-2026.pdf', 'application/pdf', '%PDF');
    const res = await callTool('read_attachment', { library: 'v1', file: 'cv.pdf' });
    expect(res.isError).toBe(true);
    expect(res.content[0]?.text).toContain('"cv-2026.pdf"');
  });
});

describe('resources', () => {
  it('initialize declares resources', async () => {
    const res = await rpc('initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 't', version: '1' },
    });
    expect(
      (res.json.result as { capabilities: Record<string, unknown> }).capabilities,
    ).toHaveProperty('resources');
  });

  it('lists the files saved prompts embed, and reads them as text or bytes', async () => {
    file('f1', 'style.md', 'text/markdown', 'Short.');
    file('f2', 'brief.pdf', 'application/pdf', '%PDF');
    file('f3', 'unused.png', 'image/png', 'PNG');
    await mkPrompt('Prompts/Brief.md', '![[style.md]] ![[brief.pdf]]');
    await approveDefaultConnection('u1');
    const list = await rpc('resources/list', {}, { sub: 'u1' });
    const resources = (list.json.result as { resources: { uri: string; name: string }[] })
      .resources;
    expect(resources.map((r) => r.name)).toEqual(['style.md', 'brief.pdf']);

    const read = async (uri: string) =>
      (await rpc('resources/read', { uri }, { sub: 'u1' })).json.result as {
        contents: { text?: string; blob?: string; mimeType: string }[];
      };
    expect((await read('assistant://vaults/v1/files/f1')).contents[0]).toMatchObject({
      text: 'Short.',
    });
    expect((await read('assistant://vaults/v1/files/f2')).contents[0]).toMatchObject({
      mimeType: 'application/pdf',
      blob: Buffer.from('%PDF').toString('base64'),
    });
    expect((await read('assistant://vaults/v1/files/f3')).contents[0]).toMatchObject({
      mimeType: 'image/png',
      blob: Buffer.from('PNG').toString('base64'),
    });
  });

  it('still reads the notes:// addresses handed out before the rename', async () => {
    file('f1', 'style.md', 'text/markdown', 'Short.');
    await approveDefaultConnection('u1');
    const res = await rpc('resources/read', { uri: 'notes://vaults/v1/files/f1' }, { sub: 'u1' });
    expect((res.json.result as { contents: { text?: string }[] }).contents[0]?.text).toBe('Short.');
  });

  it('refuses files of vaults the caller is not in', async () => {
    await approveDefaultConnection('u1');
    const res = await rpc(
      'resources/read',
      { uri: 'assistant://vaults/other/files/x' },
      { sub: 'u1' },
    );
    expect(res.json.error).toBeDefined();
  });
});
