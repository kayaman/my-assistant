import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true, // the Cognito callback URL is pinned to :5173
    proxy: { '/api': { target: 'https://dev.notes.magj.dev', changeOrigin: true } },
  },
});
