/** Runs the API server (with reload) and the Vite dev server together. */
import { spawn } from 'node:child_process';
import { ROOT } from '../server/paths.ts';

const run = (cmd: string, args: string[]) => spawn(cmd, args, { cwd: ROOT, stdio: 'inherit' });
const procs = [run(process.execPath, ['--watch', 'server/index.ts']), run('npx', ['vite', '--config', 'web/vite.config.ts'])];
const stop = () => { for (const p of procs) p.kill(); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
for (const p of procs) p.on('exit', stop);
