import type { CreateFileRes, FileMeta, FilesRes, FileUrlRes } from '@notes/core';
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyResultV2 } from 'aws-lambda';
import { requireRole } from '../auth';
import { empty, HttpError, json, readJson } from '../http';
import { completeFile, createFile, fileUrl, listFiles, moveFile } from '../repo/files';
import { canReadEmbeddedFile } from '../repo/shares';
import { trashFile } from '../repo/trash';

type Ctx = {
  event: APIGatewayProxyEventV2WithJWTAuthorizer;
  sub: string;
  params: Record<string, string>;
};
type Route = (c: Ctx) => Promise<APIGatewayProxyResultV2>;

const vault = (c: Ctx) => c.params.vaultId ?? '';
const file = (c: Ctx) => c.params.fileId ?? '';

/** M5 attachment routes (+ M11b move), spread into the router in handlers/api.ts. */
export const fileRoutes: Record<string, Route> = {
  'POST /api/vaults/{vaultId}/files': async (c) => {
    await requireRole(vault(c), c.sub, 'editor');
    const req = readJson(c.event);
    const res: CreateFileRes = await createFile(vault(c), c.sub, {
      name: req.name,
      size: req.size,
      contentType: req.contentType,
      folder: req.folder,
    });
    return json(201, res);
  },

  'GET /api/vaults/{vaultId}/files': async (c) => {
    await requireRole(vault(c), c.sub, 'viewer');
    const res: FilesRes = { files: await listFiles(vault(c)) };
    return json(200, res);
  },

  'POST /api/vaults/{vaultId}/files/{fileId}/complete': async (c) => {
    await requireRole(vault(c), c.sub, 'editor');
    const res: FileMeta = await completeFile(vault(c), file(c));
    return json(200, res);
  },

  'GET /api/vaults/{vaultId}/files/{fileId}/url': async (c) => {
    try {
      await requireRole(vault(c), c.sub, 'viewer');
    } catch (err) {
      // A teammate with only a per-note share may still read files embedded in that note.
      if (!(err instanceof HttpError && err.status === 403)) throw err;
      if (!(await canReadEmbeddedFile(vault(c), file(c), c.sub))) throw err;
    }
    const download = c.event.queryStringParameters?.download === '1';
    const res: FileUrlRes = await fileUrl(vault(c), file(c), download);
    return json(200, res);
  },

  'PATCH /api/vaults/{vaultId}/files/{fileId}': async (c) => {
    await requireRole(vault(c), c.sub, 'editor');
    const req = readJson(c.event);
    const res: FileMeta = await moveFile(vault(c), file(c), req.folder);
    return json(200, res);
  },

  'DELETE /api/vaults/{vaultId}/files/{fileId}': async (c) => {
    await requireRole(vault(c), c.sub, 'editor');
    await trashFile(vault(c), c.sub, file(c));
    return empty(204);
  },
};
