/**
 * A small in-memory stand-in for the single table, wired into an aws-sdk-client-mock of
 * DynamoDBDocumentClient. It understands exactly the expression vocabulary the backend uses
 * (attribute_exists / attribute_not_exists / `a = :v` / `a <> :v` joined by AND, `SET a = :v[, b = if_not_exists(b, :w)] [REMOVE c, d]`,
 * `PK = :pk [AND begins_with(SK, :sk)]` on the table or GSI1), so multi-step flows such as
 * account deletion and the vault purge can be tested end to end, including partial failures.
 */
import { TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import {
  BatchGetCommand,
  BatchWriteCommand,
  DeleteCommand,
  type DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import type { AwsClientStub } from 'aws-sdk-client-mock';

type Item = Record<string, unknown>;
type Names = Record<string, string> | undefined;
type Values = Record<string, unknown> | undefined;

const id = (k: { PK: unknown; SK: unknown }) => `${String(k.PK)}\u0000${String(k.SK)}`;
const attr = (raw: string, names: Names) => (raw.startsWith('#') ? (names?.[raw] ?? raw) : raw);

export function evalCondition(
  expr: string | undefined,
  item: Item | undefined,
  names: Names,
  values: Values,
): boolean {
  if (!expr) return true;
  return expr.split(/\s+AND\s+/i).every((term) => {
    const t = term.trim();
    let m = /^attribute_exists\((\S+)\)$/.exec(t);
    if (m) return item !== undefined && item[attr(m[1] as string, names)] !== undefined;
    m = /^attribute_not_exists\((\S+)\)$/.exec(t);
    if (m) return item === undefined || item[attr(m[1] as string, names)] === undefined;
    m = /^(\S+)\s*(=|<>)\s*(:\S+)$/.exec(t);
    if (m) {
      const have = item?.[attr(m[1] as string, names)];
      const want = values?.[m[3] as string];
      return m[2] === '=' ? item !== undefined && have === want : have !== want;
    }
    throw new Error(`fake-ddb: unsupported condition term '${t}'`);
  });
}

/** Splits on `sep` outside parentheses. */
function splitTop(s: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === sep && depth === 0) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

function applyUpdate(item: Item, expr: string, names: Names, values: Values): Item {
  const m = /^(?:SET\s+(.+?))?\s*(?:REMOVE\s+(.+))?$/i.exec(expr.trim());
  if (!m || (!m[1] && !m[2])) throw new Error(`fake-ddb: unsupported update '${expr}'`);
  const out = { ...item };
  for (const part of m[1] ? splitTop(m[1], ',') : []) {
    const eq = part.indexOf('=');
    const lhs = part.slice(0, eq).trim();
    const rhs = part.slice(eq + 1).trim();
    const ine = /^if_not_exists\((\S+),\s*(:\S+)\)$/.exec(rhs);
    if (ine) {
      const a = attr(ine[1] as string, names);
      out[attr(lhs, names)] = item[a] !== undefined ? item[a] : values?.[ine[2] as string];
    } else {
      out[attr(lhs, names)] = values?.[rhs];
    }
  }
  for (const a of m[2] ? splitTop(m[2], ',') : []) delete out[attr(a.trim(), names)];
  return out;
}

export type FakeTable = {
  items: Map<string, Item>;
  put(item: Item): void;
  get(PK: string, SK: string): Item | undefined;
  all(): Item[];
  /** Max items per Query page (tests pagination). */
  pageSize: number;
  /** Return a thrown error (or nothing) before a command runs; for failure injection. */
  failWhen?: (command: string, input: Record<string, unknown>) => Error | undefined;
  /** BatchWrite: leave the first N requests of the next call unprocessed, once per entry. */
  unprocessedOnce: number[];
};

export function fakeTable(ddb: AwsClientStub<DynamoDBDocumentClient>): FakeTable {
  const t: FakeTable = {
    items: new Map(),
    put: (item) => t.items.set(id(item as { PK: unknown; SK: unknown }), { ...item }),
    get: (PK, SK) => t.items.get(id({ PK, SK })),
    all: () => [...t.items.values()],
    pageSize: 1000,
    unprocessedOnce: [],
  };
  const guard = (name: string, input: Record<string, unknown>) => {
    const err = t.failWhen?.(name, input);
    if (err) throw err;
  };

  ddb.on(GetCommand as never).callsFake((input: { Key: Item }) => {
    guard('Get', input);
    const item = t.items.get(id(input.Key as { PK: unknown; SK: unknown }));
    return item ? { Item: { ...item } } : {};
  });

  ddb
    .on(BatchGetCommand as never)
    .callsFake((input: { RequestItems: Record<string, { Keys: Item[] }> }) => {
      guard('BatchGet', input);
      const [table, req] = Object.entries(input.RequestItems)[0] as [string, { Keys: Item[] }];
      const found = req.Keys.map((k) => t.items.get(id(k as { PK: unknown; SK: unknown }))).filter(
        Boolean,
      );
      return { Responses: { [table]: found } };
    });

  ddb
    .on(PutCommand as never)
    .callsFake(
      (input: {
        Item: Item;
        ConditionExpression?: string;
        ExpressionAttributeNames?: Names;
        ExpressionAttributeValues?: Values;
      }) => {
        guard('Put', input);
        const cur = t.items.get(id(input.Item as { PK: unknown; SK: unknown }));
        if (
          !evalCondition(
            input.ConditionExpression,
            cur,
            input.ExpressionAttributeNames,
            input.ExpressionAttributeValues,
          )
        ) {
          throw Object.assign(new Error('conditional'), {
            name: 'ConditionalCheckFailedException',
          });
        }
        t.put(input.Item);
        return {};
      },
    );

  ddb
    .on(DeleteCommand as never)
    .callsFake(
      (input: {
        Key: Item;
        ConditionExpression?: string;
        ExpressionAttributeNames?: Names;
        ExpressionAttributeValues?: Values;
      }) => {
        guard('Delete', input);
        const k = id(input.Key as { PK: unknown; SK: unknown });
        const cur = t.items.get(k);
        if (
          !evalCondition(
            input.ConditionExpression,
            cur,
            input.ExpressionAttributeNames,
            input.ExpressionAttributeValues,
          )
        ) {
          throw Object.assign(new Error('conditional'), {
            name: 'ConditionalCheckFailedException',
          });
        }
        t.items.delete(k);
        return {};
      },
    );

  ddb
    .on(UpdateCommand as never)
    .callsFake(
      (input: {
        Key: Item;
        UpdateExpression: string;
        ConditionExpression?: string;
        ExpressionAttributeNames?: Names;
        ExpressionAttributeValues?: Values;
      }) => {
        guard('Update', input);
        const k = id(input.Key as { PK: unknown; SK: unknown });
        const cur = t.items.get(k);
        const names = input.ExpressionAttributeNames;
        const values = input.ExpressionAttributeValues;
        if (!evalCondition(input.ConditionExpression, cur, names, values)) {
          throw Object.assign(new Error('conditional'), {
            name: 'ConditionalCheckFailedException',
          });
        }
        t.items.set(k, applyUpdate(cur ?? { ...input.Key }, input.UpdateExpression, names, values));
        return {};
      },
    );

  ddb
    .on(QueryCommand as never)
    .callsFake(
      (input: {
        IndexName?: string;
        KeyConditionExpression: string;
        ExpressionAttributeValues: Values;
        ExclusiveStartKey?: Item;
        Limit?: number;
      }) => {
        guard('Query', input);
        const gsi = input.IndexName === 'GSI1';
        const [pkA, skA] = gsi ? ['GSI1PK', 'GSI1SK'] : ['PK', 'SK'];
        const m = /^(\S+) = (:\S+)(?: AND begins_with\((\S+), (:\S+)\))?$/.exec(
          input.KeyConditionExpression.trim(),
        );
        if (!m)
          throw new Error(`fake-ddb: unsupported key condition ${input.KeyConditionExpression}`);
        const pk = input.ExpressionAttributeValues?.[m[2] as string];
        const prefix = m[4] ? String(input.ExpressionAttributeValues?.[m[4]]) : undefined;
        const matches = t
          .all()
          .filter((i) => i[pkA] === pk && (!prefix || String(i[skA] ?? '').startsWith(prefix)))
          .sort((a, b) => String(a[skA]).localeCompare(String(b[skA])));
        const start = input.ExclusiveStartKey
          ? matches.findIndex((i) => String(i[skA]) > String(input.ExclusiveStartKey?.[skA])) // next
          : 0;
        const from = start < 0 ? matches.length : start;
        const size = Math.min(input.Limit ?? Number.POSITIVE_INFINITY, t.pageSize);
        const page = matches.slice(from, from + size);
        const more = from + size < matches.length;
        const last = page[page.length - 1];
        return {
          Items: page.map((i) => ({ ...i })),
          ...(more && last
            ? { LastEvaluatedKey: { PK: last.PK, SK: last.SK, [skA]: last[skA] } }
            : {}),
        };
      },
    );

  ddb
    .on(BatchWriteCommand as never)
    .callsFake(
      (input: {
        RequestItems: Record<
          string,
          { DeleteRequest?: { Key: Item }; PutRequest?: { Item: Item } }[]
        >;
      }) => {
        guard('BatchWrite', input);
        const [table, reqs] = Object.entries(input.RequestItems)[0] as [
          string,
          { DeleteRequest?: { Key: Item }; PutRequest?: { Item: Item } }[],
        ];
        if (reqs.length > 25) throw new Error('fake-ddb: BatchWrite over 25 items');
        const skip = t.unprocessedOnce.shift() ?? 0;
        for (const r of reqs.slice(skip)) {
          if (r.DeleteRequest)
            t.items.delete(id(r.DeleteRequest.Key as { PK: unknown; SK: unknown }));
          if (r.PutRequest) t.put(r.PutRequest.Item);
        }
        return skip ? { UnprocessedItems: { [table]: reqs.slice(0, skip) } } : {};
      },
    );

  type TxOp = {
    Put?: {
      Item: Item;
      ConditionExpression?: string;
      ExpressionAttributeNames?: Names;
      ExpressionAttributeValues?: Values;
    };
    Delete?: {
      Key: Item;
      ConditionExpression?: string;
      ExpressionAttributeNames?: Names;
      ExpressionAttributeValues?: Values;
    };
    Update?: {
      Key: Item;
      UpdateExpression: string;
      ConditionExpression?: string;
      ExpressionAttributeNames?: Names;
      ExpressionAttributeValues?: Values;
    };
    ConditionCheck?: {
      Key: Item;
      ConditionExpression: string;
      ExpressionAttributeNames?: Names;
      ExpressionAttributeValues?: Values;
    };
  };
  ddb.on(TransactWriteCommand as never).callsFake((input: { TransactItems: TxOp[] }) => {
    guard('TransactWrite', input);
    if (input.TransactItems.length > 100) throw new Error('fake-ddb: transaction over 100 items');
    const reasons = input.TransactItems.map((op) => {
      const o = (op.Put ?? op.Delete ?? op.Update ?? op.ConditionCheck) as {
        Key?: Item;
        Item?: Item;
        ConditionExpression?: string;
        ExpressionAttributeNames?: Names;
        ExpressionAttributeValues?: Values;
      };
      const key = (o.Key ?? o.Item) as { PK: unknown; SK: unknown };
      const ok = evalCondition(
        o.ConditionExpression,
        t.items.get(id(key)),
        o.ExpressionAttributeNames,
        o.ExpressionAttributeValues,
      );
      return { Code: ok ? 'None' : 'ConditionalCheckFailed' };
    });
    if (reasons.some((r) => r.Code !== 'None')) {
      throw new TransactionCanceledException({
        message: 'cancelled',
        $metadata: {},
        CancellationReasons: reasons,
      });
    }
    for (const op of input.TransactItems) {
      if (op.Put) t.put(op.Put.Item);
      if (op.Delete) t.items.delete(id(op.Delete.Key as { PK: unknown; SK: unknown }));
      if (op.Update) {
        const k = id(op.Update.Key as { PK: unknown; SK: unknown });
        t.items.set(
          k,
          applyUpdate(
            t.items.get(k) ?? { ...op.Update.Key },
            op.Update.UpdateExpression,
            op.Update.ExpressionAttributeNames,
            op.Update.ExpressionAttributeValues,
          ),
        );
      }
    }
    return {};
  });

  return t;
}
