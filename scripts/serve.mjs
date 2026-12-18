import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Some sandboxed environments use a system CA that is not in Node's bundled
// CA store. Use the system store when the running Node supports the flag; never
// disable certificate verification.
const systemCa = spawnSync(process.execPath, ['--use-system-ca', '-e', ''], { stdio: 'ignore' }).status === 0;
const child = spawn(process.execPath, [
  ...(systemCa ? ['--use-system-ca'] : []),
  path.join(root, 'server', 'index.mjs'),
], {
  cwd: root,
  env: process.env,
  stdio: 'inherit',
});

function forward(signal) {
  if (child.exitCode === null && child.signalCode === null) child.kill(signal);
}
process.on('SIGTERM', () => forward('SIGTERM'));
process.on('SIGINT', () => forward('SIGINT'));
child.on('exit', (code) => process.exit(code ?? 0));
