import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronRight,
  Download,
  FileAudio,
  FileVideo,
  Globe,
  HardDrive,
  History,
  Link2,
  LoaderCircle,
  Lock,
  Menu,
  Play,
  Settings,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import {
  cleanInfo,
  errorMessage,
  formatBytes,
  formatDate,
  formatDuration,
  formatUploadDate,
  localFileUrl,
  qualityOptions,
} from './lib/media.js';
import { closeWasmSession, getWasmSession, hasJspi } from './lib/wasm.js';

const SETTINGS_KEY = 'yt-hub-settings-v1';
const HISTORY_KEY = 'yt-hub-history-v1';
const STATIC_MODE = import.meta.env.VITE_STATIC_MODE === 'true';
const DEFAULT_PROXY_URL = import.meta.env.VITE_CORS_PROXY || (STATIC_MODE ? '' : '/relay');
const DEFAULT_SETTINGS = {
  mode: STATIC_MODE ? 'wasm' : 'local',
  proxyUrl: DEFAULT_PROXY_URL,
  proxyKey: '',
};

function readStorage(key, fallback) {
  try {
    const value = JSON.parse(localStorage.getItem(key));
    return value ?? fallback;
  } catch {
    return fallback;
  }
}

function loadSettings() {
  const stored = readStorage(SETTINGS_KEY, {});
  if (!STATIC_MODE) return { ...DEFAULT_SETTINGS, ...stored };
  const hasStoredProxy = Object.prototype.hasOwnProperty.call(stored, 'proxyUrl');
  const proxyUrl = hasStoredProxy
    ? (stored.proxyUrl === '/relay' ? DEFAULT_SETTINGS.proxyUrl : stored.proxyUrl)
    : DEFAULT_SETTINGS.proxyUrl;
  return { ...DEFAULT_SETTINGS, ...stored, mode: 'wasm', proxyUrl };
}

function loadHistory() {
  const value = readStorage(HISTORY_KEY, []);
  return Array.isArray(value) ? value : [];
}

function parseHttpUrl(value) {
  const parsed = new URL(String(value || '').trim());
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('URL harus dimulai dengan http:// atau https://');
  if (parsed.username || parsed.password) throw new Error('URL dengan kredensial tidak didukung');
  return parsed;
}

function validateProxy(value) {
  if (!value) return '';
  if (STATIC_MODE && value === '/relay') return 'Di GitHub Pages, /relay tidak tersedia. Gunakan proxy HTTPS atau kosongkan.';
  if (value.startsWith('/') && !value.startsWith('//')) {
    return STATIC_MODE ? 'Di GitHub Pages, gunakan URL proxy HTTPS atau kosongkan.' : '';
  }
  try {
    const url = new URL(value);
    if (url.protocol === 'https:') return '';
  } catch {
    // The message below is more useful than a raw URL parser error.
  }
  return 'Gunakan URL proxy HTTPS atau path same-origin seperti /relay.';
}

function wasmFormat(kind, quality) {
  if (kind === 'audio') return 'bestaudio[ext=m4a]/bestaudio/best';
  if (/^\d+$/.test(String(quality)) && Number(quality) > 0) {
    return `best[ext=mp4][height<=${Number(quality)}]/best[height<=${Number(quality)}]/best`;
  }
  return 'best[ext=mp4]/best';
}

const stageCopy = {
  runtime: { title: 'Menyiapkan engine', detail: 'Memuat Python dan yt-dlp ke WebAssembly…' },
  info: { title: 'Membaca informasi video', detail: 'Mengambil metadata dan daftar format yang tersedia…' },
  download: { title: 'Mengunduh media', detail: 'yt-dlp sedang mengambil file dari sumbernya…' },
  process: { title: 'Memproses file', detail: 'Menyiapkan atau mengonversi file akhir…' },
  done: { title: 'File siap disimpan', detail: 'Unduhan berhasil diselesaikan.' },
};

function BrandMark() {
  return <div className="brand-mark"><Play size={19} fill="currentColor" /></div>;
}

function StatusDot({ tone = 'green' }) {
  return <span className={`status-dot ${tone}`} />;
}

