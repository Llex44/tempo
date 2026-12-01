import { useEffect, useState } from 'react';
import { ROLE_LABEL } from '@shared/types.ts';
import type { ChampionRoleStat, MatchupBrief, MetaSnapshot, Role } from '@shared/types.ts';
import { useApi } from '../api.ts';
import type { ChampionResponse } from '../api.ts';
import { go, useStore } from '../store.tsx';
import { Brief } from '../components/Brief.tsx';
import { ChampIcon, ChampionPicker, Chip, ErrorBox, GradeBadge, Loading, RoleSeg, pct } from '../components/ui.tsx';

const POWER = ['', 'Very weak', 'Weak', 'Average', 'Strong', 'Dominant'];

export function ChampionsPage({ id }: { id?: string }) {
  const key = Number(id) || 0;
  return key ? <ChampionDetail championKey={key} /> : <Browse />;
}

function Browse() {
  const { data } = useStore();
  const [role, setRole] = useState<Role>('MIDDLE');
  const [q, setQ] = useState('');
  const meta = useApi<{ snapshot: MetaSnapshot; stats: ChampionRoleStat[] }>(`/meta?role=${role}`, [role]);
  const statBy = new Map((meta.data?.stats ?? []).map((s) => [s.championId, s]));
  const needle = q.trim().toLowerCase();
  const list = (data?.champions ?? []).filter((c) => (needle ? c.name.toLowerCase().includes(needle) : c.roles.includes(role)))
    .sort((a, b) => (statBy.get(b.key)?.winRate ?? 0) - (statBy.get(a.key)?.winRate ?? 0) || a.name.localeCompare(b.name));
  const snap = meta.data?.snapshot;
  return (
    <>
      <div className="page-head">
        <div><h1>Champions</h1><p>How each champion plays, what beats it, and any lane matchup explained. Win rates come from games sampled on the current patch, so they follow the meta.</p></div>
      </div>
      <div className="row wrap" style={{ marginBottom: 14 }}>
        <RoleSeg value={needle ? null : role} onChange={(r) => { setRole(r); setQ(''); }} />
        <span className="spacer" />
        <input className="input" style={{ maxWidth: 240 }} placeholder="Search all champions" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="small faint" style={{ marginBottom: 10 }}>
        {snap && snap.matches > 0 ? `Win rates from ${snap.matches.toLocaleString()} sampled games on patch ${snap.patch} (${snap.scope}).` : 'Win rates appear once current-patch games have been sampled (needs a Riot API key in Settings). Champion knowledge works without it.'}
      </div>
      <div className="card flush">
        <div className="list">
          {list.map((c) => {
            const s = statBy.get(c.key);
            return (
              <a className="item" key={c.key} href={`#/champions/${c.key}`}>
                <ChampIcon id={c.key} size={36} />
                <div style={{ flex: 1, minWidth: 0 }}><strong>{c.name}</strong><div className="small faint clip">{c.title}</div></div>
                <div className="row wrap" style={{ gap: 6 }}>{c.archetypes.slice(0, 2).map((a) => <Chip key={a}>{a.replace('_', ' ').toLowerCase()}</Chip>)}</div>
                {s && s.games >= 15 ? <div className="num" style={{ textAlign: 'right', minWidth: 110 }}><strong>{pct(s.winRate, 1)}</strong><div className="small faint">{s.games} games · {pct(s.pickRate)} picked</div></div> : <div className="small faint" style={{ minWidth: 110, textAlign: 'right' }}>No sample yet</div>}
                {s && s.games >= 15 ? <GradeBadge grade={s.tier} size="sm" /> : <span style={{ width: 26 }} />}
              </a>
            );
          })}
          {!list.length ? <div className="empty">No champion matches "{q}".</div> : null}
        </div>
      </div>
    </>
  );
}

