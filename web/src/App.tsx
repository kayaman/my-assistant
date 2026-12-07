import type { User } from 'oidc-client-ts';
import { useEffect, useState } from 'react';
import { apiFetch, signOut, userManager } from './auth';

type Me = {
  user: { id: string; email: string; name: string };
  vaults: { id: string; name: string; role: 'owner' | 'editor' | 'viewer' }[];
};

type State =
  | { kind: 'loading' }
  | { kind: 'signedOut' }
  | { kind: 'signedIn'; me: Me }
  | { kind: 'error'; message: string };

async function load(): Promise<State> {
  const um = userManager();
  if (location.pathname === '/callback') {
    await um.signinRedirectCallback();
    history.replaceState(null, '', '/');
  }
  const user: User | null = await um.getUser();
  if (!user || user.expired) return { kind: 'signedOut' };
  const res = await apiFetch('/api/me');
  if (!res.ok) return { kind: 'error', message: `GET /api/me → ${res.status}` };
  return { kind: 'signedIn', me: await res.json() };
}

// The OAuth code can be redeemed only once; StrictMode runs effects twice in dev.
let pending: Promise<State> | undefined;
const loadOnce = () => {
  pending ??= load();
  return pending;
};

export function App() {
  const [state, setState] = useState<State>({ kind: 'loading' });

  useEffect(() => {
    loadOnce()
      .then(setState)
      .catch((e: unknown) => setState({ kind: 'error', message: String(e) }));
  }, []);

  return (
    <main
      style={{ fontFamily: 'system-ui', maxWidth: 560, margin: '4rem auto', padding: '0 1rem' }}
    >
      <h1>Notes</h1>
      {state.kind === 'loading' && <p>Loading…</p>}
      {state.kind === 'signedOut' && (
        <button type="button" onClick={() => userManager().signinRedirect()}>
          Sign in with Google
        </button>
      )}
      {state.kind === 'error' && <p role="alert">{state.message}</p>}
      {state.kind === 'signedIn' && (
        <>
          <p>
            Signed in as <strong>{state.me.user.name}</strong> ({state.me.user.email})
          </p>
          <h2>Vaults</h2>
          <ul>
            {state.me.vaults.map((v) => (
              <li key={v.id}>
                {v.name} <small>({v.role})</small>
              </li>
            ))}
          </ul>
          <button type="button" onClick={() => signOut()}>
            Sign out
          </button>
        </>
      )}
    </main>
  );
}
