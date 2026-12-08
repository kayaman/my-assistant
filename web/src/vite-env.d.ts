/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />
interface ImportMetaEnv {
  readonly VITE_POOL_ID: string;
  readonly VITE_CLIENT_ID: string;
  readonly VITE_AUTH_DOMAIN: string;
  /** '1' serves the API from an in-memory mock and skips sign-in (dev only). */
  readonly VITE_MOCK_API?: string;
  /** '1' adds a "Sign in with Apple" button (Cognito IdP SignInWithApple). Unset: Google only. */
  readonly VITE_APPLE_ENABLED?: string;
}
