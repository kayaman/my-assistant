import '@fontsource-variable/figtree/wght.css';
import '@fontsource-variable/figtree/wght-italic.css';
import '@fontsource-variable/bricolage-grotesque/wght.css';
import './styles/app.css';
import './styles/editor.css';
import './styles/power.css';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { setApiFetcher } from './api';
import { applyStoredTheme } from './theme';

applyStoredTheme();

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
