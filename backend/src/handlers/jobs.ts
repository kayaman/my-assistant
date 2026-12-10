import type { ImportStartRes, JobRes } from '@notes/core';
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyResultV2 } from 'aws-lambda';
import { requireRole } from '../auth';
import { json, readJson } from '../http';
import { createImport, jobStatus, startExport, startImport, startMove } from '../jobs/api';

type Ctx = {
  event: APIGatewayProxyEventV2WithJWTAuthorizer;
  sub: string;
  params: Record<string, string>;
};
type Route = (c: Ctx) => Promise<APIGatewayProxyResultV2>;

const vault = (c: Ctx) => c.params.vaultId ?? '';
const job = (c: Ctx) => c.params.jobId ?? '';

/** M9 export/import and M12 folder move job routes, spread into the router in handlers/api.ts. */
export const jobRoutes: Record<string, Route> = {
  'POST /api/vaults/{vaultId}/export': async (c) => {
    await requireRole(vault(c), c.sub, 'viewer');
    // The body (ExportReq) is optional: none is the vault export.
    const body = c.event.body ? readJson(c.event) : {};
    const res: JobRes = await startExport(vault(c), c.sub, body.folder);
    return json(202, res);
  },

  'POST /api/vaults/{vaultId}/import': async (c) => {
    await requireRole(vault(c), c.sub, 'editor');
    const res: ImportStartRes = await createImport(vault(c), c.sub, readJson(c.event).size);
    return json(201, res);
  },

  'POST /api/vaults/{vaultId}/import/{jobId}/start': async (c) => {
    await requireRole(vault(c), c.sub, 'editor');
    const res: JobRes = await startImport(vault(c), job(c));
    return json(202, res);
  },

  'POST /api/vaults/{vaultId}/folders/move': async (c) => {
    await requireRole(vault(c), c.sub, 'editor');
    const res: JobRes = await startMove(vault(c), c.sub, readJson(c.event));
    return json(202, res);
  },

  'GET /api/vaults/{vaultId}/jobs/{jobId}': async (c) => {
    await requireRole(vault(c), c.sub, 'viewer');
    const res: JobRes = await jobStatus(vault(c), job(c));
    return json(200, res);
  },
};
