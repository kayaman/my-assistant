import {
  BatchGetCommand,
  BatchWriteCommand,
  QueryCommand,
  type QueryCommandInput,
} from '@aws-sdk/lib-dynamodb';
import { ddb, TABLE } from './client';
import type { Key } from './keys';

type Item = Record<string, unknown>;

/** Query every page. */
export async function queryAll(input: Omit<QueryCommandInput, 'TableName'>): Promise<Item[]> {
  const out: Item[] = [];
  let ExclusiveStartKey: Item | undefined;
  do {
    const res = await ddb.send(new QueryCommand({ TableName: TABLE, ...input, ExclusiveStartKey }));
    out.push(...(res.Items ?? []));
    ExclusiveStartKey = res.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return out;
}

const chunk = <T>(xs: T[], n: number): T[][] =>
  Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

const MAX_RETRIES = 5;

/** BatchGet in chunks of 100, retrying unprocessed keys. Order of results is not preserved. */
export async function batchGet(keyList: Key[]): Promise<Item[]> {
  const out: Item[] = [];
  for (const part of chunk(keyList, 100)) {
    let pending: Key[] = part;
    for (let attempt = 0; pending.length && attempt < MAX_RETRIES; attempt++) {
      const res = await ddb.send(
        new BatchGetCommand({ RequestItems: { [TABLE]: { Keys: pending } } }),
      );
      out.push(...(res.Responses?.[TABLE] ?? []));
      pending = (res.UnprocessedKeys?.[TABLE]?.Keys ?? []) as Key[];
    }
    if (pending.length) throw new Error(`batchGet: ${pending.length} keys unprocessed`);
  }
  return out;
}

/** BatchWrite deletes in chunks of 25, retrying unprocessed items. */
export async function batchDelete(keyList: Key[]): Promise<void> {
  for (const part of chunk(keyList, 25)) {
    let pending = part.map((Key) => ({ DeleteRequest: { Key } }));
    for (let attempt = 0; pending.length && attempt < MAX_RETRIES; attempt++) {
      const res = await ddb.send(new BatchWriteCommand({ RequestItems: { [TABLE]: pending } }));
      pending = (res?.UnprocessedItems?.[TABLE] ?? []) as typeof pending;
    }
    if (pending.length) throw new Error(`batchDelete: ${pending.length} items unprocessed`);
  }
}
