let activeEntry;

export function hasJspi() {
  return typeof WebAssembly.Suspending === 'function' && typeof WebAssembly.promising === 'function';
}

function runtimeUrl(pathname) {
  const base = import.meta.env.BASE_URL || '/';
  const prefix = base.endsWith('/') ? base : `${base}/`;
  return new URL(`${prefix}${pathname.replace(/^\/+/, '')}`, window.location.origin).href;
}

export function closeWasmSession() {
  if (!activeEntry) return;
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
      pyodideIndexURL: runtimeUrl('/runtime/pyodide/'),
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
    throw error;
  });
  activeEntry = entry;
  return entry.promise;
}
