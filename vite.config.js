import { defineConfig } from 'vite';

const base = process.env.VITE_BASE_PATH || '/';
const normalizedBase = base.endsWith('/') ? base : `${base}/`;

function withTrailingSlash(value) {
  const suffixAt = value.search(/[?#]/);
  const pathname = suffixAt === -1 ? value : value.slice(0, suffixAt);
  const suffix = suffixAt === -1 ? '' : value.slice(suffixAt);
  return `${pathname.endsWith('/') ? pathname : `${pathname}/`}${suffix}`;
}

function sameOriginPath(value) {
  const pathname = value.startsWith('/') ? value : `/${value.replace(/^\.\//, '')}`;
  // Do not duplicate a base path when an override already includes it.
  const baseWithoutSlash = normalizedBase.slice(0, -1);
  if (normalizedBase === '/' || pathname === baseWithoutSlash || pathname.startsWith(normalizedBase)) return pathname;
  return `${normalizedBase}${pathname.replace(/^\/+/, '')}`;
}

function normalizePyodideIndexURL(value) {
  if (!value) return '';
  const isAbsolute = /^[a-z][a-z\d+.-]*:/i.test(value) || value.startsWith('//');
  if (!isAbsolute) return withTrailingSlash(sameOriginPath(value));
  let url;
  try {
    url = new URL(value, 'https://relative.invalid');
  } catch {
    return value;
  }
  const localHost = ['localhost', '127.0.0.1', '[::1]', '::1', '0.0.0.0'].includes(url.hostname);
  if (!localHost) return value;
  // Never embed a developer's loopback address in a production bundle.
  // The browser resolves this path against the actual page/preview origin.
  return `${withTrailingSlash(sameOriginPath(url.pathname))}${url.search}${url.hash}`;
}

export default defineConfig({
  base: normalizedBase,
  define: {
    'import.meta.env.VITE_PYODIDE_INDEX_URL': JSON.stringify(
      normalizePyodideIndexURL(process.env.VITE_PYODIDE_INDEX_URL || ''),
    ),
  },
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
