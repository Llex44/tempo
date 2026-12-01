import { useState } from 'react';
import { ROLE_LABEL } from '@shared/types.ts';
import type { Insight, StatLine } from '@shared/types.ts';
import { useApi } from '../api.ts';
import type { DebriefResponse } from '../api.ts';
import { useStore } from '../store.tsx';
import { DiffChart } from '../components/charts.tsx';
import { Brief } from '../components/Brief.tsx';
import { ChampIcon, Chip, ErrorBox, GradeBadge, Loading, fmtAgo, fmtDuration, fmtNum, fmtTime } from '../components/ui.tsx';

function InsightCard({ i, tone }: { i: Insight; tone: 'good' | 'bad' }) {
  return (
    <div className={`insight ${tone}`}>
      <div className="row"><h3>{i.title}</h3><span className="spacer" />{i.impact === 3 ? <Chip tone={tone}>{tone === 'good' ? 'Big' : 'Costly'}</Chip> : null}</div>
      <p className="muted">{i.detail}</p>
      {i.tip ? <div className="tip"><b>Next game</b><span>{i.tip}</span></div> : null}
      {i.drill ? <div className="drill">Drill: {i.drill}</div> : null}
    </div>
  );
}

function StatRow({ s }: { s: StatLine }) {
  const unit = s.unit === '%' ? '%' : s.unit === '/min' ? '' : s.unit;
  const f = (v: number | null) => (v == null ? '·' : s.unit === 'time' ? fmtTime(v * 1000) : fmtNum(v, unit));
  return (
    <tr>
      <td>{s.label}{s.unit === '/min' ? <span className="faint small"> /min</span> : null}</td>
      <td className="r num"><strong style={{ color: s.verdict === 'good' ? 'var(--good)' : s.verdict === 'bad' ? 'var(--bad)' : 'var(--text)' }}>{f(s.you)}</strong></td>
      <td className="r num muted">{f(s.opponent)}</td>
      <td className="r num faint">{f(s.benchmark)}</td>
    </tr>
  );
}

