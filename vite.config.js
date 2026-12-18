import { defineConfig } from 'vite';

const base = process.env.VITE_BASE_PATH || '/';

export default defineConfig({
  base: base.endsWith('/') ? base : `${base}/`,
  server: {
    // Arena proxies local previews through a generated HTTPS hostname.
    allowedHosts: true,
  },
  // The WASM library creates its own module worker. Pre-bundling that worker
  // breaks the relative worker URL, so leave the package to Vite's native pipeline.
  optimizeDeps: {
    exclude: ['@project516/yt-dlp-wasm'],
  },
  worker: {
    format: 'es',
  },
  build: {
    // Keep the wheel's version in its filename: micropip reads it from there.
    rollupOptions: {
      output: {
        assetFileNames: ({ names }) =>
          names[0]?.endsWith('.whl') ? 'assets/[name][extname]' : 'assets/[name]-[hash][extname]',
      },
    },
  },
});
