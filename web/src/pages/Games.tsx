import { useState } from 'react';
import { ROLE_LABEL } from '@shared/types.ts';
import type { GameSummary } from '@shared/types.ts';
import { api, useApi } from '../api.ts';
import { useStore } from '../store.tsx';
import { ChampIcon, ErrorBox, GradeBadge, Loading, fmtAgo } from '../components/ui.tsx';

export function GameRow({ g }: { g: GameSummary }) {
  const { champ } = useStore();
  const mins = Math.max(1, g.durationSec / 60);
  return (
    <a className="item" href={g.remake ? undefined : `#/debrief/${encodeURIComponent(g.id)}`}>
      <GradeBadge grade={g.grade} />
      <ChampIcon id={g.championId} size={40} />
      <div style={{ minWidth: 0, flex: 1 }}>
        <div className="row" style={{ gap: 8 }}>
          <span className={`wl ${g.win ? 'w' : 'l'}`}>{g.remake ? 'Remake' : g.win ? 'Win' : 'Loss'}</span>
          <strong className="clip">{champ(g.championId)?.name}</strong>
          {g.opponentChampionId ? <span className="row muted small" style={{ gap: 6 }}>vs <ChampIcon id={g.opponentChampionId} size={20} round /> {champ(g.opponentChampionId)?.name}</span> : null}
        </div>
        <div className="muted small clip">{g.headline ?? (g.remake ? 'Too short to review' : '')}</div>
      </div>
      <div className="num game-kda">
        <div><strong>{g.kills}</strong> / <strong style={{ color: 'var(--bad)' }}>{g.deaths}</strong> / <strong>{g.assists}</strong></div>
        <div className="small faint">{g.cs} CS · {(g.cs / mins).toFixed(1)}/m</div>
      </div>
      <div className="small faint game-meta">
        <div>{g.role ? ROLE_LABEL[g.role] : ''} · {Math.round(mins)}m</div>
        <div>{g.queueName} · {fmtAgo(g.startedAt)}</div>
      </div>
    </a>
  );
}

export function GamesPage() {
  const { gamesVersion, status } = useStore();
  const { data, error, loading, reload } = useApi<{ demo: boolean; games: GameSummary[] }>('/games?limit=40', [gamesVersion]);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sync = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await api<{ added: number; error: string | null }>('/sync', { method: 'POST' });
      setMsg(r.error ?? (r.added ? `${r.added} new game${r.added === 1 ? '' : 's'} loaded.` : 'You are up to date.'));
      reload();
    } catch (e) { setMsg(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  };
  return (
    <>
      <div className="page-head">
        <div><h1>Games</h1><p>Every game gets a debrief: what you did well, what cost you, and one thing to work on next.</p></div>
        <button className="btn" onClick={sync} disabled={busy || status?.syncing}>{busy || status?.syncing ? <span className="spin" /> : null} Refresh games</button>
      </div>
      {msg ? <div className="banner"><span>{msg}</span></div> : null}
      {loading && !data ? <Loading label="Loading games" /> : error ? <ErrorBox message={error} retry={reload} /> : !data?.games.length ? (
        <div className="card empty"><h3>No games yet</h3><p>Open the League client or add your Riot ID in Settings, then refresh.</p></div>
      ) : (
        <div className="card flush"><div className="list">{data.games.map((g) => <GameRow key={g.id} g={g} />)}</div></div>
      )}
    </>
  );
}
