import express from 'express';
import { spawn, execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { assertTargetAllowed } from './network.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workerPath = path.join(root, 'backend', 'worker.py');
const downloadsDir = path.join(root, 'downloads');
const production = process.env.NODE_ENV === 'production';
const port = Number(process.env.PORT || (production ? 3000 : 5173));
const host = process.env.HOST || '0.0.0.0';
const pythonBin = process.env.PYTHON_BIN || (fs.existsSync(path.join(root, '.venv', 'bin', 'python'))
  ? path.join(root, '.venv', 'bin', 'python')
  : 'python3');

await fsp.mkdir(downloadsDir, { recursive: true });

const app = express();
app.disable('x-powered-by');

// This must stay before express.json(): yt-dlp can send arbitrary request bodies.
app.use('/relay', relayHandler);
app.use(express.json({ limit: '64kb' }));

const jobs = new Map();
let healthCache;

function checkPython() {
  if (healthCache) return healthCache;
  healthCache = new Promise((resolve) => {
    execFile(pythonBin, ['-c', 'from yt_dlp.version import __version__; print(__version__)'], {
      cwd: root,
      timeout: 10000,
    }, (error, stdout) => {
      const result = error
        ? { ok: false, error: 'Python environment belum siap. Jalankan: python3 -m venv .venv && .venv/bin/pip install -r requirements.txt' }
        : { ok: true, python: pythonBin, ytDlp: stdout.trim() };
      if (!result.ok) healthCache = undefined;
      resolve(result);
    });
  });
  return healthCache;
}

function sameOriginRequest(req) {
  const origin = req.headers.origin;
  // Non-browser local clients do not send Origin. Browser requests must match Host.
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

function asciiJson(value) {
  return JSON.stringify(value).replace(/[\u0080-\uFFFF]/g, (character) =>
    `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

function asciiHeader(value) {
  return String(value || '').replace(/[^\x20-\x7E]/g, '?');
}

function relayRefuse(res, status, message) {
  if (res.headersSent) return res.end();
  return res.status(status).type('text/plain').send(message);
}

async function relayHandler(req, res) {
  if (!sameOriginRequest(req)) return relayRefuse(res, 403, 'Origin not allowed');
  if (req.method === 'OPTIONS') {
    res.set({
      'Access-Control-Allow-Methods': req.headers['access-control-request-method'] || '*',
      'Access-Control-Allow-Headers': 'X-Ytdlp-Headers, X-Ytdlp-Key',
      'Access-Control-Max-Age': '86400',
    });
    return res.status(204).end();
  }
  const expectedKey = process.env.RELAY_ACCESS_KEY;
  if (expectedKey && req.get('X-Ytdlp-Key') !== expectedKey) {
    return relayRefuse(res, 403, 'Invalid relay access key');
  }

  let target;
  let targetHeaders;
  try {
    target = await assertTargetAllowed(String(req.query.url || ''));
    targetHeaders = new Headers(JSON.parse(req.get('X-Ytdlp-Headers') || '{}'));
  } catch (error) {
    return relayRefuse(res, error.status || 400, error.message || 'Invalid relay request');
  }

  // The runtime negotiates encoding itself. Host and connection headers belong
  // to the browser->relay hop, not to the upstream request.
  for (const name of ['host', 'content-length', 'connection']) targetHeaders.delete(name);
  targetHeaders.set('accept-encoding', 'identity');
  const hasBody = !['GET', 'HEAD'].includes(req.method);
  let upstream;
  try {
    upstream = await fetch(target, {
      method: req.method,
      headers: targetHeaders,
      body: hasBody ? req : undefined,
      redirect: 'manual',
      duplex: 'half',
    });
  } catch (error) {
    return relayRefuse(res, 502, `Fetching the target failed: ${error.message}`);
  }

  // Node fetch decodes compressed bodies. Do not pass a stale encoding or
  // compressed length to yt-dlp's response adapter.
  const responseHeaders = [...upstream.headers];
  const contentEncoding = upstream.headers.get('content-encoding');
  if (contentEncoding && contentEncoding.toLowerCase() !== 'identity') {
    for (let index = responseHeaders.length - 1; index >= 0; index -= 1) {
      if (['content-encoding', 'content-length'].includes(responseHeaders[index][0].toLowerCase())) {
        responseHeaders.splice(index, 1);
      }
    }
  }

  // yt-dlp-wasm unwraps the real status and headers from these response headers.
  res.status(200);
  res.set({
    'Content-Type': 'application/octet-stream',
    'Cache-Control': 'no-store',
    'X-Ytdlp-Status': String(upstream.status),
    'X-Ytdlp-Reason': asciiHeader(upstream.statusText),
    'X-Ytdlp-Response-Headers': asciiJson(responseHeaders),
    'Access-Control-Expose-Headers': 'X-Ytdlp-Status, X-Ytdlp-Reason, X-Ytdlp-Response-Headers',
    Vary: 'Origin',
  });
  if (!upstream.body) return res.end();
  const body = Readable.fromWeb(upstream.body);
  body.on('error', () => res.destroy());
  res.on('close', () => body.destroy());
  body.pipe(res);
}

app.get('/api/health', async (_req, res) => {
  res.json({ ...(await checkPython()), relay: true });
});

function createJob(request) {
  const jobId = randomUUID();
  const outputDir = path.join(downloadsDir, jobId);
  fs.mkdirSync(outputDir, { recursive: true });
  const child = spawn(pythonBin, [workerPath], {
    cwd: root,
    env: { ...process.env, PYTHONUNBUFFERED: '1' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const job = { child, outputDir, jobId, stderr: '' };
  jobs.set(jobId, job);
  child.stderr.on('data', (chunk) => {
    job.stderr = (job.stderr + chunk.toString()).slice(-12000);
  });
  child.stdin.on('error', () => {});
  child.stdin.end(JSON.stringify({ ...request, jobId, outputDir }));
  return job;
}

function finishJob(job) {
  jobs.delete(job.jobId);
}

function parseLines(buffer, onLine) {
  const lines = buffer.split('\n');
  const rest = lines.pop() || '';
  for (const line of lines) {
    if (!line.trim()) continue;
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    onLine(event);
  }
  return rest;
}

async function requestTarget(value) {
  try {
    return await assertTargetAllowed(String(value || ''));
  } catch (error) {
    return { error, status: error.status || 400 };
  }
}

app.post('/api/info', async (req, res) => {
  const target = await requestTarget(req.body?.url);
  if (target.error) return res.status(target.status).json({ error: target.error.message });
  const health = await checkPython();
  if (!health.ok) return res.status(503).json({ error: health.error });

  const job = createJob({ op: 'info', url: target.href });
  let buffer = '';
  let result;
  let workerError;
  job.child.stdout.on('data', (chunk) => {
    buffer = parseLines(buffer + chunk.toString(), (event) => {
      if (event.type === 'result') result = event;
      if (event.type === 'error') workerError = event;
    });
  });
  job.child.on('error', (error) => { workerError = { message: error.message }; });
  job.child.on('close', (code) => {
    finishJob(job);
    if (result) return res.json({ info: result.info, jobId: job.jobId });
    const message = workerError?.message || job.stderr.trim() || `Worker berhenti dengan kode ${code}`;
    return res.status(500).json({ error: message });
  });
});

app.post('/api/download', async (req, res) => {
  const { kind = 'video', quality = 'best', audioFormat = 'm4a' } = req.body || {};
  const target = await requestTarget(req.body?.url);
  if (target.error) return res.status(target.status).json({ error: target.error.message });
  if (!['video', 'audio'].includes(kind)) return res.status(400).json({ error: 'Jenis media tidak valid.' });
  const health = await checkPython();
  if (!health.ok) return res.status(503).json({ error: health.error });

  const job = createJob({ op: 'download', url: target.href, kind, quality, audioFormat });
  res.status(200);
  res.set({
    'Content-Type': 'application/x-ndjson; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  const writeEvent = (event) => {
    if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(event) + '\n');
  };
  writeEvent({ type: 'started', jobId: job.jobId });

  let buffer = '';
  let result;
  let workerError;
  job.child.stdout.on('data', (chunk) => {
    buffer = parseLines(buffer + chunk.toString(), (event) => {
      if (event.type === 'result') result = event;
      if (event.type === 'error') workerError = event;
      writeEvent(event);
    });
  });
  job.child.on('error', (error) => {
    workerError = { message: error.message };
    writeEvent({ type: 'error', message: error.message });
  });
  job.child.on('close', (code) => {
    finishJob(job);
    if (!result && !workerError) {
      writeEvent({ type: 'error', message: job.stderr.trim() || `Worker berhenti dengan kode ${code}` });
    }
    res.end();
  });
  req.on('aborted', () => {
    if (!res.writableEnded) job.child.kill('SIGTERM');
  });
  res.on('close', () => {
    if (!res.writableEnded) job.child.kill('SIGTERM');
  });
});

app.post('/api/cancel', (req, res) => {
  const job = jobs.get(req.body?.jobId);
  if (!job) return res.json({ ok: true });
  job.child.kill('SIGTERM');
  setTimeout(() => {
    if (jobs.has(job.jobId)) job.child.kill('SIGKILL');
  }, 2000).unref();
  res.json({ ok: true });
});

app.get('/api/files/:jobId/*', (req, res) => {
  const jobId = req.params.jobId;
  if (!/^[a-f0-9-]{36}$/i.test(jobId)) return res.status(400).end();
  const jobDir = path.resolve(downloadsDir, jobId);
  const relative = req.params[0] || '';
  const filePath = path.resolve(jobDir, relative);
  if (!filePath.startsWith(jobDir + path.sep)) return res.status(403).end();
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return res.status(404).end();
  return res.download(filePath, path.basename(filePath));
});

app.use('/api', (_req, res) => res.status(404).json({ error: 'Endpoint tidak ditemukan.' }));

if (production) {
  const dist = path.join(root, 'dist');
  app.use(express.static(dist));
  app.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
} else {
  const { createServer } = await import('vite');
  const vite = await createServer({
    root,
    server: { middlewareMode: true },
    appType: 'spa',
  });
  app.use(vite.middlewares);
}

const server = app.listen(port, host, () => {
  console.log(`YT HUB listening on http://${host}:${port} (${production ? 'production' : 'development'})`);
  console.log(`Python: ${pythonBin}`);
  console.log(`Relay target policy: ${process.env.ALLOW_PRIVATE_TARGETS ? 'private targets allowed' : 'public targets only'}`);
});

function shutdown() {
  for (const job of jobs.values()) job.child.kill('SIGTERM');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
