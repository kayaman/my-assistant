// The faces. Each @font-face is split by unicode-range and fetched only when a page uses it.
// Bricolage Grotesque: titles (weight + optical size). Source Serif 4: reading text (weight + optical size).
// (Fraunces stays a dependency: printed and downloaded notes still set their titles in it.)
// Inter: the interface (weight only; UI sizes are small, so the optical-size file isn't worth its bytes).
// JetBrains Mono: code and {{arguments}}.
import '@fontsource-variable/bricolage-grotesque/opsz.css';
import '@fontsource-variable/source-serif-4/opsz.css';
import '@fontsource-variable/source-serif-4/opsz-italic.css';
import '@fontsource-variable/inter/wght.css';
import '@fontsource-variable/inter/wght-italic.css';
import '@fontsource-variable/jetbrains-mono/wght.css';
import './styles/app.css';
import './styles/editor.css';
import './styles/power.css';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { setApiFetcher } from './api';
import { applyStoredLocale } from './i18n';
import { startPwa } from './pwa';
import { applyStoredTheme } from './theme';

applyStoredTheme();
applyStoredLocale();

// Listen for the browser's install prompt before anything renders: it can fire early.
const pwa = startPwa();
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  void import('virtual:pwa-register').then(({ registerSW }) => {
    const updateSW = registerSW({
      onNeedRefresh: () => pwa.updateFound(() => updateSW(true)),
      // An installed app can stay open for days: look for a new version every hour.
      onRegisteredSW: (_url, reg) => {
        if (reg) setInterval(() => void reg.update(), 60 * 60 * 1000);
      },
    });
  });
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 15_000, refetchOnWindowFocus: true, retry: 1 },
  },
});

async function boot() {
  const root = document.getElementById('root');
  if (!root) throw new Error('#root missing');
  let mock = false;
  // Dev-only: DEV is false in production builds, so the import is dropped even when
  // VITE_MOCK_API=1 leaks into a build environment.
  if (import.meta.env.DEV && import.meta.env.VITE_MOCK_API === '1') {
    const m = await import('./mock/server');
    setApiFetcher(m.mockFetch);
    m.installMockPanel();
    mock = true;
  }
  createRoot(root).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <App mock={mock} />
      </QueryClientProvider>
    </StrictMode>,
  );
}

void boot();
