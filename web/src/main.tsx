// Archivo, both axes (weight 100-900, width 62-125%): the one face of the look.
import '@fontsource-variable/archivo/standard.css';
import '@fontsource-variable/archivo/standard-italic.css';
import './styles/app.css';
import './styles/editor.css';
import './styles/power.css';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { setApiFetcher } from './api';
import { startPwa } from './pwa';
import { applyStoredTheme } from './theme';

applyStoredTheme();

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
