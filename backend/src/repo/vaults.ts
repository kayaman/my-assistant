import {
  GetCommand,
  TransactWriteCommand,
  type TransactWriteCommandInput,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import {
  DEFAULT_VAULT_SETTINGS,
  formatDate,
  MAX_PINS,
  type Role,
  type VaultSettings,
  type VaultSummary,
} from '@notes/core';
import { batchGet, queryAll } from '../db/batch';
import { ddb, TABLE } from '../db/client';
import { notDeleted, vaultLive } from '../db/guards';
import { keys } from '../db/keys';
import { canceledAt, isTxConflict, transact } from '../db/tx';
import { HttpError } from '../http';
import { isNotePath, normalizePath } from '../lib/parse';
import { busy, MAX_TX_ITEMS, validNotePath, vaultGone } from './notes';
import { memberPut } from './users';

type TxItem = NonNullable<TransactWriteCommandInput['TransactItems']>[number];

export function validVaultName(input: unknown): string {
  const name = typeof input === 'string' ? input.trim() : '';
  if (!name || name.length > 100) throw new HttpError(400, 'invalid_name');
  return name;
}

export async function createVault(sub: string, input: unknown): Promise<VaultSummary> {
  const name = validVaultName(input);
  const id = crypto.randomUUID();
  try {
    await ddb.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Put: {
              TableName: TABLE,
              Item: {
                ...keys.vault(id),
                type: 'Vault',
                id,
                name,
                ownerId: sub,
                createdAt: new Date().toISOString(),
              },
              ConditionExpression: 'attribute_not_exists(PK)',
            },
          },
          memberPut(id, name, sub, 'owner'),
          // A deleted account must not get a fresh vault with a still-valid access token.
          notDeleted(sub),
        ],
      }),
    );
  } catch (err) {
    if (canceledAt(err, 2)) throw new HttpError(401, 'account_deleted');
    throw err;
  }
  return { id, name, role: 'owner', settings: { ...DEFAULT_VAULT_SETTINGS }, pins: [] };
}

/** Renames META and the denormalized vaultName on every Member item (chunks of 100). */
export async function renameVault(v: string, input: unknown): Promise<string> {
  const name = validVaultName(input);
  const members = await queryAll({
    KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
    ExpressionAttributeValues: { ':pk': `VAULT#${v}`, ':sk': 'MEMBER#' },
    ProjectionExpression: 'PK, SK',
  });
  const update = (Key: Record<string, unknown>, attr: string): TxItem => ({
    Update: {
      TableName: TABLE,
      Key,
      UpdateExpression: 'SET #n = :name',
      ConditionExpression: 'attribute_exists(PK)',
      ExpressionAttributeNames: { '#n': attr },
      ExpressionAttributeValues: { ':name': name },
    },
  });
  const items: TxItem[] = [
    update(keys.vault(v), 'name'),
    ...members.map((m) => update({ PK: m.PK, SK: m.SK }, 'vaultName')),
  ];
  for (let i = 0; i < items.length; i += MAX_TX_ITEMS) {
    await ddb.send(new TransactWriteCommand({ TransactItems: items.slice(i, i + MAX_TX_ITEMS) }));
  }
  return name;
}

// ---- M9: settings ----

type StoredSettings = Partial<VaultSettings>;

/** DEFAULT_VAULT_SETTINGS overlaid with the stored (partial) settings of a Vault META item. */
export function effectiveSettings(stored: unknown): VaultSettings {
  const s = (stored && typeof stored === 'object' ? stored : {}) as Record<string, unknown>;
  const str = (k: keyof VaultSettings) => (typeof s[k] === 'string' ? (s[k] as string) : undefined);
  const out: VaultSettings = {
    dailyFolder: str('dailyFolder') ?? DEFAULT_VAULT_SETTINGS.dailyFolder,
    dailyFormat: str('dailyFormat') ?? DEFAULT_VAULT_SETTINGS.dailyFormat,
    templatesFolder: str('templatesFolder') ?? DEFAULT_VAULT_SETTINGS.templatesFolder,
  };
  const tpl = str('dailyTemplate');
  if (tpl) out.dailyTemplate = tpl;
  return out;
}

const MAX_FORMAT = 64;
const SETTING_KEYS = new Set(['dailyFolder', 'dailyFormat', 'dailyTemplate', 'templatesFolder']);

/** A folder setting: '' (vault root) or a normalized folder path. */
function validFolder(input: unknown): string {
  if (typeof input !== 'string') throw new HttpError(400, 'invalid_body');
  if (input.trim().replace(/^\/+|\/+$/g, '') === '') return '';
  let p: string;
  try {
    p = normalizePath(input);
  } catch {
    throw new HttpError(400, 'invalid_path');
  }
  if (isNotePath(p)) throw new HttpError(400, 'invalid_path');
  return p;
}

/** A formatDate pattern whose output (+ '.md') is a valid relative note path. */
function validDailyFormat(input: unknown): string {
  if (typeof input !== 'string' || !input.trim() || input.length > MAX_FORMAT) {
    throw new HttpError(400, 'invalid_body');
  }
  // Samples with two-digit fields and long month/day names, and with one-digit ones.
  for (const sample of [new Date(2026, 8, 30, 23, 59, 59), new Date(2027, 0, 3, 1, 2, 3)]) {
    const name = `${formatDate(sample, input)}.md`;
    try {
      if (normalizePath(name) !== name || !isNotePath(name)) throw new Error('bad');
    } catch {
      throw new HttpError(400, 'invalid_body');
    }
  }
  return input;
}

