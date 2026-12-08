import type { Me } from '@notes/core';
import { useQueryClient } from '@tanstack/react-query';
import type { User } from 'oidc-client-ts';
import { useEffect, useState } from 'react';
import { clearDeletedNotice, endDeletedSession, onAccountDeleted, wasDeleted } from './account';
import { clearDeletedOnDevice, deletedOnDevice, onDeletedOnOtherTab } from './accountEvents';
import { AccountDeletedError, ApiError, api } from './api';
import { signIn, signOut, signOutLocally, userManager } from './auth';
import { Gate } from './Gate';
import { Workspace } from './workspace/Workspace';

type State =
  | { kind: 'loading' }
  | { kind: 'signedOut' }
  /** The account was deleted, here or on another device; the session has been ended. */
  | { kind: 'deleted' }
  | { kind: 'signedIn'; me: Me }
  | { kind: 'error'; message: string };

const session = () => globalThis.sessionStorage;
function local(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

async function me(): Promise<State> {
  try {
    return { kind: 'signedIn', me: await api.me() };
  } catch (e) {
    if (e instanceof AccountDeletedError) return { kind: 'deleted' };
    if (e instanceof ApiError) return { kind: 'error', message: `GET /api/me → ${e.status}` };
    throw e;
  }
}

async function load(mock: boolean): Promise<State> {
  // Deleted in some tab of this browser: stay on the gate until the user clicks "Sign in".
  if (deletedOnDevice()) return { kind: 'deleted' };
  if (mock) return me();
  const um = userManager();
  if (location.pathname === '/callback') {
    await um.signinRedirectCallback();
    history.replaceState(null, '', '/');
    clearDeletedNotice(session());
  }
  const user: User | null = await um.getUser();
  if (!user || user.expired) return { kind: wasDeleted(session()) ? 'deleted' : 'signedOut' };
  return me();
}

// The OAuth code can be redeemed only once; StrictMode runs effects twice in dev.
let pending: Promise<State> | undefined;
const loadOnce = (mock: boolean) => {
  pending ??= load(mock);
  return pending;
};

export function App({ mock = false }: { mock?: boolean }) {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const qc = useQueryClient();

  // Registered before loading starts: GET /api/me itself can answer 401 account_deleted.
  useEffect(() => onAccountDeleted(() => setState({ kind: 'deleted' })), []);
  // Another tab deleted the account (or got 401 account_deleted): switch at once.
  useEffect(() => onDeletedOnOtherTab(() => setState({ kind: 'deleted' })), []);

  useEffect(() => {
    loadOnce(mock)
      .then((s) => setState((cur) => (cur.kind === 'deleted' ? cur : s)))
      .catch((e: unknown) => setState({ kind: 'error', message: String(e) }));
  }, [mock]);

  // Runs after the workspace has unmounted, so nothing writes a draft or refetches afterwards.
  const deleted = state.kind === 'deleted';
  useEffect(() => {
    if (!deleted) return;
    endDeletedSession({
      local: local(),
      session: session(),
      clearQueries: () => qc.clear(),
      // The mock has no tokens; a reload restores its data.
      signOutLocally: mock ? async () => {} : signOutLocally,
    }).catch((e: unknown) => console.error('ending the deleted session failed', e));
  }, [deleted, mock, qc]);

  if (state.kind === 'signedIn') {
    return (
      <Workspace me={state.me} onSignOut={() => (mock ? location.assign('/') : void signOut())} />
    );
  }

  return (
    <Gate
      view={state.kind === 'error' ? { error: state.message } : state.kind}
      onSignIn={(provider) => {
        clearDeletedNotice(session());
        if (mock) {
          clearDeletedOnDevice();
          location.assign('/');
        } else void signIn(provider);
      }}
      onSignOut={() => void signOut()}
    />
  );
}
