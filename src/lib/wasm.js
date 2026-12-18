let activeEntry;

const configuredPyodideIndexURL = import.meta.env.VITE_PYODIDE_INDEX_URL || '';

function resolvePyodideIndexURL(value) {
  // A build-time loopback override is useful for local fixtures, but it must
  // not leak into a deployed preview. Keep explicit remote CDNs intact and
  // move only loopback/unspecified-address overrides to the page's origin.
  const url = new URL(value, window.location.href);
  const localHost = ['localhost', '127.0.0.1', '[::1]', '::1', '0.0.0.0'].includes(url.hostname);
  if (localHost && url.origin !== window.location.origin) {
    url.protocol = window.location.protocol;
    url.host = window.location.host;
  }
  return withTrailingSlash(url.href);
}

function withTrailingSlash(value) {
  const suffixAt = value.search(/[?#]/);
  const pathname = suffixAt === -1 ? value : value.slice(0, suffixAt);
  const suffix = suffixAt === -1 ? '' : value.slice(suffixAt);
  return `${pathname.endsWith('/') ? pathname : `${pathname}/`}${suffix}`;
}

function initializationError(error) {
  const message = error instanceof Error ? error.message : String(error);
  if (!/failed to fetch|failed to fetch dynamically imported module|networkerror|err_connection|err_internet_disconnected/i.test(message)) {
    return error;
  }
  const friendly = new Error('Runtime Pyodide tidak dapat dimuat dari CDN resmi atau PyPI. Periksa koneksi internet, atau gunakan mode Lokal · Python.');
  friendly.cause = error;
  return friendly;
}

export function hasJspi() {
  return typeof WebAssembly.Suspending === 'function' && typeof WebAssembly.promising === 'function';
}

function runtimeUrl(pathname) {
  const base = import.meta.env.BASE_URL || '/';
  const prefix = base.endsWith('/') ? base : `${base}/`;
  return new URL(`${prefix}${pathname.replace(/^\/+/, '')}`, window.location.origin).href;
}

export function closeWasmSession(expectedSession) {
  if (!activeEntry) return;
  // A cancelled/older request must not terminate a newer session created by
  // a settings change or another download.
  if (expectedSession && activeEntry.session !== expectedSession) return;
  activeEntry.session?.terminate();
  activeEntry = undefined;
}

export async function getWasmSession({ proxyUrl = '', proxyKey = '', onLog } = {}) {
  const key = JSON.stringify({ proxyUrl, proxyKey });
  if (activeEntry?.key === key) return activeEntry.promise;
  closeWasmSession();

  const entry = { key, session: undefined, promise: undefined };
  entry.promise = (async () => {
    const { createYtDlp } = await import('@project516/yt-dlp-wasm');
    const manifestResponse = await fetch(runtimeUrl('/runtime/yt-dlp/manifest.json'));
    if (!manifestResponse.ok) throw new Error('Aset yt-dlp WASM tidak ditemukan. Jalankan npm run vendor.');
    const manifest = await manifestResponse.json();
    const session = await createYtDlp({
      // By default the upstream package loads Pyodide core and locked packages
      // from its official CDN. A custom URL must point to a complete Pyodide
      // distribution, including micropip and the native package wheels.
      ...(configuredPyodideIndexURL
        ? { pyodideIndexURL: resolvePyodideIndexURL(configuredPyodideIndexURL) }
        : {}),
      wheelURL: runtimeUrl(`/runtime/yt-dlp/${manifest.wheel}`),
      ffmpegCoreURL: runtimeUrl('/runtime/ffmpeg/'),
      ...(proxyUrl ? { corsProxy: proxyUrl, ...(proxyKey ? { corsProxyKey: proxyKey } : {}) } : {}),
      onLog,
    });
    if (activeEntry !== entry) {
      session.terminate();
      throw new Error('Sesi WASM diganti sebelum selesai dimuat.');
    }
    entry.session = session;
    return session;
  })().catch((error) => {
    if (activeEntry === entry) activeEntry = undefined;
    throw initializationError(error);
  });
  activeEntry = entry;
  return entry.promise;
}
