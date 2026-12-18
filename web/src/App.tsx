import type { Me } from '@notes/core';
import { useQueryClient } from '@tanstack/react-query';
import type { User } from 'oidc-client-ts';
import { useEffect, useState } from 'react';
import { clearDeletedNotice, endDeletedSession, onAccountDeleted, wasDeleted } from './account';
import { clearDeletedOnDevice, deletedOnDevice, onDeletedOnOtherTab } from './accountEvents';
import { AccountDeletedError, ApiError, api } from './api';
import {
  appleSignInEnabled,
  currentUser,
  signIn,
  signOut,
  signOutLocally,
  userManager,
} from './auth';
import { Gate } from './Gate';
import { Landing } from './Landing';
import { browserOffline, isNetworkError } from './offline/net';
import { loadMe, wipeUserOffline } from './offline/session';
import { PublicPage } from './public/PublicPage';
import { isLandingPath, publicTokenOf } from './route';
import { rememberShareReturn, takeShareReturn } from './share';
import { mcpConfig } from './workspace/ConnectClaude';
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

/** `account` keys the cached /api/me (M10) that lets the app start offline. */
async function me(account: string): Promise<State> {
  try {
    return { kind: 'signedIn', me: (await loadMe({ account, fetchMe: api.me })).me };
  } catch (e) {
    if (e instanceof AccountDeletedError) return { kind: 'deleted' };
    if (e instanceof ApiError) return { kind: 'error', message: `GET /api/me → ${e.status}` };
    if (isNetworkError(e)) {
      return {
        kind: 'error',
        message: 'You’re offline, and this device has no copy of your notes yet.',
      };
    }
    throw e;
  }
}

async function load(mock: boolean): Promise<State> {
  // Deleted in some tab of this browser: stay on the gate until the user clicks "Sign in".
  if (deletedOnDevice()) return { kind: 'deleted' };
  if (mock) return me('mock');
  const um = userManager();
  if (location.pathname === '/callback') {
    await um.signinRedirectCallback();
    // M9: a share that arrived while signed out continues after sign-in.
    history.replaceState(null, '', takeShareReturn(session()) ?? '/');
    clearDeletedNotice(session());
  }
  // An expired access token is renewed with the refresh token before deciding anything.
  const user: User | null = await currentUser();
  // Offline, an expired session still opens the local copy; it renews once back online.
  if (!user || (user.expired && !browserOffline())) {
    rememberShareReturn(session(), location.pathname, location.search);
    return { kind: wasDeleted(session()) ? 'deleted' : 'signedOut' };
  }
  return me(user.profile.sub);
}

// The OAuth code can be redeemed only once; StrictMode runs effects twice in dev.
let pending: Promise<State> | undefined;
const loadOnce = (mock: boolean) => {
  pending ??= load(mock);
  return pending;
};

/**
 * M9: /p/<token> is a public note page. It is decided here, before SignedInApp mounts, so no
 * auth or userManager code runs for it (no OIDC callback handling, no token, no redirect).
 */
export function App({ mock = false, pathname }: { mock?: boolean; pathname?: string }) {
  const path = pathname ?? globalThis.location?.pathname ?? '/';
  const token = publicTokenOf(path);
  if (token) return <PublicPage token={token} />;
  // /landing: the public usage instructions, for signed-out and signed-in readers alike.
  if (isLandingPath(path)) return <LandingRoute mock={mock} />;
  return <SignedInApp mock={mock} />;
}

/**
 * /landing for everyone. A browser that already holds a session (read from storage, no network)
 * gets "Open Assistant" in place of the sign-in buttons.
 */
function LandingRoute({ mock }: { mock: boolean }) {
  const [signedIn, setSignedIn] = useState(mock);
  useEffect(() => {
    if (mock) return;
    let live = true;
    currentUser()
      .then((u) => {
        if (live) setSignedIn(!!u && !u.expired && !deletedOnDevice());
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [mock]);
  return (
    <Landing
      apple={appleSignInEnabled()}
      mcp={mcpConfig(import.meta.env)}
      signedIn={signedIn}
      onSignIn={(provider) => {
        if (mock) location.assign('/');
        else void signIn(provider);
      }}
    />
  );
}

function SignedInApp({ mock }: { mock: boolean }) {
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
      <Workspace
        me={state.me}
        onSignOut={() =>
          mock
            ? void wipeUserOffline({ userId: state.me.user.id, account: 'mock' }).then(() =>
                location.assign('/'),
              )
            : void signOut({ userId: state.me.user.id })
        }
      />
    );
  }

  return (
    <Gate
      view={state.kind === 'error' ? { error: state.message } : state.kind}
      mcp={mcpConfig(import.meta.env)}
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
