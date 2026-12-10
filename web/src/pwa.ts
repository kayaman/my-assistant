/**
 * The installed-app side of the PWA: offering "Install app" and telling the user when a new
 * version is ready.
 *
 * - Install: browsers that can install (Chrome, Edge, Samsung Internet; Android and desktop)
 *   fire `beforeinstallprompt` once they consider the site installable. We keep that event
 *   (which also hides the browser's own mini-infobar) and replay it from the app's own
 *   "Install app" action. iPhone and iPad have no such event: there the app explains Add to
 *   Home Screen instead.
 * - Update: the service worker is registered with `registerType: 'prompt'`. A new version
 *   waits until the user chooses to reload, so a reload never interrupts typing.
 */
import { useSyncExternalStore } from 'react';

export type InstallState = 'installed' | 'available' | 'ios' | 'unavailable';

export function installState(e: {
  /** Running as the installed app (display-mode standalone, or iOS navigator.standalone). */
  standalone: boolean;
  /** The browser handed over an install prompt that hasn't been used yet. */
  canPrompt: boolean;
  /** Installed during this visit (prompt accepted, or `appinstalled`). */
  installed: boolean;
  userAgent: string;
}): InstallState {
  if (e.standalone || e.installed) return 'installed';
  if (e.canPrompt) return 'available';
  if (/iPhone|iPad|iPod/.test(e.userAgent)) return 'ios';
  return 'unavailable';
}

type PromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
};

export type PwaSnapshot = { install: InstallState; updateReady: boolean };

export type Pwa = {
  get: () => PwaSnapshot;
  subscribe: (fn: () => void) => () => void;
  /** Show the browser's install prompt; true when the user accepted. */
  install: () => Promise<boolean>;
  /** The service worker has a new version waiting; `apply` activates it and reloads. */
  updateFound: (apply: () => Promise<void>) => void;
  applyUpdate: () => Promise<void>;
  dispose: () => void;
};

export function createPwa(win: Window, opts: { standalone?: () => boolean } = {}): Pwa {
  const standalone =
    opts.standalone ??
    (() =>
      win.matchMedia?.('(display-mode: standalone)').matches === true ||
      (win.navigator as Navigator & { standalone?: boolean }).standalone === true);
  let prompt: PromptEvent | undefined;
  let installed = false;
  let apply: (() => Promise<void>) | undefined;
  let snap: PwaSnapshot = { install: 'unavailable', updateReady: false };
  const subs = new Set<() => void>();

  const refresh = () => {
    const next: PwaSnapshot = {
      install: installState({
        standalone: standalone(),
        canPrompt: !!prompt,
        installed,
        userAgent: win.navigator.userAgent,
      }),
      updateReady: !!apply,
    };
    if (next.install === snap.install && next.updateReady === snap.updateReady) return;
    snap = next;
    for (const fn of subs) fn();
  };

  const onPrompt = (e: Event) => {
    e.preventDefault();
    prompt = e as PromptEvent;
    refresh();
  };
  const onInstalled = () => {
    installed = true;
    prompt = undefined;
    refresh();
  };
  win.addEventListener('beforeinstallprompt', onPrompt);
  win.addEventListener('appinstalled', onInstalled);
  refresh();

  return {
    get: () => snap,
    subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    async install() {
      const p = prompt;
      if (!p) return false;
      // A prompt can be shown once; whatever the answer, it is used up.
      prompt = undefined;
      await p.prompt();
      const { outcome } = await p.userChoice;
      if (outcome === 'accepted') installed = true;
      refresh();
      return outcome === 'accepted';
    },
    updateFound(fn) {
      apply = fn;
      refresh();
    },
    async applyUpdate() {
      await apply?.();
    },
    dispose() {
      win.removeEventListener('beforeinstallprompt', onPrompt);
      win.removeEventListener('appinstalled', onInstalled);
      subs.clear();
    },
  };
}

/** The app's one instance; created by main.tsx before the first render. */
let instance: Pwa | undefined;

export function startPwa(win: Window = window): Pwa {
  instance ??= createPwa(win);
  return instance;
}

const idle: PwaSnapshot = { install: 'unavailable', updateReady: false };
const noop = () => () => {};

export function usePwa(): PwaSnapshot & {
  promptInstall: Pwa['install'];
  applyUpdate: Pwa['applyUpdate'];
} {
  const pwa = instance;
  const snap = useSyncExternalStore(
    pwa ? pwa.subscribe : noop,
    pwa ? pwa.get : () => idle,
    () => idle,
  );
  return {
    ...snap,
    promptInstall: pwa ? pwa.install : async () => false,
    applyUpdate: pwa ? pwa.applyUpdate : async () => {},
  };
}
