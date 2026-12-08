/**
 * Shared lifecycle of the ExportFn / ImportFn workers. Both are invoked asynchronously (no
 * Lambda retries) with `{ vaultId, jobId }`:
 *
 *   queued -> running   conditional, so a duplicate async delivery does nothing
 *   running -> done     with stats (and whatever the work returns)
 *   running -> failed   with an error code: JobError's code, 'timeout' when the function is
 *                       about to hit its own timeout, else 'internal'
 *
 * Either way the vault's lock for the kind (jobs/store.ts) is released afterwards.
 *
 * The work gets an AbortSignal that fires shortly before the Lambda timeout; it must check it
 * between steps so nothing keeps writing after the job has been marked failed.
 */
import type { Context } from 'aws-lambda';
import { type JobKind, type JobStats, releaseLock, transition } from './store';

export type JobEvent = { vaultId: string; jobId: string };

/** An expected failure with a contract error code (e.g. 'invalid_archive'). */
export class JobError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

export const runLimits = {
  /** Abort and mark the job failed when less than this is left (ms). */
  reserveMs: 20_000,
};

export function checkAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new JobError('timeout');
}

function parseEvent(e: unknown): JobEvent | undefined {
  const o = e as Partial<JobEvent> | undefined;
  if (typeof o?.vaultId !== 'string' || !o.vaultId) return undefined;
  if (typeof o.jobId !== 'string' || !o.jobId) return undefined;
  return { vaultId: o.vaultId, jobId: o.jobId };
}

export type JobOutcome = 'done' | 'failed' | 'skipped';

export async function runJob(
  kind: JobKind,
  event: unknown,
  ctx: Pick<Context, 'getRemainingTimeInMillis'> | undefined,
  work: (job: JobEvent, signal: AbortSignal) => Promise<JobStats>,
): Promise<JobOutcome> {
  const job = parseEvent(event);
  if (!job) {
    console.error(`${kind}: bad event`, JSON.stringify(event));
    return 'skipped';
  }
  const { vaultId: v, jobId: id } = job;
  const started = await transition(v, id, 'queued', 'running', {
    startedAt: new Date().toISOString(),
  });
  if (!started) {
    console.warn(`${kind} ${v}/${id}: not queued (duplicate delivery?); ignored`);
    return 'skipped';
  }

  const controller = new AbortController();
  const budget = (ctx?.getRemainingTimeInMillis() ?? 15 * 60_000) - runLimits.reserveMs;
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => {
        controller.abort();
        reject(new JobError('timeout'));
      },
      Math.max(0, budget),
    );
  });
  try {
    if (budget <= 0) throw new JobError('timeout');
    const working = work(job, controller.signal);
    working.catch(() => {}); // after a timeout its rejection has nobody left to report to
    const stats = await Promise.race([working, deadline]);
    await transition(v, id, 'running', 'done', { stats, finishedAt: new Date().toISOString() });
    await releaseLock(v, kind, id);
    return 'done';
  } catch (err) {
    controller.abort();
    const code = err instanceof JobError ? err.code : 'internal';
    if (err instanceof JobError) console.warn(`${kind} ${v}/${id} failed: ${code}`);
    else console.error(`${kind} ${v}/${id} failed`, err);
    try {
      await transition(v, id, 'running', 'failed', {
        error: code,
        finishedAt: new Date().toISOString(),
      });
    } catch (e) {
      console.error(`${kind} ${v}/${id}: could not mark failed`, e);
    }
    await releaseLock(v, kind, id);
    return 'failed';
  } finally {
    clearTimeout(timer);
  }
}
