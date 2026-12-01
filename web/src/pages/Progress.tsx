import { useState } from 'react';
import { CATEGORY_IDS, ROLE_LABEL } from '@shared/types.ts';
import type { CategoryId } from '@shared/types.ts';
import { api, useApi } from '../api.ts';
import type { TrendsResponse } from '../api.ts';
import { useStore } from '../store.tsx';
import { ScoreChart, Spark } from '../components/charts.tsx';
import { ChampIcon, Chip, ErrorBox, Loading, fmtNum, tone } from '../components/ui.tsx';

const CAT_LABEL: Record<CategoryId, string> = { laning: 'Laning', farming: 'Farming and income', fighting: 'Fighting', survival: 'Staying alive', vision: 'Vision', objectives: 'Objectives' };
const TREND = { improving: { label: 'Improving', tone: 'good' as const }, worsening: { label: 'Getting worse', tone: 'bad' as const }, flat: { label: 'Steady', tone: 'neutral' as const } };

export function ProgressPage() {
  const { gamesVersion, champ } = useStore();
  const { data, error, loading, reload, setData } = useApi<TrendsResponse>('/trends', [gamesVersion]);
  const [msg, setMsg] = useState<string | null>(null);
  if (loading && !data) return <Loading label="Looking across your games" />;
  if (error || !data) return <ErrorBox message={error ?? 'No data.'} retry={reload} />;
  const t = data.trends;
  const active = data.goals.filter((g) => g.active);
  const series = t.series; // oldest first
  const suggested = t.suggestedGoals.filter((sg) => !active.some((g) => g.metric === sg.metric));
  const ideas = data.templates.filter((tp) => !active.some((g) => g.metric === tp.metric) && !suggested.some((sg) => sg.metric === tp.metric));

  const addGoal = async (g: { metric: string; comparator: string; target: number; label: string }) => {
    try { const r = await api<{ goals: TrendsResponse['goals'] }>('/goals', { body: g }); setData({ ...data, goals: r.goals }); setMsg(null); reload(); }
    catch (e) { setMsg(e instanceof Error ? e.message : String(e)); }
  };
  const removeGoal = async (id: string) => { const r = await api<{ goals: TrendsResponse['goals'] }>(`/goals/${id}`, { method: 'DELETE' }); setData({ ...data, goals: r.goals }); reload(); };

  if (!t.games) return (<><div className="page-head"><div><h1>Progress</h1></div></div><div className="card empty"><h3>No reviewed games yet</h3><p>Play a game or refresh your history, and your patterns show up here.</p></div></>);

  return (
    <>
      <div className="page-head"><div><h1>Progress</h1><p>Patterns across your last {t.games} games. One game is noise; what repeats is what to train.</p></div></div>

      <div className="grid cols-4" style={{ marginBottom: 16 }}>
        <div className="card"><div className="eyebrow">Games reviewed</div><div className="score num" style={{ fontSize: 26 }}>{t.games}</div></div>
        <div className="card"><div className="eyebrow">Win rate</div><div className="score num" style={{ fontSize: 26 }}>{Math.round((t.wins / t.games) * 100)}%</div><div className="small faint num">{t.wins}W {t.games - t.wins}L</div></div>
        <div className="card"><div className="eyebrow">Average score</div><div className="score num" style={{ fontSize: 26 }}>{Math.round(t.avgScore)}</div><div className="small faint">50 is an average game</div></div>
        <div className="card"><div className="eyebrow">Weakest area</div><div className="score" style={{ fontSize: 20, marginTop: 4 }}>{CAT_LABEL[[...CATEGORY_IDS].sort((a, b) => t.categoryAverages[a] - t.categoryAverages[b])[0]]}</div></div>
      </div>

      <div className="grid split" style={{ marginBottom: 16 }}>
        <div className="card">
          <div className="card-head"><h2>Performance over time</h2><span className="small faint">Line: 5-game average · dots: each game</span></div>
          <ScoreChart points={series.map((s) => ({ y: s.score, win: s.win, title: `${champ(s.championId)?.name ?? ''}: ${Math.round(s.score)} (${s.win ? 'win' : 'loss'})` }))} label="Debrief score per game, oldest to newest" />
        </div>
        <div className="card">
          <div className="card-head"><h2>By area</h2></div>
          <div className="stack">
            {CATEGORY_IDS.map((c) => {
              const v = t.categoryAverages[c];
              return (
                <div className="cat" key={c} style={{ gridTemplateColumns: '100px 1fr 90px' }}>
                  <span>{CAT_LABEL[c]}</span>
                  <div className="bar"><i className={v >= 65 ? 'good' : v >= 45 ? '' : v >= 30 ? 'warn' : 'bad'} style={{ width: `${Math.max(4, v)}%` }} /></div>
                  <Spark values={series.map((s) => s.categories[c])} good={v >= 50} />
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <div className="card" style={{ marginBottom: 16 }}>
        <div className="card-head"><h2>Your goals</h2><span className="small faint">Up to three at a time. Each debrief checks them.</span></div>
        {msg ? <div className="banner"><span>{msg}</span></div> : null}
        {active.length ? (
          <div className="grid cols-3">
            {active.map((g) => {
              const hist = (data.goalHistory[g.id] ?? []).filter((h) => h.met != null);
              const vals = hist.map((h) => h.value as number);
              const hit = hist.filter((h) => h.met).length;
              return (
                <div className="insight" key={g.id} style={tone('var(--accent)')}>
                  <div className="row"><h3>{g.label}</h3><span className="spacer" /><button className="btn ghost sm" onClick={() => removeGoal(g.id)}>Retire</button></div>
                  <div className="row"><span className="muted small num">Hit in {hit} of your last {vals.length} games</span><span className="spacer" /><Spark values={vals} /></div>
                  <div className="bar"><i className={hit / Math.max(1, vals.length) >= 0.6 ? 'good' : ''} style={{ width: `${(hit / Math.max(1, vals.length)) * 100}%` }} /></div>
                </div>
              );
            })}
          </div>
        ) : <p className="muted">No goals set. Pick one of the suggestions below: a single measurable target per session beats trying to fix everything.</p>}
        {suggested.length ? (
          <>
            <div className="eyebrow" style={{ margin: '18px 0 8px' }}>Suggested from your games</div>
            <div className="stack">
              {suggested.map((sg) => (
                <div className="row" key={sg.metric}>
                  <div style={{ flex: 1 }}><strong>{sg.label}</strong><div className="small muted">{sg.reason}</div></div>
                  <button className="btn sm" onClick={() => addGoal(sg)}>Set goal</button>
                </div>
              ))}
            </div>
          </>
        ) : null}
        {ideas.length && active.length < 3 ? (
          <details style={{ marginTop: 16 }}>
            <summary className="small muted" style={{ cursor: 'pointer' }}>More goal ideas for {ROLE_LABEL[data.mainRole]}</summary>
            <div className="row wrap" style={{ marginTop: 10 }}>{ideas.map((tp) => <button key={tp.metric} className="btn sm" onClick={() => addGoal(tp)}>{tp.label}</button>)}</div>
          </details>
        ) : null}
      </div>

      <div className="grid cols-2" style={{ marginBottom: 16 }}>
        <div className="card">
          <div className="card-head"><h2>What keeps costing you</h2></div>
          {t.recurring.length ? (
            <div className="stack">
              {t.recurring.map((r) => (
                <div className="insight bad" key={r.insightId}>
                  <div className="row wrap"><h3>{r.title}</h3><span className="spacer" /><Chip tone={TREND[r.trend].tone}>{TREND[r.trend].label}</Chip></div>
                  <div className="small muted num">{r.count} of {t.games} games · {CAT_LABEL[r.category]}</div>
                  {r.tip ? <div className="tip"><b>Fix</b><span>{r.tip}</span></div> : null}
                </div>
              ))}
            </div>
          ) : <p className="muted">No repeating problem yet. Patterns need a handful of games to show.</p>}
        </div>
        <div className="card">
          <div className="card-head"><h2>What you reliably do well</h2></div>
          {t.strengths.length ? (
            <div className="stack">
              {t.strengths.map((r) => (
                <div className="insight good" key={r.insightId}><h3>{r.title}</h3><div className="small muted num">{r.count} of {t.games} games · {CAT_LABEL[r.category]}</div></div>
              ))}
            </div>
          ) : <p className="muted">Consistent strengths appear here after a few games.</p>}
        </div>
      </div>

      <div className="grid cols-2">
        <div className="card flush">
          <div className="card-head" style={{ padding: '18px 18px 0' }}><h2>Champions</h2></div>
          <table className="table">
            <thead><tr><th>Champion</th><th className="r">Games</th><th className="r">Win rate</th><th className="r">KDA</th><th className="r">CS/min</th><th className="r">Score</th></tr></thead>
            <tbody>
              {t.byChampion.map((c) => (
                <tr key={c.championId}>
                  <td><div className="row"><ChampIcon id={c.championId} size={28} /><a href={`#/champions/${c.championId}`} style={{ color: 'inherit' }}>{champ(c.championId)?.name}</a></div></td>
                  <td className="r num">{c.games}</td><td className="r num">{Math.round((c.wins / c.games) * 100)}%</td><td className="r num">{fmtNum(c.kda)}</td><td className="r num">{c.csPerMin.toFixed(1)}</td><td className="r num"><strong>{Math.round(c.avgScore)}</strong></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="card flush">
          <div className="card-head" style={{ padding: '18px 18px 0' }}><h2>Roles</h2></div>
          <table className="table">
            <thead><tr><th>Role</th><th className="r">Games</th><th className="r">Win rate</th><th className="r">Score</th></tr></thead>
            <tbody>{t.byRole.map((r) => <tr key={r.role}><td>{ROLE_LABEL[r.role]}</td><td className="r num">{r.games}</td><td className="r num">{Math.round((r.wins / r.games) * 100)}%</td><td className="r num"><strong>{Math.round(r.avgScore)}</strong></td></tr>)}</tbody>
          </table>
        </div>
      </div>
    </>
  );
}
