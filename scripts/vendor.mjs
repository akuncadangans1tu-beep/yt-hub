import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runtime = path.join(root, 'public', 'runtime');

async function copy(source, destination) {
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.cp(source, destination, { recursive: true, force: true });
}

async function main() {
  const modules = path.join(root, 'node_modules');
  const pyodide = path.join(modules, 'pyodide');
  const ytdlp = path.join(modules, '@project516', 'yt-dlp-wasm', 'dist');
  const ffmpeg = path.join(modules, '@project516', 'ffmpeg-wasm-core-jspi', 'dist', 'esm');

  await Promise.all([
    copy(pyodide, path.join(runtime, 'pyodide')),
    copy(ytdlp, path.join(runtime, 'yt-dlp')),
    copy(ffmpeg, path.join(runtime, 'ffmpeg')),
  ]);

  const wheelManifest = JSON.parse(await fs.readFile(path.join(ytdlp, 'wheel.json'), 'utf8'));
  await fs.writeFile(
    path.join(runtime, 'yt-dlp', 'manifest.json'),
    JSON.stringify({ wheel: wheelManifest.wheel }, null, 2) + '\n',
  );
  console.log(`Local WASM runtime ready in ${path.relative(root, runtime)}`);
}

main().catch((error) => {
  console.error('Could not prepare the local WASM runtime:', error.message);
  process.exitCode = 1;
});
