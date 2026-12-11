/**
 * One-time move of every vault's top-level files into Files/ (rootFiles.ts says what moves and
 * what is only listed). Run it once per stage, after the clients that upload into folders are
 * out and the backend refuses top-level files:
 *
 *   pnpm --filter backend exec tsx scripts/move-root-files.ts <dev|prod>           # dry run
 *   pnpm --filter backend exec tsx scripts/move-root-files.ts <dev|prod> --apply   # move
 *
 * Uses the default AWS credentials (as scripts/deploy-web.sh does) and finds the stage's table
 * among the Notes-<stage> stack's resources with the aws CLI; TABLE_NAME, when set, wins.
 * Safe to run again: each run plans from what is still at the top level.
 */
import { execFileSync } from 'node:child_process';
import { ScanCommand } from '@aws-sdk/lib-dynamodb';

const REGION = 'us-east-1';

function usage(): never {
  console.error('usage: move-root-files.ts <dev|prod> [--apply]');
  process.exit(2);
}

const args = process.argv.slice(2);
const stage = args.find((a) => !a.startsWith('--'));
const apply = args.includes('--apply');
if (!stage || !['dev', 'prod'].includes(stage)) usage();
if (args.some((a) => a.startsWith('--') && a !== '--apply')) usage();

const stack = `Notes-${stage}`;
process.env.AWS_REGION ??= REGION;
if (!process.env.TABLE_NAME) {
  const out = execFileSync(
    'aws',
    [
      'cloudformation',
      // list-stack-resources pages through every resource; describe-stack-resources stops at 100.
      'list-stack-resources',
      '--region',
      process.env.AWS_REGION,
      '--stack-name',
      stack,
      '--query',
      "StackResourceSummaries[?ResourceType=='AWS::DynamoDB::Table'].PhysicalResourceId",
      '--output',
      'text',
    ],
    { encoding: 'utf8' },
  ).trim();
  const tables = out.split(/\s+/).filter(Boolean);
  if (tables.length !== 1) {
    console.error(`error: expected one table in ${stack}, found ${tables.length}`);
    process.exit(1);
  }
  process.env.TABLE_NAME = tables[0];
}

// The repo modules read TABLE_NAME when they load.
const { ddb, TABLE } = await import('../src/db/client');
const { moveRootFiles } = await import('./rootFiles');

/** Every live vault (META items; a vault being deleted is skipped). */
async function vaults(): Promise<{ id: string; name: string }[]> {
  const out: { id: string; name: string }[] = [];
  let ExclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const res = await ddb.send(
      new ScanCommand({
        TableName: TABLE,
        FilterExpression: 'SK = :meta AND begins_with(PK, :vault)',
        ExpressionAttributeValues: { ':meta': 'META', ':vault': 'VAULT#' },
        ExclusiveStartKey,
      }),
    );
    for (const i of res.Items ?? []) {
      if (!i.deleting) out.push({ id: String(i.id), name: String(i.name) });
    }
    ExclusiveStartKey = res.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

console.log(`${stack}, table ${TABLE}: ${apply ? 'moving' : 'dry run, nothing changes'}`);
const totals = { vaults: 0, move: 0, moved: 0, check: 0, failed: 0 };
for (const v of await vaults()) {
  totals.vaults++;
  const r = await moveRootFiles(v.id, { apply });
  if (!r.plan.move.length && !r.plan.check.length) continue;
  console.log(`\nvault "${v.name}" (${v.id})`);
  const failed = new Set(r.failed.map((x) => x.file.id));
  for (const f of r.plan.move) {
    if (!apply) console.log(`  would move  ${f.name} -> ${r.folder}/`);
    else if (!failed.has(f.id)) console.log(`  moved       ${f.name} -> ${r.folder}/`);
  }
  for (const { file, error } of r.failed) console.log(`  FAILED      ${file.name}: ${error}`);
  for (const { file, elsewhere } of r.plan.check) {
    const where = elsewhere.map((f) => `${f}/`).join(', ');
    console.log(`  CHECK       ${file.name} (${file.id}): also in ${where}; left at the top level`);
  }
  totals.move += r.plan.move.length;
  totals.moved += r.moved.length;
  totals.check += r.plan.check.length;
  totals.failed += r.failed.length;
}
console.log(
  `\n${totals.vaults} vaults; ${apply ? `${totals.moved} moved, ${totals.failed} failed` : `${totals.move} to move`}; ${totals.check} to check by hand.`,
);
if (!apply && totals.move) console.log('Run again with --apply to move them.');
if (totals.check) {
  console.log(
    'A CHECK file shares its name with a file in another folder, so moving it could change which file an ![[embed]] shows. Move or rename it in the app, then run again.',
  );
}
if (totals.failed) process.exitCode = 1;
