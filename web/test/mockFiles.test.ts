import { describe, expect, it } from 'vitest';
import { createApi, ForbiddenError } from '../src/api';
import { uploadFile } from '../src/files/upload';
import { mockUploadTransport } from '../src/mock/files';
import { mockFetch } from '../src/mock/server';

const api = createApi(mockFetch);
const transport = mockUploadTransport;

describe('mock attachments', () => {
  it('upload -> list -> url -> delete, with (1) on a name collision', async () => {
    const file = new File(['hello'], 'Note.txt', { type: 'text/plain' });
    const a = await uploadFile(api, 'empty', file, { transport });
    const b = await uploadFile(api, 'empty', file, { transport });
    expect([a.name, b.name]).toEqual(['Note.txt', 'Note (1).txt']);
    expect(a).toMatchObject({ status: 'ready', size: 5, contentType: 'text/plain' });

    const { files } = await api.listFiles('empty');
    expect(files.map((f) => f.name)).toEqual(['Note (1).txt', 'Note.txt']);

    const { url, expiresAt } = await api.fileUrl('empty', a.id);
    expect(url).toMatch(/^blob:/);
    expect(Date.parse(expiresAt)).toBeGreaterThan(Date.now());

    await api.deleteFile('empty', a.id);
    await api.deleteFile('empty', b.id);
    expect((await api.listFiles('empty')).files).toEqual([]);
  });

  it('complete without an upload is 409 upload_missing', async () => {
    const res = await api.createFile('empty', {
      name: 'never.bin',
      size: 3,
      contentType: 'application/octet-stream',
    });
    await expect(api.completeFile('empty', res.file.id)).rejects.toMatchObject({
      status: 409,
      code: 'upload_missing',
    });
    await api.deleteFile('empty', res.file.id);
  });

  it('a viewer cannot upload', async () => {
    await expect(
      api.createFile('shared', { name: 'x.png', size: 1, contentType: 'image/png' }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});
