import { defineConfig } from 'vitest/config';

// Synthesizing the stack (esbuild bundles every Lambda) takes seconds, more under load.
export default defineConfig({ test: { testTimeout: 60_000, hookTimeout: 120_000 } });