function App() {
  const [settings, setSettings] = useState(loadSettings);
  const [settingsDraft, setSettingsDraft] = useState(loadSettings);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [activeView, setActiveView] = useState('downloader');
  const [mobileNav, setMobileNav] = useState(false);
  const [url, setUrl] = useState('');
  const [info, setInfo] = useState(null);
  const [kind, setKind] = useState('video');
  const [quality, setQuality] = useState('best');
  const [audioFormat, setAudioFormat] = useState('m4a');
  const [busy, setBusy] = useState(false);
  const [operation, setOperation] = useState(null);
  const [stage, setStage] = useState('idle');
  const [progress, setProgress] = useState({ downloadedBytes: 0, totalBytes: null, speed: null, eta: null });
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [logs, setLogs] = useState([]);
  const [history, setHistory] = useState(loadHistory);
  const [health, setHealth] = useState({ loading: true, ok: false });
  const [toast, setToast] = useState('');
  const [showProxyKey, setShowProxyKey] = useState(false);

  const runRef = useRef(0);
  const abortRef = useRef(null);
  const jobRef = useRef(null);
  const rawInfoRef = useRef(null);
  const objectUrlsRef = useRef([]);
  const toastTimerRef = useRef(null);

  const isWasm = settings.mode === 'wasm';
  const jspiReady = hasJspi();
  const qualities = useMemo(() => qualityOptions(info, kind), [info, kind]);
  const primaryFile = result?.files?.find((file) => file.primary) || result?.files?.[0];
  const progressPercent = progress.totalBytes > 0
    ? Math.min(100, Math.round((Number(progress.downloadedBytes || 0) / progress.totalBytes) * 100))
    : null;
  const proxyProblem = settingsDraft.mode === 'wasm' ? validateProxy(settingsDraft.proxyUrl) : '';

  function notify(message) {
    setToast(message);
    window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(''), 3200);
  }

  function addLog(line, stream = 'stdout') {
    if (!line) return;
    setLogs((previous) => [...previous, { id: `${Date.now()}-${Math.random()}`, line: String(line), stream }].slice(-250));
  }

  function revokeObjectUrls() {
    for (const objectUrl of objectUrlsRef.current) URL.revokeObjectURL(objectUrl);
    objectUrlsRef.current = [];
  }

  function resetOutput() {
    revokeObjectUrls();
    setResult(null);
    setError(null);
    setProgress({ downloadedBytes: 0, totalBytes: null, speed: null, eta: null });
    setLogs([]);
    jobRef.current = null;
  }

  useEffect(() => {
    if (STATIC_MODE) {
      setHealth({ loading: false, ok: false, static: true });
      return undefined;
    }
    let cancelled = false;
    fetch('/api/health')
      .then((response) => response.json())
      .then((value) => { if (!cancelled) setHealth({ ...value, loading: false }); })
      .catch((error) => { if (!cancelled) setHealth({ loading: false, ok: false, error: error.message }); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* Storage can be disabled in private mode. */ }
  }, [settings]);

  useEffect(() => {
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(history)); } catch { /* Keep the in-memory history. */ }
  }, [history]);

  useEffect(() => () => {
    runRef.current += 1;
    abortRef.current?.abort();
    closeWasmSession();
    revokeObjectUrls();
    window.clearTimeout(toastTimerRef.current);
  }, []);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        setSettingsOpen(false);
        setMobileNav(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  function addHistoryItem(item) {
    setHistory((previous) => [item, ...previous.filter((entry) => entry.id !== item.id)].slice(0, 20));
  }

  function openSettings() {
    setSettingsDraft(settings);
    setSettingsOpen(true);
    setMobileNav(false);
  }

  function saveSettings(event) {
    event.preventDefault();
    const nextProxyProblem = settingsDraft.mode === 'wasm' ? validateProxy(settingsDraft.proxyUrl.trim()) : '';
    if (nextProxyProblem) return;
    const proxyUrl = settingsDraft.proxyUrl.trim();
    const next = {
      ...settingsDraft,
      mode: STATIC_MODE ? 'wasm' : settingsDraft.mode,
      proxyUrl: STATIC_MODE && proxyUrl === '/relay' ? '' : proxyUrl,
    };
    closeWasmSession();
    setSettings(next);
    setInfo(null);
    rawInfoRef.current = null;
    setSettingsOpen(false);
    notify('Pengaturan engine disimpan');
  }

  async function fetchInfo(event) {
    event?.preventDefault();
    if (busy) return;
    let parsed;
    try {
      parsed = parseHttpUrl(url);
      if (isWasm && validateProxy(settings.proxyUrl)) throw new Error(validateProxy(settings.proxyUrl));
    } catch (error) {
      setError({ title: 'Periksa tautan', message: errorMessage(error) });
      return;
    }

    const run = ++runRef.current;
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setOperation('info');
    setStage(isWasm ? 'runtime' : 'info');
    setInfo(null);
    rawInfoRef.current = null;
    resetOutput();

    try {
      let rawInfo;
      if (isWasm) {
        if (!jspiReady) throw new Error('Browser ini belum mendukung JavaScript Promise Integration (JSPI). Gunakan Chrome 137+, Firefox 153+, atau Safari 27+.');
        const session = await getWasmSession({
          proxyUrl: settings.proxyUrl,
          proxyKey: settings.proxyKey,
          onLog: addLog,
        });
        if (run !== runRef.current) return;
        setStage('info');
        rawInfo = await session.extractInfo(parsed.href, { noplaylist: true });
      } else {
        setStage('info');
        const response = await fetch('/api/info', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: parsed.href }),
          signal: controller.signal,
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Gagal mengambil informasi video.');
        rawInfo = data.info;
      }
      if (run !== runRef.current) return;
      if (rawInfo?._type === 'playlist') throw new Error('Tautan ini mengarah ke playlist. Tempel tautan satu video.');
      const cleaned = cleanInfo(rawInfo);
      rawInfoRef.current = rawInfo;
      setInfo(cleaned);
      setQuality('best');
      setStage('idle');
    } catch (error) {
      if (run !== runRef.current || error.name === 'AbortError') return;
      setError({ title: 'Tidak dapat mengambil video', message: errorMessage(error) });
      setStage('idle');
    } finally {
      if (run === runRef.current) {
        setBusy(false);
        setOperation(null);
        abortRef.current = null;
      }
    }
  }

  function updateProgress(event, run) {
    if (run !== runRef.current) return;
    if (event.type === 'progress') {
      setProgress({
        downloadedBytes: event.downloadedBytes || 0,
        totalBytes: event.totalBytes || null,
        speed: event.speed || null,
        eta: event.eta || null,
      });
      if (event.status === 'finished') setStage('process');
    } else if (event.type === 'postprocessor') {
      setStage('process');
    } else if (event.type === 'stage') {
      setStage(event.stage);
    }
  }

  async function downloadLocal(parsedUrl, run, controller) {
    const response = await fetch('/api/download', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: parsedUrl.href, kind, quality, audioFormat }),
      signal: controller.signal,
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || 'Server lokal tidak dapat memulai unduhan.');
    }
    if (!response.body) throw new Error('Browser tidak mendukung streaming response.');

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let finalEvent;
    const consume = (line) => {
      if (!line.trim()) return;
      const event = JSON.parse(line);
      if (run !== runRef.current) return;
      if (event.type === 'started') jobRef.current = event.jobId;
      if (event.type === 'log') addLog(event.line, event.stream);
      if (event.type === 'error') throw new Error(event.message || 'Worker yt-dlp gagal.');
      updateProgress(event, run);
      if (event.type === 'result') finalEvent = event;
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      lines.forEach(consume);
    }
    buffer += decoder.decode();
    if (buffer.trim()) consume(buffer);
    if (!finalEvent) throw new Error('Response unduhan berakhir tanpa file hasil.');

    const jobId = jobRef.current || finalEvent.jobId;
    const files = (finalEvent.files || []).map((file) => ({ ...file, url: localFileUrl(jobId, file) }));
    if (!files.length) throw new Error('Tidak ada file yang dihasilkan.');
    revokeObjectUrls();
    setResult({ files, mode: 'local', jobId });
    setStage('done');
    const primary = files.find((file) => file.primary) || files[0];
    addHistoryItem({
      id: `${Date.now()}`,
      title: finalEvent.info?.title || info.title,
      url: info.webpage_url || parsedUrl.href,
      kind,
      size: primary.size,
      date: new Date().toISOString(),
      mode: 'local',
    });
  }

  async function downloadWasm(parsedUrl, run) {
    if (!jspiReady) throw new Error('Browser ini belum mendukung JSPI. Gunakan browser versi terbaru.');
    const session = await getWasmSession({
      proxyUrl: settings.proxyUrl,
      proxyKey: settings.proxyKey,
      onLog: addLog,
    });
    if (run !== runRef.current) return;
    setStage('download');
    const options = {
      noplaylist: true,
      outtmpl: '%(title).120B.%(ext)s',
      format: wasmFormat(kind, quality),
      ...(kind === 'video' ? { merge_output_format: 'mp4' } : {}),
      ...(kind === 'audio' ? {
        postprocessors: [{
          key: 'FFmpegExtractAudio',
          preferredcodec: audioFormat,
          preferredquality: '192',
        }],
      } : {}),
    };
    const files = await session.download(rawInfoRef.current || parsedUrl.href, options, {
      onProgress: (event) => updateProgress(event, run),
    });
    if (run !== runRef.current) return;
    if (!files?.length) throw new Error('yt-dlp tidak menghasilkan file.');
    revokeObjectUrls();
    const objectFiles = files.map((file) => {
      const objectUrl = URL.createObjectURL(new Blob([file.data], { type: file.mimeType }));
      objectUrlsRef.current.push(objectUrl);
      return { ...file, url: objectUrl, size: file.data.byteLength, primary: false };
    });
    objectFiles[0].primary = true;
    setResult({ files: objectFiles, mode: 'wasm' });
    setStage('done');
    addHistoryItem({
      id: `${Date.now()}`,
      title: info.title,
      url: info.webpage_url || parsedUrl.href,
      kind,
      size: objectFiles[0].size,
      date: new Date().toISOString(),
      mode: 'wasm',
    });
  }

  async function downloadMedia() {
    if (busy || !info) return;
    let parsedUrl;
    try {
      parsedUrl = parseHttpUrl(info.webpage_url || url);
      if (isWasm && validateProxy(settings.proxyUrl)) throw new Error(validateProxy(settings.proxyUrl));
    } catch (error) {
      setError({ title: 'Periksa tautan', message: errorMessage(error) });
      return;
    }

    const run = ++runRef.current;
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setOperation('download');
    setStage('download');
    resetOutput();

    try {
      if (isWasm) await downloadWasm(parsedUrl, run);
      else await downloadLocal(parsedUrl, run, controller);
    } catch (error) {
      if (run !== runRef.current || error.name === 'AbortError') return;
      let message = errorMessage(error);
      if (isWasm && /cors|fetch|proxy|network/i.test(message)) {
        message += ' Situs tujuan mungkin memblokir permintaan lintas-origin. Coba atur CORS proxy milikmu di Pengaturan.';
      }
      setError({ title: 'Unduhan tidak selesai', message });
      setStage('idle');
    } finally {
      if (run === runRef.current) {
        setBusy(false);
        setOperation(null);
        abortRef.current = null;
      }
    }
  }

  function cancelOperation() {
    runRef.current += 1;
    abortRef.current?.abort();
    if (jobRef.current) {
      fetch('/api/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobId: jobRef.current }),
      }).catch(() => {});
    }
    closeWasmSession();
    setBusy(false);
    setOperation(null);
    setStage('idle');
    setError(null);
    notify('Proses dibatalkan');
  }

  function changeUrl(value) {
    setUrl(value);
    if (info) {
      setInfo(null);
      rawInfoRef.current = null;
    }
  }

  function loadHistoryItem(item) {
    setUrl(item.url);
    setInfo(null);
    rawInfoRef.current = null;
    setActiveView('downloader');
    setMobileNav(false);
    notify('Tautan dimuat ke downloader');
  }

  function showLogs() {
    const panel = document.getElementById('yt-dlp-log');
    if (!panel) return;
    panel.open = true;
    panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function copyLogs() {
    const text = logs.map((entry) => entry.line).join('\n');
    if (!navigator.clipboard) {
      notify('Clipboard tidak tersedia di browser ini');
      return;
    }
    navigator.clipboard.writeText(text).then(() => notify('Log disalin')).catch(() => notify('Tidak dapat menyalin log'));
  }

  const engineStatus = isWasm
    ? (jspiReady ? 'JSPI tersedia' : 'JSPI tidak didukung')
    : (health.ok ? `yt-dlp ${health.ytDlp || 'siap'}` : 'Perlu setup Python');

  return (
    <div className="app-shell">
      <div className="ambient ambient-one" />
      <div className="ambient ambient-two" />
      <aside className={`sidebar ${mobileNav ? 'is-open' : ''}`}>
        <div className="brand">
          <BrandMark />
          <div><strong>YT<span>HUB</span></strong><small>LOCAL MEDIA STUDIO</small></div>
          <button className="icon-button mobile-close" onClick={() => setMobileNav(false)} aria-label="Tutup navigasi"><X size={18} /></button>
        </div>

        <nav className="main-nav" aria-label="Navigasi utama">
          <p className="nav-label">WORKSPACE</p>
          <button className={activeView === 'downloader' ? 'nav-item active' : 'nav-item'} onClick={() => { setActiveView('downloader'); setMobileNav(false); }}>
            <Download size={18} /><span>Downloader</span><span className="nav-index">01</span>
          </button>
          <button className={activeView === 'history' ? 'nav-item active' : 'nav-item'} onClick={() => { setActiveView('history'); setMobileNav(false); }}>
            <History size={18} /><span>Riwayat</span><span className="nav-count">{history.length || ''}</span>
          </button>
          <button className="nav-item" onClick={openSettings}>
            <Settings size={18} /><span>Pengaturan</span><ChevronRight size={15} className="nav-chevron" />
          </button>
        </nav>

        <div className="sidebar-bottom">
          <div className="engine-mini-card">
            <div className="engine-mini-heading"><StatusDot tone={isWasm && !jspiReady ? 'amber' : 'green'} /><span>ENGINE AKTIF</span></div>
            <strong>{isWasm ? 'Browser · WebAssembly' : 'Lokal · Python'}</strong>
            <p>{engineStatus}</p>
            <button onClick={openSettings}>Ubah pengaturan <ChevronRight size={14} /></button>
          </div>
          <div className="sidebar-privacy"><ShieldCheck size={16} /><span>Privasi jadi prioritas</span></div>
          <div className="sidebar-version">YT HUB <span>v0.1</span></div>
        </div>
      </aside>
      {mobileNav && <button className="nav-scrim" onClick={() => setMobileNav(false)} aria-label="Tutup navigasi" />}

      <main className="main-content">
        <header className="topbar">
          <div className="topbar-left">
            <button className="icon-button mobile-menu" onClick={() => setMobileNav(true)} aria-label="Buka navigasi"><Menu size={20} /></button>
            <span className="breadcrumb">Workspace <ChevronRight size={14} /> <strong>{activeView === 'history' ? 'Riwayat' : 'Downloader'}</strong></span>
          </div>
          <div className="topbar-right">
            <span className="local-badge"><Lock size={13} /> Local workspace</span>
            <button className="icon-button" onClick={openSettings} aria-label="Pengaturan"><Settings size={18} /></button>
            <div className="avatar" title="Local user">YU</div>
          </div>
        </header>

        <div className="page-content">
          {activeView === 'history' ? (
            <section className="history-page">
              <div className="page-title-row">
                <div><p className="eyebrow">YOUR LOCAL LIBRARY</p><h1>Riwayat unduhan</h1><p>Catatan hanya disimpan di browser ini. File media tetap ada di tempatmu.</p></div>
                {history.length > 0 && <button className="secondary-button danger-text" onClick={() => { setHistory([]); notify('Riwayat dihapus'); }}><Trash2 size={16} /> Hapus riwayat</button>}
              </div>
              {history.length === 0 ? (
                <div className="empty-state"><div className="empty-icon"><History size={28} /></div><h2>Belum ada riwayat</h2><p>Unduhan pertamamu akan muncul di sini.</p><button className="primary-button" onClick={() => setActiveView('downloader')}>Buka downloader <ArrowRight size={16} /></button></div>
              ) : (
                <div className="history-list">
                  {history.map((item) => (
                    <button className="history-item" key={item.id} onClick={() => loadHistoryItem(item)}>
                      <div className="history-icon">{item.kind === 'audio' ? <FileAudio size={20} /> : <FileVideo size={20} />}</div>
                      <div className="history-item-copy"><strong>{item.title}</strong><span>{formatDate(item.date)} · {formatBytes(item.size)} · {item.mode === 'wasm' ? 'WASM' : 'Lokal'}</span></div>
                      <ChevronRight size={18} />
                    </button>
                  ))}
                </div>
              )}
            </section>
          ) : (
            <>
              <section className="hero-section">
                <div>
                  <p className="eyebrow"><Sparkles size={14} /> YOUR LOCAL DOWNLOADER</p>
                  <h1>Ambil videomu.<br /><span>Tetap milikmu.</span></h1>
                  <p className="hero-description">Satu tautan, banyak pilihan format. Proses dengan yt-dlp di workspace lokalmu.</p>
                </div>
                <div className="hero-visual" aria-hidden="true">
                  <div className="orbit orbit-outer" /><div className="orbit orbit-inner" />
                  <div className="hero-file-icon"><HardDrive size={32} /></div>
                  <span className="hero-chip chip-wasm">WASM</span><span className="hero-chip chip-local">LOCAL</span>
                </div>
              </section>

              <div className="downloader-layout">
                <div className="primary-column">
                  <section className="downloader-card">
                    <div className="card-heading"><div><p className="step-kicker">NEW DOWNLOAD</p><h2>Tempel tautan video</h2></div><span className="supported-pill"><Globe size={14} /> Ribuan situs</span></div>
                    <form onSubmit={fetchInfo}>
                      <div className="url-form">
                        <div className="url-input-wrap"><Link2 size={19} /><input value={url} onChange={(event) => changeUrl(event.target.value)} placeholder="https://youtube.com/watch?v=…" aria-label="URL video" type="url" required />{url && <button type="button" className="input-clear" onClick={() => changeUrl('')} aria-label="Hapus URL"><X size={16} /></button>}</div>
                        <button className="primary-button fetch-button" type="submit" disabled={busy || !url.trim()}>{busy && operation === 'info' ? <LoaderCircle className="spin" size={18} /> : <ArrowRight size={18} />}<span>{busy && operation === 'info' ? 'Memproses…' : 'Ambil info'}</span></button>
                      </div>
                    </form>
                    <div className="input-help"><span><Lock size={13} /> Tautan hanya digunakan untuk ekstraksi</span><span className="help-hint">{STATIC_MODE ? 'Static mode · CORS proxy mungkin diperlukan' : 'YouTube · TikTok · Instagram · lainnya'}</span></div>
                  </section>

                  {error && <div className="message-card error-card" role="alert"><div className="message-icon"><AlertCircle size={21} /></div><div><strong>{error.title}</strong><p>{error.message}</p>{logs.length > 0 && <button className="text-button" onClick={showLogs}>Lihat log di bawah</button>}</div><button className="icon-button" onClick={() => setError(null)} aria-label="Tutup error"><X size={17} /></button></div>}

                  {info && (
                    <section className="media-card">
                      <div className="media-preview">
                        <div className="thumbnail">{info.thumbnail ? <img src={info.thumbnail} alt="" referrerPolicy="no-referrer" /> : <FileVideo size={32} />}{info.duration && <span className="duration-badge">{formatDuration(info.duration)}</span>}</div>
                        <div className="media-copy"><span className="found-badge"><CheckCircle2 size={14} /> Info ditemukan</span><h3>{info.title}</h3><p>{[info.uploader, info.duration ? formatDuration(info.duration) : '', info.view_count ? `${new Intl.NumberFormat('id-ID').format(info.view_count)} views` : ''].filter(Boolean).join(' · ')}</p><div className="media-tags"><span>{info.id || 'VIDEO'}</span>{formatUploadDate(info.upload_date) && <span>{formatUploadDate(info.upload_date)}</span>}</div></div>
                      </div>
                      <div className="format-section">
                        <div className="format-tabs" role="tablist" aria-label="Jenis media"><button className={kind === 'video' ? 'format-tab active' : 'format-tab'} onClick={() => { setKind('video'); setQuality('best'); }} role="tab" aria-selected={kind === 'video'}><FileVideo size={17} /> Video</button><button className={kind === 'audio' ? 'format-tab active' : 'format-tab'} onClick={() => { setKind('audio'); setQuality('best'); }} role="tab" aria-selected={kind === 'audio'}><FileAudio size={17} /> Audio</button></div>
                        <div className="format-controls">
                          {kind === 'video' ? <label className="select-label"><span>Kualitas</span><select value={quality} onChange={(event) => setQuality(event.target.value)}>{qualities.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label> : <label className="select-label"><span>Format audio</span><select value={audioFormat} onChange={(event) => setAudioFormat(event.target.value)}><option value="m4a">M4A · original quality</option><option value="mp3">MP3 · 192 kbps</option></select></label>}
                          <button className="download-button" onClick={downloadMedia} disabled={busy}><Download size={18} /><span>{kind === 'video' ? 'Download video' : 'Download audio'}</span><ArrowRight size={17} /></button>
                        </div>
                      </div>
                    </section>
                  )}

                  {busy && operation === 'download' && (
                    <section className="progress-card">
                      <div className="progress-heading"><div className="progress-icon"><LoaderCircle className="spin" size={20} /></div><div><strong>{stageCopy[stage]?.title || 'Memproses unduhan'}</strong><p>{stageCopy[stage]?.detail || 'yt-dlp sedang bekerja…'}</p></div>{progressPercent !== null && <span className="progress-percent">{progressPercent}%</span>}</div>
                      <div className={`progress-track ${progressPercent === null ? 'indeterminate' : ''}`}><div style={progressPercent === null ? undefined : { width: `${progressPercent}%` }} /></div>
                      <div className="progress-meta"><span>{formatBytes(progress.downloadedBytes)}{progress.totalBytes ? ` / ${formatBytes(progress.totalBytes)}` : ''}</span><span>{progress.speed ? `${formatBytes(progress.speed)}/s` : ''}{progress.eta ? ` · ±${formatDuration(progress.eta)} lagi` : ''}</span><button onClick={cancelOperation}>Batal</button></div>
                    </section>
                  )}

                  {result && primaryFile && (
                    <section className="result-card"><div className="result-icon"><Check size={24} /></div><div className="result-copy"><span className="success-kicker">DOWNLOAD COMPLETE</span><h3>{primaryFile.name}</h3><p>{formatBytes(primaryFile.size)} · {result.mode === 'wasm' ? 'Browser WebAssembly' : 'Lokal Python'}</p></div><a className="primary-button save-button" href={primaryFile.url} download={primaryFile.name}><Download size={17} /> Simpan file</a></section>
                  )}

                  {logs.length > 0 && <details className="log-panel" id="yt-dlp-log"><summary><span>Log yt-dlp <span className="log-count">{logs.length}</span></span><span>Lihat detail <ChevronRight size={14} /></span></summary><div className="log-toolbar"><button onClick={copyLogs}>Salin log</button></div><pre>{logs.map((entry) => entry.line).join('\n')}</pre></details>}

                  {!info && !busy && !result && <div className="getting-started"><div className="getting-started-icon"><Zap size={19} /></div><div><strong>Mudah dan tetap lokal</strong><p>Tempel tautan, ambil info, lalu pilih video atau audio yang kamu butuhkan.</p></div><span className="step-number">01 / 03</span></div>}
                </div>

                <aside className="insight-column">
                  <section className="side-card engine-card"><div className="side-card-heading"><span className="side-icon"><HardDrive size={18} /></span><span>Engine status</span><StatusDot tone={isWasm && !jspiReady ? 'amber' : 'green'} /></div><h3>{isWasm ? 'WebAssembly' : 'Python lokal'}</h3><p>{isWasm ? 'CPython + yt-dlp berjalan di browser melalui Pyodide.' : 'yt-dlp berjalan pada Python environment di workspace ini.'}</p><dl><div><dt>Mode</dt><dd>{isWasm ? 'Browser' : 'Server lokal'}</dd></div><div><dt>Status</dt><dd>{engineStatus}</dd></div></dl><button onClick={openSettings}>Kelola engine <ChevronRight size={14} /></button></section>
                  <section className="side-card privacy-card"><div className="privacy-illustration"><ShieldCheck size={25} /></div><h3>Privasi by design</h3><p>Tidak ada akun. Riwayat dan pengaturan hanya tersimpan di browser ini.</p><span><Lock size={13} /> Local-first workflow</span></section>
                  <section className="side-card tip-card"><div className="side-card-heading"><span className="side-icon"><Sparkles size={17} /></span><span>Quick tip</span></div><p>Pilih <strong>Video</strong> untuk file dengan gambar dan suara, atau <strong>Audio</strong> jika hanya butuh suaranya.</p></section>
                </aside>
              </div>
            </>
          )}
        </div>
        <footer className="footer"><span>YT HUB · Built for your local workflow</span><span><ShieldCheck size={13} /> Hanya unduh konten yang kamu miliki haknya.</span></footer>
      </main>

      {settingsOpen && (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setSettingsOpen(false); }}>
          <section className="settings-modal" role="dialog" aria-modal="true" aria-labelledby="settings-title">
            <div className="modal-heading"><div><p className="eyebrow">WORKSPACE PREFERENCES</p><h2 id="settings-title">Pengaturan engine</h2></div><button className="icon-button" onClick={() => setSettingsOpen(false)} aria-label="Tutup pengaturan"><X size={20} /></button></div>
            <form onSubmit={saveSettings}>
              <p className="modal-intro">{STATIC_MODE ? 'GitHub Pages menggunakan engine browser. Python backend tidak tersedia pada hosting statis.' : 'Pilih bagaimana yt-dlp dijalankan. Kedua mode memakai engine yang sama.'}</p>
              <div className="mode-options">
                {!STATIC_MODE && <label className={settingsDraft.mode === 'local' ? 'mode-option selected' : 'mode-option'}><input type="radio" name="engine-mode" value="local" checked={settingsDraft.mode === 'local'} onChange={() => setSettingsDraft({ ...settingsDraft, mode: 'local' })} /><span className="mode-icon"><HardDrive size={20} /></span><span><strong>Lokal · Python</strong><small>Paling andal untuk workspace lokal. Memerlukan Python environment.</small></span><span className="radio-indicator" /></label>}
                <label className={settingsDraft.mode === 'wasm' ? 'mode-option selected' : 'mode-option'}><input type="radio" name="engine-mode" value="wasm" checked={settingsDraft.mode === 'wasm'} onChange={() => setSettingsDraft({ ...settingsDraft, mode: 'wasm' })} /><span className="mode-icon"><Zap size={20} /></span><span><strong>Browser · WebAssembly</strong><small>Pyodide + yt-dlp di browser. Memerlukan browser dengan JSPI.</small></span><span className="radio-indicator" /></label>
              </div>
              {STATIC_MODE && <div className="local-settings-note static-mode-note"><Zap size={18} /><div><strong>GitHub Pages · static mode</strong><p>Hanya engine WebAssembly yang tersedia. Gunakan browser dengan JSPI dan atur proxy jika situs tujuan memerlukannya.</p></div></div>}
              {settingsDraft.mode === 'wasm' ? <div className="proxy-settings"><div className="field-heading"><div><label htmlFor="proxy-url">CORS proxy <span>{STATIC_MODE ? 'opsional' : 'default: /relay'}</span></label><p>Diperlukan untuk beberapa situs yang memblokir request lintas-origin.</p></div><Globe size={18} /></div><input id="proxy-url" type="text" value={settingsDraft.proxyUrl} onChange={(event) => setSettingsDraft({ ...settingsDraft, proxyUrl: event.target.value })} placeholder={STATIC_MODE ? 'https://proxy.milikmu.com' : '/relay atau https://proxy.milikmu.com'} aria-invalid={Boolean(proxyProblem)} />{proxyProblem && <p className="field-error">{proxyProblem}</p>}<label htmlFor="proxy-key">Proxy access key <span>opsional</span></label><div className="password-field"><input id="proxy-key" type={showProxyKey ? 'text' : 'password'} value={settingsDraft.proxyKey} onChange={(event) => setSettingsDraft({ ...settingsDraft, proxyKey: event.target.value })} placeholder="Hanya jika proxy memerlukannya" /><button type="button" onClick={() => setShowProxyKey(!showProxyKey)}>{showProxyKey ? 'Sembunyikan' : 'Tampilkan'}</button></div><p className="field-note"><ShieldCheck size={14} />{STATIC_MODE ? 'Di GitHub Pages, /relay tidak tersedia. Gunakan proxy HTTPS milikmu atau kosongkan untuk koneksi langsung.' : 'Untuk /relay, key dikirim ke server workspace lokal. Gunakan proxy milikmu sendiri dan jangan bagikan key.'}</p></div> : <div className="local-settings-note"><CheckCircle2 size={18} /><div><strong>Python environment lokal</strong><p>Pastikan dependencies sudah diinstall dengan <code>pip install -r requirements.txt</code>.</p></div></div>}
              <div className="runtime-facts"><div><span>Runtime</span><strong>{settingsDraft.mode === 'wasm' ? 'Pyodide / WASM' : 'CPython'}</strong></div><div><span>JSPI</span><strong>{jspiReady ? 'Tersedia' : 'Tidak tersedia'}</strong></div><div><span>Penyimpanan</span><strong>Perangkatmu</strong></div></div>
              <div className="modal-actions"><button type="button" className="secondary-button" onClick={() => setSettingsOpen(false)}>Batal</button><button type="submit" className="primary-button" disabled={Boolean(proxyProblem)}>Simpan pengaturan <Check size={16} /></button></div>
            </form>
          </section>
        </div>
      )}
      {toast && <div className="toast" role="status"><CheckCircle2 size={17} />{toast}</div>}
    </div>
  );
}

export default App;
