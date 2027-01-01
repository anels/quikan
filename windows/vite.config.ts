import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  clearScreen: false,
  server: {
    port: 5173,
    strictPort: true,
    // The renderer CSS and fonts are read from the shared Web folder above this root.
    fs: { allow: [fileURLToPath(new URL('../shared/Web', import.meta.url))] },
    watch: { ignored: ['**/src-tauri/**'] },
  },
  build: { target: 'chrome120', chunkSizeWarningLimit: 1500 },
  // Each file loads the whole app first, which takes long on a busy machine.
  test: { testTimeout: 30_000, hookTimeout: 30_000 },
});
