import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { StoreProvider, go, useRoute, useStore } from './store.tsx';
import { HomePage } from './pages/Home.tsx';
import { DraftPage } from './pages/Draft.tsx';
import { GamesPage } from './pages/Games.tsx';
import { DebriefPage } from './pages/Debrief.tsx';
import { ProgressPage } from './pages/Progress.tsx';
import { ChampionsPage } from './pages/Champions.tsx';
import { SettingsPage } from './pages/Settings.tsx';
import { Loading, tone } from './components/ui.tsx';

const PHASE_LABEL: Record<string, string> = {
  DISCONNECTED: 'Client not running', NONE: 'Client idle', LOBBY: 'In lobby', MATCHMAKING: 'In queue', READY_CHECK: 'Match found', CHAMP_SELECT: 'Champion select',
  GAME_START: 'Game starting', IN_PROGRESS: 'In game', WAITING_FOR_STATS: 'Game ending', END_OF_GAME: 'Post game', OTHER: 'Client connected',
};

function Logo() {
  return (
    <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden>
      <defs>
        <linearGradient id="logo-tile" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#ffffff" /><stop offset="1" stopColor="#e4ebf6" /></linearGradient>
      </defs>
      <rect x="1" y="1" width="30" height="30" rx="8.5" fill="url(#logo-tile)" stroke="rgba(15,23,42,0.1)" />
      <path d="M16 7l7 19H9z" fill="none" stroke="#2457e6" strokeWidth="2.4" strokeLinejoin="round" />
      <path d="M16 22.5L21.5 9.5" stroke="#0b1220" strokeWidth="2.4" strokeLinecap="round" />
      <circle cx="20.3" cy="12.3" r="1.9" fill="#0b1220" />
    </svg>
  );
}

function Shell() {
  const route = useRoute();
  const { status, data, newGame, clearNewGame } = useStore();
  const page = route[0] ?? 'home';
  const nav: Array<[string, string]> = [['home', 'Home'], ['draft', 'Draft'], ['games', 'Games'], ['progress', 'Progress'], ['champions', 'Champions'], ['settings', 'Settings']];
  const inSelect = status?.client.phase === 'CHAMP_SELECT';
  const body = !data ? <Loading label="Loading game data" />
    : page === 'draft' ? <DraftPage />
    : page === 'games' ? <GamesPage />
    : page === 'debrief' && route[1] ? <DebriefPage id={route[1]} />
    : page === 'progress' ? <ProgressPage />
    : page === 'champions' ? <ChampionsPage id={route[1]} />
    : page === 'settings' ? <SettingsPage />
    : <HomePage />;
  return (
    <div className="shell">
      <div className="dragbar" />
      <aside className="side">
        <a className="brand" href="#/" style={{ color: 'inherit', textDecoration: 'none' }}><Logo /><span>Tempo</span></a>
        <nav className="nav" aria-label="Main">
          {nav.map(([id, label]) => (
            <a key={id} href={`#/${id === 'home' ? '' : id}`} className={page === id || (id === 'games' && page === 'debrief') ? 'on' : ''} aria-current={page === id ? 'page' : undefined}>
              {label}{id === 'draft' && inSelect ? <span className="dot" title="Champion select is live" /> : null}
            </a>
          ))}
        </nav>
        {status ? (
          <div className="side-foot">
            <div className="conn"><i className={status.client.connected ? 'ok' : ''} />{PHASE_LABEL[status.client.phase] ?? 'Client connected'}</div>
            <div className="conn"><i className={status.riotKey === 'ok' ? 'ok' : status.riotKey === 'invalid' ? 'bad' : ''} />{status.riotKey === 'ok' ? 'Riot API connected' : status.riotKey === 'invalid' ? 'API key expired' : 'No Riot API key'}</div>
            <div className="faint">Patch {status.patch}{status.syncing ? ' · syncing' : ''}</div>
          </div>
        ) : null}
      </aside>
      <main className="main">
        {status?.demo && page !== 'settings' && page !== 'champions' ? (
          <div className="banner">
            <span><strong>You are looking at sample games.</strong> Open the League client, or add your Riot ID and an API key, to see your own.</span>
            <a className="btn sm" href="#/settings">Set up</a>
          </div>
        ) : null}
        {status?.riotKey === 'invalid' && page !== 'settings' ? (
          <div className="banner" style={tone('var(--bad)')}><span><strong>Your Riot API key stopped working.</strong> Development keys expire every 24 hours.</span><a className="btn sm" href="#/settings">Update key</a></div>
        ) : null}
        {body}
      </main>
      {newGame ? (
        <div className="toast" role="status">
          <div><strong>Your debrief is ready</strong><div className="small muted">The game you just finished has been reviewed.</div></div>
          <button className="btn primary sm" onClick={() => { go(`/debrief/${encodeURIComponent(newGame)}`); clearNewGame(); }}>Open</button>
          <button className="btn ghost sm" onClick={clearNewGame} aria-label="Dismiss">✕</button>
        </div>
      ) : null}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><StoreProvider><Shell /></StoreProvider></StrictMode>);
