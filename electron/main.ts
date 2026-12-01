/**
 * Tempo desktop shell. Runs the local server inside this process and shows the UI in one window.
 * Closing the window frees the UI's memory; Tempo keeps following the League client from the menu bar.
 */
import { app, BrowserWindow, Menu, Notification, Tray, nativeImage, nativeTheme, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RunningServer } from '../server/http.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, '..');
app.setName('Tempo');

// Paths must be set before the server code loads (it reads them on import), hence the dynamic import below.
// TEMPO_DATA_DIR, when set, points the app at another data folder (a copy, for measurements and tests).
const dataDir = process.env.TEMPO_DATA_DIR || path.join(app.getPath('userData'), 'data');
process.env.TEMPO_ROOT = appRoot;
process.env.TEMPO_DATA_DIR = dataDir;

// First run of the desktop app: bring over settings and history from a copy that was run from source.
const devData = path.join(appRoot, 'data');
if (!fs.existsSync(path.join(dataDir, 'settings.json')) && fs.existsSync(path.join(devData, 'settings.json'))) {
  fs.mkdirSync(dataDir, { recursive: true });
  for (const f of fs.readdirSync(devData)) {
    if (f === 'cache' || f.startsWith('.')) continue;
    fs.cpSync(path.join(devData, f), path.join(dataDir, f), { recursive: true });
  }
}

let server: RunningServer | null = null;
let serverReady: Promise<RunningServer> | null = null;
let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
let lastPhase = '';

const asset = (name: string) => path.join(appRoot, 'assets', name);

// TEMPO_PROFILE=1: log start-up milestones and the main process's memory, for tuning resource use.
const PROFILE = process.env.TEMPO_PROFILE === '1';
const t0 = performance.timeOrigin;
let statusEvents = 0;
const mark = (what: string) => { if (PROFILE) console.log(`[profile] ${what} +${Math.round(Date.now() - t0)}ms`); };
if (PROFILE) {
  setInterval(() => {
    const m = process.memoryUsage();
    const mb = (n: number) => Math.round(n / 1048576);
    console.log(`[profile] rss=${mb(m.rss)} heapUsed=${mb(m.heapUsed)} heapTotal=${mb(m.heapTotal)} external=${mb(m.external)} arrayBuffers=${mb(m.arrayBuffers)} statusEvents=${statusEvents}`);
    statusEvents = 0;
  }, 15_000).unref();
  // `kill -USR2 <pid>` closes the window, to measure the menu-bar-only state without clicking.
  process.on('SIGUSR2', () => win?.close());
}

const pageUrl = (base: string, route: string) => `${base}/${route ? `#/${route}` : ''}`;

function openWindow(route = ''): void {
  if (!serverReady) return;
  if (win && !win.isDestroyed()) {
    if (route && server) void win.loadURL(pageUrl(server.url, route));
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    return;
  }
  win = new BrowserWindow({
    width: 1320, height: 880, minWidth: 940, minHeight: 620,
    show: false, title: 'Tempo',
    titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 20, y: 20 },
    // The window itself is macOS glass; the page paints translucent white over it.
    vibrancy: 'under-window', visualEffectState: 'active', backgroundColor: '#00000000',
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, devTools: !app.isPackaged },
  });
  win.once('ready-to-show', () => { mark('window ready-to-show'); win?.show(); });
  if (PROFILE) win.webContents.once('did-finish-load', () => mark('page loaded'));
  win.on('closed', () => { win = null; });
  // Links to other sites open in the browser; the window only ever shows Tempo.
  win.webContents.setWindowOpenHandler(({ url: target }) => { void shell.openExternal(target); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (event, target) => {
    if (!server || !target.startsWith(server.url)) { event.preventDefault(); void shell.openExternal(target); }
  });
  // The window (and its renderer process) is created while the server is still starting; the page loads once it listens.
  const created = win;
  void serverReady.then((s) => { if (!created.isDestroyed()) void created.loadURL(pageUrl(s.url, route)); });
}

const PHASE_LABEL: Record<string, string> = {
  DISCONNECTED: 'League client not running', NONE: 'League client idle', LOBBY: 'In lobby', MATCHMAKING: 'In queue', READY_CHECK: 'Match found',
  CHAMP_SELECT: 'Champion select', GAME_START: 'Game starting', IN_PROGRESS: 'In game', WAITING_FOR_STATS: 'Game ending', END_OF_GAME: 'Post game', OTHER: 'League client connected',
};

function buildTrayMenu(): void {
  if (!tray || !server) return;
  const phase = server.app.lcu.status().phase;
  tray.setToolTip(`Tempo · ${PHASE_LABEL[phase] ?? phase}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: PHASE_LABEL[phase] ?? phase, enabled: false },
    { type: 'separator' },
    { label: 'Open Tempo', click: () => openWindow() },
    { label: 'Draft', click: () => openWindow('draft') },
    { label: 'Games', click: () => openWindow('games') },
    { type: 'separator' },
    {
      label: 'Start at login', type: 'checkbox', checked: app.getLoginItemSettings().openAtLogin,
      click: (item) => app.setLoginItemSettings({ openAtLogin: item.checked }),
    },
    { type: 'separator' },
    { label: 'Quit Tempo', click: () => { quitting = true; app.quit(); } },
  ]));
}

function onStatus(): void {
  if (!server) return;
  statusEvents++;
  const phase = server.app.lcu.status().phase;
  if (phase === lastPhase) return;
  // Champion select is the moment Tempo is for: have the window ready, without stealing focus from the client.
  if (phase === 'CHAMP_SELECT' && lastPhase !== 'CHAMP_SELECT') {
    if (!win || win.isDestroyed()) { openWindow('draft'); win?.once('ready-to-show', () => win?.showInactive()); } else if (!win.isVisible()) win.showInactive();
  }
  lastPhase = phase;
  buildTrayMenu();
}

function onNewGame(e: { id: string | null }): void {
  if (!e?.id || !Notification.isSupported()) return;
  const n = new Notification({ title: 'Your debrief is ready', body: 'The game you just finished has been reviewed.', silent: true });
  n.on('click', () => openWindow(`debrief/${encodeURIComponent(e.id!)}`));
  n.show();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => openWindow());
  app.on('activate', () => openWindow());
  // Stay alive in the menu bar when the window is closed.
  app.on('window-all-closed', () => { /* keep running */ });
  app.on('before-quit', () => { quitting = true; void server?.close(); });

  // Start the server straight away, in parallel with Electron getting ready (it does not need Electron).
  const started = import('../server/http.ts').then(({ startServer }) => startServer({ port: 5175 }));
  serverReady = started;

  void app.whenReady().then(async () => {
    mark('app ready');
    nativeTheme.themeSource = 'light';
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { role: 'appMenu' }, { role: 'editMenu' },
      { label: 'View', submenu: [{ role: 'reload' }, { role: 'togglefullscreen' }, ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' as const }])] },
      { role: 'windowMenu' },
    ]));

    // Started at login: stay in the menu bar until wanted.
    if (!app.getLoginItemSettings().wasOpenedAtLogin) openWindow();

    const icon = nativeImage.createFromPath(asset('trayTemplate.png'));
    if (!icon.isEmpty()) {
      icon.setTemplateImage(true);
      tray = new Tray(icon);
      tray.on('click', () => { /* the menu opens by itself on macOS */ });
    }

    const running = await started;
    server = running;
    mark('server listening');
    running.app.on('status', onStatus);
    running.app.on('newGame', onNewGame);
    buildTrayMenu();
    onStatus();
  });
}

void quitting;
