import type { GameSummary } from '@shared/types.ts';
import { useApi } from '../api.ts';
import type { DebriefResponse, TrendsResponse } from '../api.ts';
import { useStore } from '../store.tsx';
import { GameRow } from './Games.tsx';
import { ChampIcon, Chip, GradeBadge, Loading } from '../components/ui.tsx';

export function HomePage() {
  const { status, live, gamesVersion, champ } = useStore();
  const games = useApi<{ games: GameSummary[] }>('/games?limit=8', [gamesVersion]);
  const trends = useApi<TrendsResponse>('/trends', [gamesVersion]);
  const last = games.data?.games.find((g) => !g.remake);
  const debrief = useApi<DebriefResponse>(last ? `/debrief/${encodeURIComponent(last.id)}` : null, [last?.id]);
  if (!status) return <Loading label="Starting up" />;
  const phase = status.client.phase;
  const name = status.identity?.gameName;
  const t = trends.data?.trends;
  const goals = trends.data?.goals.filter((g) => g.active) ?? [];
  const d = debrief.data?.debrief;

  const now = !status.client.connected
    ? { title: 'League client not running', text: 'Open League of Legends and Tempo follows your champion select by itself. Meanwhile, rehearse a draft in the practice lab or review a game.', cta: ['Practice a draft', '#/draft'] }
    : phase === 'CHAMP_SELECT' ? { title: 'Champion select is live', text: live?.brief ? `Briefing ready for ${champ(live.brief.championId)?.name}.` : 'Suggestions are ready.', cta: ['Open draft', '#/draft'] }
    : phase === 'GAME_START' || phase === 'IN_PROGRESS' ? { title: 'Game in progress', text: 'Tempo stays quiet during the game. Your plan from champion select is on the draft page; your debrief arrives after the game.', cta: ['See the plan', '#/draft'] }
    : phase === 'END_OF_GAME' || phase === 'WAITING_FOR_STATS' ? { title: 'Game over', text: 'Your debrief is being prepared.', cta: ['Go to games', '#/games'] }
    : { title: 'Ready when you are', text: 'Queue up. When champion select starts, pick suggestions and your matchup briefing appear on the draft page.', cta: ['Practice a draft', '#/draft'] };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{name ? `Welcome back, ${name}` : 'Learn faster from every game'}</h1>
          <p>Before the game: what to pick and how the lane goes. After: what you did well, what cost you, and what to practice.</p>
        </div>
        {status.rank ? <Chip tone="accent">{status.rank.tier} {status.rank.division} · {status.rank.lp} LP</Chip> : null}
      </div>

      <div className="grid cols-2" style={{ marginBottom: 16 }}>
        <div className="card stack">
          <div className="eyebrow">Right now</div>
          <h2>{now.title}</h2>
          <p className="muted">{now.text}</p>
          <div><a className="btn primary" href={now.cta[1]}>{now.cta[0]}</a></div>
        </div>
        <div className="card stack">
          <div className="row"><div className="eyebrow">Your focus</div><span className="spacer" /><a className="small" href="#/progress">Progress</a></div>
          {goals.length ? goals.map((g) => {
            const hist = (trends.data?.goalHistory[g.id] ?? []).filter((x) => x.met != null).slice(-5);
            const hit = hist.filter((x) => x.met).length;
            return <div className="row" key={g.id}><strong style={{ flex: 1 }}>{g.label}</strong><span className="small muted num">{hit}/{hist.length} recent games</span></div>;
          }) : d?.focus ? (
            <><h2>{d.focus.title}</h2><p className="muted">{d.focus.tip || d.focus.detail}</p><div className="small faint">From your last game. Set a goal on the progress page to track it.</div></>
          ) : t?.recurring.length ? (
            <><h2>{t.recurring[0].title}</h2><p className="muted">{t.recurring[0].tip}</p><div className="small faint">Your most frequent problem: {t.recurring[0].count} of your last {t.games} games. Set a goal on the progress page to track it.</div></>
          ) : <p className="muted">After your first reviewed game, the single most useful thing to practice shows up here.</p>}
        </div>
      </div>

      {d && last ? (
        <a className="card" href={`#/debrief/${encodeURIComponent(last.id)}`} style={{ display: 'block', color: 'inherit', textDecoration: 'none', marginBottom: 16 }}>
          <div className="row wrap" style={{ gap: 16 }}>
            <GradeBadge grade={d.overall.grade} size="lg" />
            <ChampIcon id={d.subject.championId} size={52} />
            <div style={{ flex: 1, minWidth: 220 }}>
              <div className="eyebrow">Last game · <span className={`wl ${d.subject.win ? 'w' : 'l'}`}>{d.subject.win ? 'Win' : 'Loss'}</span></div>
              <h2 style={{ fontSize: 19 }}>{d.headline}</h2>
              <p className="muted clip">{d.summary}</p>
            </div>
            <span className="btn">Open debrief</span>
          </div>
        </a>
      ) : null}

      <div className="grid split">
        <div className="card flush">
          <div className="card-head" style={{ padding: '18px 18px 0' }}><h2>Recent games</h2><a className="small" href="#/games">All games</a></div>
          {games.loading && !games.data ? <Loading /> : games.data?.games.length ? <div className="list">{games.data.games.slice(0, 6).map((g) => <GameRow key={g.id} g={g} />)}</div> : <div className="empty">No games yet.</div>}
        </div>
        <div className="card stack">
          <div className="card-head" style={{ marginBottom: 0 }}><h2>Patterns</h2></div>
          {t?.recurring.length ? t.recurring.slice(0, 3).map((r) => (
            <div className="insight bad" key={r.insightId}><h3>{r.title}</h3><div className="small muted num">{r.count} of your last {t.games} games</div></div>
          )) : <p className="muted">Patterns appear after a handful of reviewed games.</p>}
          {t?.strengths.slice(0, 2).map((r) => <div className="insight good" key={r.insightId}><h3>{r.title}</h3><div className="small muted num">{r.count} of your last {t.games} games</div></div>)}
        </div>
      </div>
    </>
  );
}