/**
 * The validated settings patch. `dailyTemplate: null` (or '') clears the template; unknown
 * keys are rejected.
 */
export function validSettingsPatch(input: unknown): {
  set: StoredSettings;
  clearTemplate: boolean;
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new HttpError(400, 'invalid_body');
  }
  const req = input as Record<string, unknown>;
  for (const k of Object.keys(req)) {
    if (!SETTING_KEYS.has(k)) throw new HttpError(400, 'invalid_body');
  }
  const set: StoredSettings = {};
  if (req.dailyFolder !== undefined) set.dailyFolder = validFolder(req.dailyFolder);
  if (req.templatesFolder !== undefined) set.templatesFolder = validFolder(req.templatesFolder);
  if (req.dailyFormat !== undefined) set.dailyFormat = validDailyFormat(req.dailyFormat);
  let clearTemplate = false;
  if (req.dailyTemplate === null || req.dailyTemplate === '') clearTemplate = true;
  else if (req.dailyTemplate !== undefined) set.dailyTemplate = validNotePath(req.dailyTemplate);
  return { set, clearTemplate };
}

async function getItem(key: { PK: string; SK: string }) {
  const res = await ddb.send(new GetCommand({ TableName: TABLE, Key: key, ConsistentRead: true }));
  return res?.Item;
}

/** The caller's pins in vault `v` (from their Member item). */
export async function getPins(v: string, sub: string): Promise<string[]> {
  const { PK, SK } = keys.member(v, sub);
  const m = await getItem({ PK, SK });
  return Array.isArray(m?.pins) ? (m.pins as string[]) : [];
}

/**
 * PATCH /api/vaults/{id} (owner): name and/or settings. Settings are validated, merged over
 * the stored ones and written to META only while the vault is live.
 */
export async function updateVault(
  v: string,
  sub: string,
  role: Role,
  req: Record<string, unknown>,
): Promise<VaultSummary> {
  if (req.name === undefined && req.settings === undefined) {
    throw new HttpError(400, 'invalid_body');
  }
  const name = req.name === undefined ? undefined : validVaultName(req.name);
  const patch = req.settings === undefined ? undefined : validSettingsPatch(req.settings);

  const meta = await getItem(keys.vault(v));
  if (!meta || meta.deleting !== undefined) throw vaultGone();
  let stored = (meta.settings ?? {}) as StoredSettings;
  if (patch) {
    const { dailyTemplate: _, ...rest } = stored;
    stored = { ...(patch.clearTemplate ? rest : stored), ...patch.set };
    try {
      await ddb.send(
        new UpdateCommand({
          TableName: TABLE,
          Key: keys.vault(v),
          UpdateExpression: 'SET #settings = :s',
          ConditionExpression: 'attribute_exists(PK) AND attribute_not_exists(deleting)',
          ExpressionAttributeNames: { '#settings': 'settings' },
          ExpressionAttributeValues: { ':s': stored },
        }),
      );
    } catch (err) {
      if ((err as { name?: string })?.name === 'ConditionalCheckFailedException') {
        throw vaultGone();
      }
      throw err;
    }
  }
  const finalName = name === undefined ? String(meta.name) : await renameVault(v, name);
  return {
    id: v,
    name: finalName,
    role,
    settings: effectiveSettings(stored),
    pins: await getPins(v, sub),
  };
}

/** Settings of each vault (META, eventually consistent BatchGet); defaults for any missing. */
export async function settingsOf(vaultIds: string[]): Promise<Map<string, VaultSettings>> {
  const metas = vaultIds.length ? await batchGet(vaultIds.map((id) => keys.vault(id))) : [];
  const byId = new Map(metas.map((m) => [String(m.id), m]));
  return new Map(vaultIds.map((id) => [id, effectiveSettings(byId.get(id)?.settings)]));
}

// ---- M9: pins ----

/**
 * PUT pins (any member): dedupe, cap at MAX_PINS, drop ids that are not live notes (unknown
 * or in the trash), store on the caller's Member item.
 */
export async function setPins(
  v: string,
  sub: string,
  req: Record<string, unknown>,
): Promise<{ noteIds: string[] }> {
  const raw = req.noteIds;
  if (!Array.isArray(raw) || raw.some((x) => typeof x !== 'string' || !x || x.length > 100)) {
    throw new HttpError(400, 'invalid_body');
  }
  const ids = [...new Set(raw as string[])];
  if (ids.length > MAX_PINS) throw new HttpError(400, 'too_many_pins');
  const found = ids.length ? await batchGet(ids.map((id) => keys.note(v, id))) : [];
  const live = new Set(found.map((i) => String(i.id)));
  const pins = ids.filter((id) => live.has(id));
  const { PK, SK } = keys.member(v, sub);
  try {
    await transact([
      {
        Update: {
          TableName: TABLE,
          Key: { PK, SK },
          UpdateExpression: 'SET #pins = :pins',
          ConditionExpression: 'attribute_exists(PK)',
          ExpressionAttributeNames: { '#pins': 'pins' },
          ExpressionAttributeValues: { ':pins': pins },
        },
      },
      vaultLive(v),
    ]);
  } catch (err) {
    // Removed from the vault meanwhile, or the vault is being deleted.
    if (canceledAt(err, 0) || canceledAt(err, 1)) throw new HttpError(403, 'forbidden');
    if (isTxConflict(err)) throw busy();
    throw err;
  }
  return { noteIds: pins };
}
