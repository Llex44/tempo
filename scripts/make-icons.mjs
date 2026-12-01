/**
 * Renders the app icon and the menu bar icon from SVG. Run with Electron:
 *   npx electron scripts/make-icons.mjs
 * then `iconutil` turns the PNG set into assets/icon.icns (see scripts/build-app.ts).
 */
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'assets');
fs.mkdirSync(out, { recursive: true });

// App icon: a white glass tile with the metronome mark.
const appIcon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="tile" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#e6ecf5"/></linearGradient>
    <linearGradient id="sheen" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff" stop-opacity=".95"/><stop offset=".5" stop-color="#ffffff" stop-opacity="0"/></linearGradient>
    <radialGradient id="tint" cx=".25" cy=".2" r=".9"><stop offset="0" stop-color="#cfe0ff" stop-opacity=".9"/><stop offset=".6" stop-color="#d9f3ee" stop-opacity=".35"/><stop offset="1" stop-color="#ffffff" stop-opacity="0"/></radialGradient>
    <filter id="shadow" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="14" stdDeviation="22" flood-color="#0b1b3a" flood-opacity=".22"/></filter>
  </defs>
  <g filter="url(#shadow)">
    <rect x="100" y="100" width="824" height="824" rx="186" fill="url(#tile)"/>
    <rect x="100" y="100" width="824" height="824" rx="186" fill="url(#tint)"/>
    <rect x="104" y="104" width="816" height="816" rx="182" fill="none" stroke="#ffffff" stroke-width="8"/>
    <rect x="100" y="100" width="824" height="412" rx="186" fill="url(#sheen)" opacity=".7"/>
  </g>
  <path d="M512 262 L706 762 H318 Z" fill="none" stroke="#2457e6" stroke-width="58" stroke-linejoin="round"/>
  <path d="M512 668 L662 330" stroke="#0b1220" stroke-width="58" stroke-linecap="round"/>
  <circle cx="632" cy="398" r="46" fill="#0b1220"/>
</svg>`;
// Menu bar icon: one colour, macOS tints it.
const trayIcon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 44 44">
  <path d="M22 6 L34 38 H10 Z" fill="none" stroke="#000" stroke-width="3.6" stroke-linejoin="round"/>
  <path d="M22 32 L31 11" stroke="#000" stroke-width="3.6" stroke-linecap="round"/>
</svg>`;

async function render(svg, out_size, file) {
  // Render large, then scale down: tiny offscreen windows are unreliable.
  const size = Math.max(256, out_size);
  const win = new BrowserWindow({ width: size, height: size, show: false, frame: false, transparent: true, webPreferences: { offscreen: true } });
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<html><body style="margin:0;background:transparent;overflow:hidden">${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`));
  await new Promise((r) => setTimeout(r, 250));
  const img = await win.webContents.capturePage();
  fs.writeFileSync(path.join(out, file), img.resize({ width: out_size, height: out_size, quality: 'best' }).toPNG());
  win.destroy();
}

// Each render closes its window; without this the app would quit after the first one.
app.on('window-all-closed', () => {});

app.whenReady().then(async () => {
  await render(appIcon, 1024, 'icon.png');
  await render(trayIcon, 22, 'trayTemplate.png');
  await render(trayIcon, 44, 'trayTemplate@2x.png');
  app.quit();
});
