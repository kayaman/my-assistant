import { BRAND } from '@notes/core';
import { appleSignInEnabled, type IdentityProvider } from './auth';
import { BrandMark } from './ui/BrandMark';

export type GateView = 'loading' | 'signedOut' | 'deleted' | { error: string };

/** Everything before the workspace: loading, sign-in, "account deleted" and fatal errors. */
export function Gate({
  view,
  apple = appleSignInEnabled(),
  onSignIn,
  onSignOut,
}: {
  view: GateView;
  /** Show "Sign in with Apple"; defaults to VITE_APPLE_ENABLED=1. */
  apple?: boolean;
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
        {view === 'signedOut' && (
          <>
            <p className="gate-text">
              Your prompts, ready to fill in and send to Claude, with their files and notes, on
              every device.
            </p>
            {signInButtons}
          </>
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
