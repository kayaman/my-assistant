/**
 * M12: moving or renaming a folder, online only. What waits in the outbox is sent first (the
 * server moves what it holds), then the job is started and polled like an export. While it
 * runs, the sync chip says "Moving folder…". When it is done the engine remaps this
 * device's pins and pulls the new tree; the open note follows its new path from that pull.
 */
import type { Job } from '@notes/core';
import { useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../api';
import { folderMoveErrorText, followFolderMove, startFolderMove } from '../folderMove';
import { t } from '../i18n';
import { isNetworkError } from '../offline/net';

/** The engine calls a folder move needs. */
export type FolderMoveEngine = {
  flush: (vaultId: string) => Promise<boolean>;
  folderMoved: (vaultId: string, from: string, to: string) => Promise<void>;
  sync: () => Promise<void>;
};

export type FolderMove = { vaultId: string; from: string; to: string };

/** The connection dropped while polling: the job carries on without us. */
export const lostTouchText = (): string => t('workspace.folderMove.lostTouch');

export const offlineFolderMoveText = (): string => t('workspace.folderMove.offline');

export function useFolderMove(opts: {
  vaultId: string | undefined;
  engine: FolderMoveEngine | null;
  offline: boolean;
  /** Save the open editor first, so the server moves the latest text. */
  beforeMove?: () => Promise<void>;
  onDone: (move: FolderMove, job: Job) => void;
  /** `retry`: sending the same move again resumes it (a failed job). */
  onFailed: (message: string, move: FolderMove & { retry: boolean }) => void;
}) {
  const [moving, setMoving] = useState<FolderMove>();
  const latest = useRef(opts);
  latest.current = opts;
  const running = useRef<FolderMove | undefined>(undefined);
  const alive = useRef(true);
  const abort = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      abort.current?.abort();
    };
  }, []);

  /**
   * Starts moving `from` to `to`. Resolves with what to tell the user when it couldn't start
   * (the dialog shows it); once started it runs on, and `onDone` / `onFailed` follow.
   */
  async function start(from: string, to: string): Promise<string | undefined> {
    const { vaultId, engine, offline } = latest.current;
    if (!vaultId || !engine) return t('workspace.folderMove.notReady');
    if (offline) return offlineFolderMoveText();
    if (running.current) return folderMoveErrorText(new ApiError(409, 'job_running'), to);
    const move: FolderMove = { vaultId, from, to };
    running.current = move;
    let job: Job;
    try {
      await latest.current.beforeMove?.();
      job = await startFolderMove(api, vaultId, from, to, () => engine.flush(vaultId));
    } catch (e) {
      running.current = undefined;
      return folderMoveErrorText(e, to);
    }
    const ctl = new AbortController();
    abort.current = ctl;
    setMoving(move);
    void follow(engine, move, job, ctl);
    return undefined;
  }

  async function follow(
    engine: FolderMoveEngine,
    move: FolderMove,
    job: Job,
    ctl: AbortController,
  ) {
    try {
      const done = await followFolderMove(api, move.vaultId, job, { signal: ctl.signal });
      if (done.status === 'done') {
        await engine.folderMoved(move.vaultId, move.from, move.to);
        if (alive.current) latest.current.onDone(move, done);
      } else {
        // Part of it may have moved: show the vault as it is now.
        void engine.sync().catch(() => {});
        if (alive.current) {
          latest.current.onFailed(folderMoveErrorText(done, move.to), { ...move, retry: true });
        }
      }
    } catch (e) {
      if (!ctl.signal.aborted && alive.current) {
        void engine.sync().catch(() => {});
        latest.current.onFailed(
          isNetworkError(e) ? lostTouchText() : folderMoveErrorText(e, move.to),
          {
            ...move,
            retry: false,
          },
        );
      }
    } finally {
      running.current = undefined;
      if (alive.current) setMoving(undefined);
    }
  }

  return { moving, start };
}