export function DebriefPage({ id }: { id: string }) {
  const { champ, data: bundle, status } = useStore();
  const { data, error, loading, reload } = useApi<DebriefResponse>(`/debrief/${encodeURIComponent(id)}`, [id]);
  const [showBoard, setShowBoard] = useState(false);
  const [series, setSeries] = useState<'team' | 'lane'>('team');
  if (loading && !data) return <Loading label="Reviewing the game" />;
  if (error || !data) return <ErrorBox message={error ?? 'No debrief.'} retry={reload} />;
  const d = data.debrief; const s = d.subject;
  const me = champ(s.championId); const opp = champ(d.opponent?.championId);
  const hasLane = d.charts.goldDiff.some((p) => p.lane != null);
  const pts = d.charts.goldDiff.map((p) => ({ x: p.min, y: series === 'lane' && hasLane ? p.lane ?? 0 : p.team }));
  const markers = d.moments.filter((m) => m.kind === 'DEATH' || m.kind === 'KILL' || m.kind === 'OBJECTIVE').map((m) => ({ x: m.t / 60000, tone: m.tone, title: `${fmtTime(m.t)} ${m.title}` }));

  return (
    <div className="stack" style={{ gap: 18 }}>
      <a href="#/games" className="small muted">← All games</a>
      <div className="card">
        <div className="row wrap" style={{ gap: 18, alignItems: 'flex-start' }}>
          <GradeBadge grade={d.overall.grade} size="lg" />
          <div style={{ flex: 1, minWidth: 240 }}>
            <div className="row wrap" style={{ gap: 8 }}>
              <span className={`wl ${s.win ? 'w' : 'l'}`}>{s.win ? 'Victory' : 'Defeat'}</span>
              <span className="muted small">{data.summary?.queueName} · {fmtDuration(s.durationSec)} · {data.summary ? fmtAgo(data.summary.startedAt) : ''}{status?.demo ? ' · sample game' : ''}</span>
            </div>
            <h1 style={{ marginTop: 4 }}>{d.headline}</h1>
            <p className="muted" style={{ marginTop: 8, maxWidth: '72ch', fontSize: 14.5 }}>{d.summary}</p>
          </div>
          <div className="stack" style={{ gap: 8, justifyItems: 'end' }}>
            <div className="row" style={{ gap: 8 }}>
              <ChampIcon id={s.championId} size={44} />
              {d.opponent ? <><span className="faint">vs</span><ChampIcon id={d.opponent.championId} size={44} /></> : null}
            </div>
            <div className="small muted">{me?.name}{s.role ? ` · ${ROLE_LABEL[s.role]}` : ''}{opp ? ` vs ${opp.name}` : ''}</div>
            <div className="num"><strong>{s.kills}</strong> / <strong style={{ color: 'var(--bad)' }}>{s.deaths}</strong> / <strong>{s.assists}</strong> <span className="faint">· {s.cs} CS · score {Math.round(d.overall.score)}</span></div>
          </div>
        </div>
      </div>

      {d.focus ? (
        <div className="focus">
          <div className="eyebrow" style={{ color: 'var(--accent)' }}>One thing to work on next game</div>
          <h2 style={{ fontSize: 19 }}>{d.focus.title}</h2>
          <p className="muted">{d.focus.detail}</p>
          {d.focus.tip ? <p><strong>{d.focus.tip}</strong></p> : null}
          {d.focus.drill ? <p className="small muted">Drill: {d.focus.drill}</p> : null}
        </div>
      ) : null}

      <div className="grid cols-2">
        <div className="stack">
          <h2>What went well</h2>
          {d.wentWell.length ? d.wentWell.map((i) => <InsightCard key={i.id} i={i} tone="good" />) : <div className="card muted">Nothing stood out as a clear strength this game. That happens; the list on the right is where the progress is.</div>}
        </div>
        <div className="stack">
          <h2>What to improve</h2>
          {d.toImprove.length > 1 && d.focus ? <div className="small faint">Besides the focus above:</div> : null}
          {d.toImprove.length ? (d.toImprove.length > 1 ? d.toImprove.filter((i) => i.id !== d.focus?.id) : d.toImprove).map((i) => <InsightCard key={i.id} i={i} tone="bad" />) : <div className="card muted">No clear mistakes showed up in the numbers. Keep doing what you did.</div>}
        </div>
      </div>

      {d.goalResults.length ? (
        <div className="card">
          <div className="card-head"><h2>Your goals this game</h2><a className="small" href="#/progress">Manage goals</a></div>
          <div className="grid cols-3">
            {d.goalResults.map((g) => (
              <div className="row" key={g.goalId}>
                <span className={`grade sm ${g.met == null ? '' : g.met ? 'A' : 'D'}`}>{g.met == null ? '·' : g.met ? '✓' : '✕'}</span>
                <div><div style={{ fontWeight: 600 }}>{g.label}</div><div className="small muted num">{g.value == null ? 'Not measurable this game' : `You: ${fmtNum(g.value)} · target ${g.comparator === 'gte' ? 'at least' : 'at most'} ${fmtNum(g.target)}`}</div></div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <div className="grid split">
        <div className="card">
          <div className="card-head">
            <h2>Gold difference</h2>
            {hasLane ? <div className="seg"><button className={series === 'team' ? 'on' : ''} onClick={() => setSeries('team')}>Team</button><button className={series === 'lane' ? 'on' : ''} onClick={() => setSeries('lane')}>You vs {opp?.name ?? 'lane'}</button></div> : null}
          </div>
          <DiffChart points={pts} markers={series === 'team' ? markers : markers.filter((m) => m.tone !== 'neutral')} label={series === 'team' ? 'Team gold difference per minute' : 'Your gold difference against your lane opponent per minute'} />
          <div className="row small faint" style={{ marginTop: 8, gap: 14 }}><span>Above the line: {series === 'team' ? 'your team' : 'you'} ahead</span><span>Dots mark your kills, deaths and objectives</span></div>
        </div>
        <div className="card">
          <div className="card-head"><h2>Scores by area</h2></div>
          <div className="stack">
            {d.categories.map((c) => (
              <div key={c.id}>
                <div className="cat"><span>{c.label}</span><div className="bar"><i className={c.score >= 70 ? 'good' : c.score >= 45 ? '' : c.score >= 30 ? 'warn' : 'bad'} style={{ width: `${Math.max(4, c.score)}%` }} /></div><GradeBadge grade={c.grade} size="sm" /></div>
                {c.note ? <div className="small faint" style={{ marginTop: 2 }}>{c.note}</div> : null}
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="grid split">
        <div className="card">
          <div className="card-head"><h2>Key moments</h2></div>
          <div className="moments">
            {d.moments.map((m, i) => (
              <div className={`moment ${m.tone}`} key={i}>
                <span className="t num">{fmtTime(m.t)}</span><span className="pip" />
                <div><div style={{ fontWeight: 600 }}>{m.title}</div>{m.detail ? <div className="small muted">{m.detail}</div> : null}</div>
              </div>
            ))}
            {!d.moments.length ? <div className="muted small">No timeline was available for this game.</div> : null}
          </div>
        </div>
        <div className="card flush">
          <div className="card-head" style={{ padding: '18px 18px 0' }}><h2>Numbers</h2></div>
          <table className="table">
            <thead><tr><th></th><th className="r">You</th><th className="r">{opp?.name ?? 'Opponent'}</th><th className="r">Typical</th></tr></thead>
            <tbody>{d.stats.map((st) => <StatRow key={st.id} s={st} />)}</tbody>
          </table>
        </div>
      </div>

      {data.plan ? (
        <details className="card">
          <summary style={{ cursor: 'pointer', fontWeight: 650 }}>Your plan from champion select <span className="faint small">· compare it with what happened</span></summary>
          <div style={{ marginTop: 16 }}><Brief brief={data.plan} compact /></div>
        </details>
      ) : null}

      <div className="card flush">
        <button className="item" style={{ borderTop: 0 }} onClick={() => setShowBoard((v) => !v)}><h2>Scoreboard</h2><span className="spacer" /><span className="muted small">{showBoard ? 'Hide' : 'Show'}</span></button>
        {showBoard ? (
          <table className="table">
            <thead><tr><th>Champion</th><th className="r">K / D / A</th><th className="r">CS</th><th className="r">Gold</th><th className="r">Damage</th><th className="r">Vision</th><th>Items</th></tr></thead>
            <tbody>
              {[100, 200].flatMap((team) => data.players.filter((p) => p.teamId === team).map((p) => (
                <tr key={p.participantId} className={p.isMe ? 'me' : ''}>
                  <td><div className="row"><ChampIcon id={p.championId} size={28} /><span>{champ(p.championId)?.name}</span>{p.isMe ? <Chip tone="accent">You</Chip> : null}<span className={`small wl ${p.win ? 'w' : 'l'}`}>{p.role ? ROLE_LABEL[p.role] : ''}</span></div></td>
                  <td className="r num">{p.kills} / {p.deaths} / {p.assists}</td><td className="r num">{p.cs}</td><td className="r num">{fmtNum(p.gold)}</td><td className="r num">{fmtNum(p.damage)}</td><td className="r num">{p.vision}</td>
                  <td><div className="row" style={{ gap: 3 }}>{p.items.slice(0, 7).map((it, i) => (bundle?.items[it] ? <img key={i} className="icon-sm" src={bundle.items[it].icon} alt={bundle.items[it].name} title={bundle.items[it].name} loading="lazy" /> : null))}</div></td>
                </tr>
              )))}
            </tbody>
          </table>
        ) : null}
      </div>

      {d.dataQuality.notes.length ? <div className="small faint">{d.dataQuality.notes.join(' ')}</div> : null}
    </div>
  );
}
