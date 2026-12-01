/**
 * Builds the desktop app.
 *   node scripts/build-app.ts            build the UI and bundle the app code (then: npx electron .)
 *   node scripts/build-app.ts --package  also produce release/Tempo-darwin-<arch>/Tempo.app
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
import { ROOT } from '../server/paths.ts';

const run = (cmd: string, args: string[], cwd = ROOT) => execFileSync(cmd, args, { cwd, stdio: 'inherit' });
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

run('npx', ['vite', 'build', '--config', 'web/vite.config.ts']);

// One file: the shell plus the whole server and its dependencies, so the packaged app ships no node_modules.
await build({
  entryPoints: [path.join(ROOT, 'electron/main.ts')],
  outfile: path.join(ROOT, 'build/main.mjs'),
  // Always minified: the main process holds this source for as long as Tempo runs (measured about 10 MB less
  // footprint than unminified; whitespace and syntax alone saved nothing measurable).
  bundle: true, platform: 'node', format: 'esm', target: 'node24', external: ['electron'], minify: true,
  banner: { js: "import { createRequire as __tempoRequire } from 'node:module'; const require = __tempoRequire(import.meta.url);" },
  logLevel: 'warning',
});

if (!fs.existsSync(path.join(ROOT, 'assets/icon.png'))) run('npx', ['electron', 'scripts/make-icons.mjs']);
if (!fs.existsSync(path.join(ROOT, 'assets/icon.icns')) && process.platform === 'darwin') {
  const set = path.join(ROOT, 'build/icon.iconset');
  fs.rmSync(set, { recursive: true, force: true }); fs.mkdirSync(set, { recursive: true });
  for (const s of [16, 32, 128, 256, 512]) {
    run('sips', ['-z', String(s), String(s), 'assets/icon.png', '--out', path.join(set, `icon_${s}x${s}.png`)]);
    run('sips', ['-z', String(s * 2), String(s * 2), 'assets/icon.png', '--out', path.join(set, `icon_${s}x${s}@2x.png`)]);
  }
  run('iconutil', ['-c', 'icns', set, '-o', 'assets/icon.icns']);
}

if (process.argv.includes('--package')) {
  // Stage only what the app needs at run time.
  const stage = path.join(ROOT, 'release/stage');
  fs.rmSync(stage, { recursive: true, force: true });
  const copy = (rel: string) => fs.cpSync(path.join(ROOT, rel), path.join(stage, rel), { recursive: true });
  for (const rel of ['build/main.mjs', 'web/dist', 'server/knowledge/profiles', 'assets']) copy(rel);
  fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify({ name: 'tempo', productName: 'Tempo', version: pkg.version, description: pkg.description, type: 'module', main: 'build/main.mjs' }, null, 2));

  const { packager } = await import('@electron/packager');
  const [appDir] = await packager({
    dir: stage, out: path.join(ROOT, 'release'), name: 'Tempo', overwrite: true, platform: process.platform as 'darwin', arch: process.arch as 'arm64',
    icon: path.join(ROOT, 'assets/icon.icns'), appBundleId: 'local.tempo.coach', appCategoryType: 'public.app-category.utilities',
    asar: false, prune: false, electronVersion: JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules/electron/package.json'), 'utf8')).version,
  });
  if (process.platform === 'darwin') {
    // Not signed with a Developer ID. An ad-hoc signature is what lets it start on Apple Silicon.
    run('codesign', ['--force', '--deep', '--sign', '-', path.join(appDir, 'Tempo.app')]);
  }
  fs.rmSync(stage, { recursive: true, force: true });
  console.log(`\nBuilt ${path.join(appDir, 'Tempo.app')}`);
}
