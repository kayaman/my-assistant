import { BRAND } from '@notes/core';
import { appleSignInEnabled, type IdentityProvider } from './auth';
import { Landing } from './Landing';
import { BrandMark } from './ui/BrandMark';
import type { McpConfig } from './workspace/ConnectClaude';

export type GateView = 'loading' | 'signedOut' | 'deleted' | { error: string };

/** Everything before the workspace: loading, sign-in, "account deleted" and fatal errors. */
export function Gate({
  view,
  apple = appleSignInEnabled(),
  mcp,
  onSignIn,
  onSignOut,
}: {
  view: GateView;
  /** Show "Sign in with Apple"; defaults to VITE_APPLE_ENABLED=1. */
  apple?: boolean;
  /** This deployment's MCP values for the landing page's Connect AI section. */
  mcp?: McpConfig;
  onSignIn: (provider: IdentityProvider) => void;
  onSignOut: () => void;
}) {
  const signInButtons = (
    <div className="gate-actions">
      <button
        type="button"
        className="btn btn-primary btn-large"
        onClick={() => onSignIn('Google')}
      >
        Sign in with Google
      </button>
      {apple && (
        <button type="button" className="btn btn-large" onClick={() => onSignIn('SignInWithApple')}>
          Sign in with Apple
        </button>
      )}
    </div>
  );

  // Signed out is the landing page: sign-in plus every usage instruction, on one scroll.
  if (view === 'signedOut') return <Landing apple={apple} mcp={mcp} onSignIn={onSignIn} />;

  return (
    <main className="gate">
      <div className="gate-card">
        <p className="gate-mark" aria-hidden="true">
          <BrandMark size={44} />
        </p>
        <h1>{BRAND}</h1>
        {view === 'loading' && (
          <p className="gate-text" aria-busy="true">
            Opening your libraries…
          </p>
        )}
        {view === 'deleted' && (
          <>
            <p className="gate-text" role="status">
              Your account was deleted.
            </p>
            <p className="gate-note">
              The libraries you owned are being removed. Signing in again starts a new, empty
              account.
            </p>
            {signInButtons}
          </>
        )}
        {typeof view === 'object' && (
          <>
            <p className="gate-text" role="alert">
              {view.error}
            </p>
            <button type="button" className="btn" onClick={onSignOut}>
              Sign out
            </button>
          </>
        )}
      </div>
    </main>
  );
}
