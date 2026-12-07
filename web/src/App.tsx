import type { Me } from '@notes/core';
import type { User } from 'oidc-client-ts';
import { useEffect, useState } from 'react';
import { ApiError, api } from './api';
import { signOut, userManager } from './auth';
import { Workspace } from './workspace/Workspace';

type State =
  | { kind: 'loading' }
  | { kind: 'signedOut' }
  | { kind: 'signedIn'; me: Me }
  | { kind: 'error'; message: string };

async function load(mock: boolean): Promise<State> {
  if (mock) return { kind: 'signedIn', me: await api.me() };
  const um = userManager();
  if (location.pathname === '/callback') {
    await um.signinRedirectCallback();
    history.replaceState(null, '', '/');
  }
  const user: User | null = await um.getUser();
  if (!user || user.expired) return { kind: 'signedOut' };
  try {
    return { kind: 'signedIn', me: await api.me() };
  } catch (e) {
    if (e instanceof ApiError) return { kind: 'error', message: `GET /api/me → ${e.status}` };
    throw e;
  }
}

// The OAuth code can be redeemed only once; StrictMode runs effects twice in dev.
let pending: Promise<State> | undefined;
const loadOnce = (mock: boolean) => {
  pending ??= load(mock);
  return pending;
};

export function App({ mock = false }: { mock?: boolean }) {
  const [state, setState] = useState<State>({ kind: 'loading' });

  useEffect(() => {
    loadOnce(mock)
      .then(setState)
      .catch((e: unknown) => setState({ kind: 'error', message: String(e) }));
  }, [mock]);

  if (state.kind === 'signedIn') {
    return (
      <Workspace me={state.me} onSignOut={() => (mock ? location.assign('/') : void signOut())} />
    );
  }

  return (
    <main className="gate">
      <div className="gate-card">
        <p className="gate-mark" aria-hidden="true">
          [[ ]]
        </p>
        <h1>Notes</h1>
        {state.kind === 'loading' && (
          <p className="gate-text" aria-busy="true">
            Opening your vaults…
          </p>
        )}
        {state.kind === 'signedOut' && (
          <>
            <p className="gate-text">Your Markdown notes, linked and in sync across devices.</p>
            <button
              type="button"
              className="btn btn-primary btn-large"
              onClick={() => userManager().signinRedirect()}
            >
              Sign in with Google
            </button>
          </>
        )}
        {state.kind === 'error' && (
          <>
            <p className="gate-text" role="alert">
              {state.message}
            </p>
            <button type="button" className="btn" onClick={() => signOut()}>
              Sign out
            </button>
          </>
        )}
      </div>
    </main>
  );
}
