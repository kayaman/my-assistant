import { describe, expect, it } from 'vitest';
import { createApi } from '../src/api';
import { mockFetch } from '../src/mock/server';

const api = createApi(mockFetch);

describe('mock folder delete', () => {
  it('treats a folder as busy when a note uses a different casing of its path', async () => {
    await api.createFolder('empty', { path: 'Projects' });
    await api.createNote('empty', { path: 'projects/x.md', body: '' });
    await expect(api.deleteFolder('empty', 'Projects')).rejects.toMatchObject({
      status: 409,
      code: 'folder_not_empty',
    });
  });

  it('deletes an empty folder whatever casing the request uses', async () => {
    await api.createFolder('empty', { path: 'Inbox' });
    await api.deleteFolder('empty', 'inbox');
    const tree = await api.tree('empty');
    expect(tree.folders.map((f) => f.toLowerCase())).not.toContain('inbox');
  });
});
