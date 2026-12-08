import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { type ManifestOptions, VitePWA } from 'vite-plugin-pwa';

export const manifest: Partial<ManifestOptions> = {
  name: 'Notes',
  short_name: 'Notes',
  description: 'Markdown notes with links, tags and version history.',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  theme_color: '#1f5d77',
  background_color: '#f5f6f2',
  icons: [
    { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml' },
    { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' },
    { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png' },
    {
      src: 'maskable-512x512.png',
      sizes: '512x512',
      type: 'image/png',
      purpose: 'maskable',
    },
  ],
  // M9: "Share to Notes" from other apps (Android) opens /share, which saves an Inbox note.
  share_target: {
    action: '/share',
    method: 'GET',
    params: { title: 'title', text: 'text', url: 'url' },
  },
};

/**
 * The OAuth callback and the API must always hit the network. /share (share target) and
 * /p/<token> (public notes) are app routes, so they stay with the SPA fallback.
 */
export const navigateFallbackDenylist = [/^\/api\//, /^\/callback/];

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: 'script-defer',
      includeAssets: ['favicon.svg', 'apple-touch-icon.png'],
      manifest,
      workbox: {
        // App shell only: the entry chunk and CSS in assets/ and the latin font files; the
        // manifest icons and includeAssets are added by the plugin.
        // Lazily loaded chunks (code-block languages) live in assets/c/ and aren't precached.
        globPatterns: ['index.html', 'assets/*.{js,css}', 'assets/*latin-opsz*.woff2'],
        globIgnores: ['**/*latin-ext*'],
        navigateFallback: '/index.html',
        navigateFallbackDenylist,
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.pathname.startsWith('/api/'),
            handler: 'NetworkOnly',
          },
        ],
      },
    }),
  ],
  build: {
    rollupOptions: {
      output: { chunkFileNames: 'assets/c/[name]-[hash].js' },
    },
  },
  server: {
    port: 5173,
    strictPort: true, // the Cognito callback URL is pinned to :5173
    proxy: { '/api': { target: 'https://dev.notes.magj.dev', changeOrigin: true } },
  },
});