function ChampionDetail({ championKey }: { championKey: number }) {
  const { champ } = useStore();
  const { data, error, loading, reload } = useApi<ChampionResponse>(`/champion/${championKey}`, [championKey]);
  const [role, setRole] = useState<Role | null>(null);
  const [opp, setOpp] = useState(0);
  const [picking, setPicking] = useState(false);
  useEffect(() => { setRole(null); setOpp(0); }, [championKey]);
  const activeRole = role ?? data?.roles[0] ?? 'MIDDLE';
  const brief = useApi<{ brief: MatchupBrief | null }>(opp ? `/matchup?me=${championKey}&opp=${opp}&role=${activeRole}` : null, [championKey, opp, activeRole]);
  if (loading && !data) return <Loading />;
  if (error || !data) return <ErrorBox message={error ?? 'Not found.'} retry={reload} />;
  const { champion: c, profile: p } = data;
  const stat = data.stats.find((s) => s.role === activeRole);
  return (
    <div className="stack" style={{ gap: 16 }}>
      <a href="#/champions" className="small muted">← All champions</a>
      <div className="card">
        <div className="row wrap" style={{ gap: 16, alignItems: 'flex-start' }}>
          <ChampIcon id={c.key} size={72} />
          <div style={{ flex: 1, minWidth: 240 }}>
            <h1>{c.name}</h1>
            <div className="muted">{c.title}</div>
            <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
              {p.archetypes.map((a) => <Chip key={a} tone="accent">{a.replace('_', ' ').toLowerCase()}</Chip>)}
              <Chip>{p.damageType === 'AD' ? 'Physical' : p.damageType === 'AP' ? 'Magic' : 'Mixed'} damage</Chip>
              <Chip>{p.range.toLowerCase()} range</Chip>
              {p.generated ? <Chip tone="warn">Not reviewed yet</Chip> : <span className="small faint">Reviewed on patch {p.reviewedPatch}</span>}
            </div>
            <p style={{ marginTop: 12, fontSize: 14.5, maxWidth: '70ch' }}>{p.playstyle}</p>
          </div>
          <div className="stack" style={{ justifyItems: 'end' }}>
            {data.roles.length ? <div className="seg">{data.roles.map((r) => <button key={r} className={r === activeRole ? 'on' : ''} onClick={() => setRole(r)}>{ROLE_LABEL[r]}</button>)}</div> : null}
            {stat && stat.games >= 15 ? <div className="num" style={{ textAlign: 'right' }}><span className="score">{pct(stat.winRate, 1)}</span> <span className="faint small">win rate · {stat.games} games</span></div> : <div className="small faint">No current-patch sample</div>}
          </div>
        </div>
      </div>

      <div className="grid cols-3">
        <div className="card">
          <div className="card-head"><h2>Power curve</h2></div>
          <div className="stack">
            {(['early', 'mid', 'late'] as const).map((k) => (
              <div className="cat" key={k} style={{ gridTemplateColumns: '52px 1fr 80px' }}><span style={{ textTransform: 'capitalize' }}>{k}</span><div className="bar"><i className={p.power[k] >= 4 ? 'good' : p.power[k] <= 2 ? 'warn' : ''} style={{ width: `${p.power[k] * 20}%` }} /></div><span className="small muted">{POWER[p.power[k]]}</span></div>
            ))}
          </div>
          <div className="eyebrow" style={{ margin: '16px 0 6px' }}>Power spikes</div>
          <div className="row wrap" style={{ gap: 6 }}>{p.spikes.map((s) => <Chip key={s}>{s}</Chip>)}</div>
        </div>
        <div className="card"><div className="card-head"><h2>Strengths</h2></div><ul className="plain good">{p.strengths.map((s) => <li key={s}><span>{s}</span></li>)}</ul></div>
        <div className="card"><div className="card-head"><h2>Weaknesses</h2></div><ul className="plain bad">{p.weaknesses.map((s) => <li key={s}><span>{s}</span></li>)}</ul></div>
      </div>

      <div className="grid cols-2">
        <div className="card">
          <div className="card-head"><h2>Playing {c.name}</h2></div>
          <p className="muted" style={{ marginBottom: 10 }}><strong style={{ color: 'var(--text)' }}>In lane: </strong>{p.laning.goal} {p.laning.tradePattern}</p>
          <ul className="plain">{p.tips.map((s) => <li key={s}><span>{s}</span></li>)}</ul>
          <p className="muted" style={{ marginTop: 12 }}><strong style={{ color: 'var(--text)' }}>In fights: </strong>{p.teamfight}</p>
        </div>
        <div className="card">
          <div className="card-head"><h2>Playing against {c.name}</h2></div>
          <ul className="plain good">{p.counterTips.map((s) => <li key={s}><span>{s}</span></li>)}</ul>
          <div className="eyebrow" style={{ margin: '16px 0 8px' }}>Abilities to respect</div>
          <div className="stack">
            {p.keyAbilities.map((a) => {
              const icon = a.slot === 'P' ? c.passive.icon : c.spells.find((s) => s.slot === a.slot)?.icon;
              return <div className="ability" key={a.slot}>{icon ? <img src={icon} alt="" /> : <span />}<div><strong>{a.name}</strong> <span className="faint small">{a.slot}</span><p className="muted">{a.why}</p></div></div>;
            })}
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <h2>Matchup briefing</h2>
          <div className="row">
            {opp ? <ChampIcon id={opp} size={30} /> : null}
            <button className="btn sm" onClick={() => setPicking(true)}>{opp ? `vs ${champ(opp)?.name} · change` : 'Choose an opponent'}</button>
          </div>
        </div>
        {!opp ? <p className="muted">Choose an opponent to see how {c.name} plays the lane as {ROLE_LABEL[activeRole]}.</p> : brief.loading && !brief.data ? <Loading /> : brief.data?.brief ? null : <p className="muted">No briefing available.</p>}
      </div>
      {opp && brief.data?.brief ? <Brief brief={brief.data.brief} /> : null}
      {picking ? <ChampionPicker title="Lane opponent" role={activeRole} disabled={new Set([championKey])} onClose={() => setPicking(false)} onPick={(x) => { setOpp(x?.key ?? 0); setPicking(false); }} /> : null}
      <div><button className="btn ghost sm" onClick={() => go('/draft')}>Open the draft lab →</button></div>
    </div>
  );
}
