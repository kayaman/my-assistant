import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { type ManifestOptions, VitePWA, type VitePWAOptions } from 'vite-plugin-pwa';

export const manifest: Partial<ManifestOptions> = {
  // A stable identity for the installed app, whatever start_url becomes.
  id: '/',
  name: 'My Assistant',
  short_name: 'My Assistant',
  description: 'Your reusable prompts, with their files, ready to fill in and send to Claude.',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  // The sheet (light --bg); the page sets theme-color per scheme.
  theme_color: '#F7F8FC',
  background_color: '#F7F8FC',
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
  // M9: "Share to My Assistant" from other apps (Android) opens /share, which saves an Inbox note.
  // M9 + share files: Android shares text, links and files as a multipart POST. The site is
  // static, so public/share-target-sw.js (imported into the service worker) takes it in.
  share_target: {
    action: '/share',
    method: 'POST',
    enctype: 'multipart/form-data',
    params: {
      title: 'title',
      text: 'text',
      url: 'url',
      files: [
        { name: 'files', accept: ['image/*', 'video/*', 'audio/*', 'text/*', 'application/*'] },
      ],
    },
  },
};

/**
 * The OAuth callback and the API must always hit the network, as must the MCP server for Claude
 * and its OAuth metadata. /share (share target) and /p/<token> (public notes) are app routes, so
 * they stay with the SPA fallback.
 */
export const navigateFallbackDenylist = [
  /^\/api\//,
  /^\/callback/,
  /^\/mcp([/?]|$)/,
  /^\/\.well-known\//,
];

type RuntimeCaching = NonNullable<NonNullable<VitePWAOptions['workbox']>['runtimeCaching']>;

/**
 * The API is network-only: offline reads come from the app's own IndexedDB copy (M10), never
 * from a stale HTTP cache. Lazily loaded chunks (code-block languages) aren't precached, so
 * keep each one once fetched: a note opened offline can still highlight its code.
 */
/** Run before Workbox's routes: takes in shared files (POST /share). */
export const workboxImportScripts = ['share-target-sw.js'];

export const runtimeCaching: RuntimeCaching = [
  {
    urlPattern: ({ url }) => url.pathname.startsWith('/api/'),
    handler: 'NetworkOnly',
  },
  {
    urlPattern: ({ url }) => url.pathname.startsWith('/assets/c/'),
    handler: 'CacheFirst',
    options: {
      cacheName: 'lazy-chunks',
      expiration: { maxEntries: 200 },
    },
  },
];

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      // A new version waits until the user reloads into it (src/pwa.ts shows "Reload"), so an
      // update never restarts the app mid-sentence. main.tsx registers the service worker.
      registerType: 'prompt',
      injectRegister: false,
      includeAssets: ['favicon.svg', 'apple-touch-icon.png'],
      manifest,
      workbox: {
        importScripts: workboxImportScripts,
        // App shell only: the entry chunk and CSS in assets/ and the latin font files (each face upright and italic); the
        // manifest icons and includeAssets are added by the plugin.
        // Lazily loaded chunks (code-block languages) live in assets/c/ and aren't precached.
        globPatterns: ['index.html', 'assets/*.{js,css}', 'assets/*-latin-{opsz,wght}-*.woff2'],
        globIgnores: ['**/*latin-ext*'],
        navigateFallback: '/index.html',
        navigateFallbackDenylist,
        runtimeCaching,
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
    proxy: { '/api': { target: 'https://dev.assistant-mcp.com', changeOrigin: true } },
  },
});
