/**
 * Try the live champion-select experience without the real client: starts the simulated League client and
 * a separate Tempo instance (own data folder, port 5180) connected to it.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT, CACHE_DIR } from '../server/paths.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tempo-sim-'));
try { fs.cpSync(CACHE_DIR, path.join(dir, 'cache'), { recursive: true }); } catch { /* downloads again */ }
const lockfile = path.join(dir, 'lockfile');
const sim = spawn(process.execPath, ['scripts/fake-lcu.ts', lockfile, process.argv[2] ?? '4'], { cwd: ROOT, stdio: 'inherit' });
const app = spawn(process.execPath, ['server/index.ts', ...(process.argv.includes('--no-open') ? [] : ['--open'])], {
  cwd: ROOT, stdio: 'inherit', env: { ...process.env, TEMPO_DATA_DIR: dir, TEMPO_LCU_LOCKFILE: lockfile, PORT: process.env.PORT ?? '5180', RIOT_API_KEY: '' },
});
const stop = () => { sim.kill(); app.kill(); fs.rmSync(dir, { recursive: true, force: true }); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
sim.on('exit', stop); app.on('exit', stop);
