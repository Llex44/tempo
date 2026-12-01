import { useEffect, useMemo, useState } from 'react';
import { ROLES, ROLE_LABEL } from '@shared/types.ts';
import type { CompSide, DraftAdvice, DraftGuide, DraftIdea, DraftSlot, DraftState, PickSuggestion, PickTag, Role } from '@shared/types.ts';
import { api } from '../api.ts';
import { useStore } from '../store.tsx';
import { Brief } from '../components/Brief.tsx';
import { ChampIcon, ChampionPicker, Chip, Note, RoleSeg, pct, tone } from '../components/ui.tsx';

const TAG_LABEL: Record<PickTag, string> = { COMFORT: 'Comfort', COUNTER: 'Counter', META: 'Strong now', SAFE_BLIND: 'Safe blind', TEAM_FIT: 'Team fit', SYNERGY: 'Synergy' };

function emptyLab(role: Role): DraftState {
  const others = ROLES.filter((r) => r !== role);
  return {
    source: 'manual', queueId: null, ranked: false, myRole: role,
    allies: [{ cellId: 0, championId: 0, intentId: 0, role, isMe: true, locked: false }, ...others.map((r, i) => ({ cellId: i + 1, championId: 0, intentId: 0, role: r, isMe: false, locked: true }))],
    enemies: [0, 1, 2, 3, 4].map((i) => ({ cellId: 5 + i, championId: 0, intentId: 0, role: null, isMe: false, locked: true })),
    bans: { ally: [], enemy: [] }, myAction: 'PICKING', timer: null,
  };
}

export function DraftPage() {
  const { live, status } = useStore();
  const phase = status?.client.phase;
  const inSelect = !!live && phase === 'CHAMP_SELECT';
  // Live is the default while there is something live to show: champion select, or the frozen plan during a game.
  const liveNow = inSelect || phase === 'GAME_START' || phase === 'IN_PROGRESS';
  const [mode, setMode] = useState<'live' | 'lab'>(liveNow ? 'live' : 'lab');
  useEffect(() => { if (liveNow) setMode('live'); }, [liveNow]);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Draft</h1>
          <p>Pick suggestions weigh what you play well, the lane matchup, what your team needs and what is winning on this patch. You always choose; Tempo never clicks anything in the client.</p>
        </div>
        <div className="seg">
          <button className={mode === 'live' ? 'on' : ''} onClick={() => setMode('live')}>Live{inSelect ? ' ●' : ''}</button>
          <button className={mode === 'lab' ? 'on' : ''} onClick={() => setMode('lab')}>Practice lab</button>
        </div>
      </div>
      {mode === 'live' ? <Live /> : <Lab />}
    </>
  );
}

function Live() {
  const { live, status } = useStore();
  const phase = status?.client.phase ?? 'DISCONNECTED';
  const [plan, setPlan] = useState<{ at: number; advice: DraftAdvice } | null>(null);
  useEffect(() => { api<{ plan: typeof plan }>('/draft/live').then((r) => setPlan(r.plan)).catch(() => {}); }, [phase]);

  if (live && phase === 'CHAMP_SELECT') return <Board advice={live} />;
  const inGame = phase === 'GAME_START' || phase === 'IN_PROGRESS';
  if (inGame && plan?.advice.brief) {
    return (
      <div className="stack" style={{ gap: 16 }}>
        <div className="banner" style={tone('var(--accent)')}>
          <span><strong>Game in progress.</strong> This is the plan from champion select. Tempo does not read or react to the live game, so nothing here changes until it ends.</span>
        </div>
        <Brief brief={plan.advice.brief} comp={plan.advice.comp} />
      </div>
    );
  }
  return (
    <div className="card empty">
      <h3>{!status?.client.connected ? 'League client not detected' : inGame ? 'Game in progress' : 'Waiting for champion select'}</h3>
      <p style={{ maxWidth: '56ch', margin: '0 auto' }}>
        {!status?.client.connected
          ? 'Open League of Legends and this page follows your champion select automatically. Until then, the practice lab lets you rehearse any draft.'
          : inGame ? 'Good luck. Your debrief will be ready a minute or two after the game ends.'
          : 'Queue up. When champion select starts, your suggestions and matchup briefing appear here.'}
      </p>
    </div>
  );
}

function Lab() {
  const [state, setState] = useState<DraftState>(() => {
    try { const saved = JSON.parse(sessionStorage.getItem('tempo.lab') ?? 'null'); if (saved?.allies) return saved as DraftState; } catch { /* fresh */ }
    return emptyLab('MIDDLE');
  });
  const [advice, setAdvice] = useState<DraftAdvice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { gamesVersion } = useStore();

  useEffect(() => {
    try { sessionStorage.setItem('tempo.lab', JSON.stringify(state)); } catch { /* storage blocked */ }
    let live = true;
    api<{ advice: DraftAdvice }>('/draft/advise', { body: state }).then((r) => { if (live) { setAdvice(r.advice); setError(null); } }).catch((e) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [state, gamesVersion]);

  const setRole = (role: Role) => setState((s) => {
    const others = ROLES.filter((r) => r !== role);
    let i = 0;
    return { ...s, myRole: role, allies: s.allies.map((a) => (a.isMe ? { ...a, role } : { ...a, role: others[i++] })) };
  });
  const setSlot = (side: 'allies' | 'enemies', cellId: number, championId: number) => setState((s) => ({
    ...s,
    // Your own slot stays "not locked" in the lab so you can keep comparing options against the briefing.
    [side]: s[side].map((x) => (x.cellId === cellId ? { ...x, championId, locked: !x.isMe } : x)),
    myAction: 'PICKING',
  }));
  const setBans = (side: 'ally' | 'enemy', bans: number[]) => setState((s) => ({ ...s, bans: { ...s.bans, [side]: bans } }));

  return (
    <>
      <div className="row wrap" style={{ marginBottom: 14 }}>
        <span className="muted">Your role</span>
        <RoleSeg value={state.myRole} onChange={setRole} />
        <span className="spacer" />
        <button className="btn ghost sm" onClick={() => setState(emptyLab(state.myRole ?? 'MIDDLE'))}>Reset draft</button>
      </div>
      {error ? <div className="banner"><span>{error}</span></div> : null}
      {advice ? <Board advice={advice} lab={{ setSlot, setBans }} /> : <div className="card empty"><span className="spin" /></div>}
    </>
  );
}

interface LabActions { setSlot: (side: 'allies' | 'enemies', cellId: number, championId: number) => void; setBans: (side: 'ally' | 'enemy', bans: number[]) => void }

function Board({ advice, lab }: { advice: DraftAdvice; lab?: LabActions }) {
  const { champ } = useStore();
  const { state } = advice;
  const [picker, setPicker] = useState<{ side: 'allies' | 'enemies' | 'banAlly' | 'banEnemy'; cellId: number; role: Role | null; title: string } | null>(null);
  const [tab, setTab] = useState<'picks' | 'bans'>(advice.stage === 'BAN' ? 'bans' : 'picks');
  const [filter, setFilter] = useState<PickTag | 'ALL'>('ALL');
  const [showAll, setShowAll] = useState(false);
  useEffect(() => { setTab(advice.stage === 'BAN' ? 'bans' : 'picks'); }, [advice.stage]);

  const taken = useMemo(() => new Set([...state.allies, ...state.enemies].map((s) => s.championId).concat(state.bans.ally, state.bans.enemy).filter(Boolean)), [state]);
  const me = state.allies.find((s) => s.isMe);
  const myKey = me ? me.championId || me.intentId : 0;
  const enemyRole = new Map(advice.enemyRoles.map((e) => [e.championId, e.role]));
  const allPicks = advice.picks.filter((p) => filter === 'ALL' || p.tags.includes(filter));
  // Once a champion is chosen or hovered the briefing is the main thing, so the list shrinks to the top options.
  const collapsed = !!advice.brief && !showAll && allPicks.length > 4;
  const picks = collapsed ? allPicks.slice(0, 4) : allPicks;
  const usedTags = [...new Set(advice.picks.flatMap((p) => p.tags))];

  const slot = (s: DraftSlot, side: 'allies' | 'enemies') => {
    const id = s.championId || s.intentId;
    const c = champ(id);
    const role = side === 'enemies' ? enemyRole.get(s.championId) ?? s.role : s.role;
    const body = (
      <>
        <ChampIcon id={id} size={38} />
        <div style={{ minWidth: 0 }}>
          <div className="clip" style={{ fontWeight: 600 }}>{c?.name ?? (s.isMe ? 'Your pick' : lab ? 'Add champion' : 'Not picked')}</div>
          <div className="role">{s.isMe ? 'You · ' : ''}{role ? ROLE_LABEL[role] : side === 'enemies' ? 'Role unknown' : ''}{!s.championId && s.intentId ? ' · hovering' : ''}</div>
        </div>
      </>
    );
    const cls = `slot${s.isMe ? ' me' : ''}${!s.championId && s.intentId ? ' hover' : ''}`;
    return lab
      ? <button key={s.cellId} className={cls} onClick={() => setPicker({ side, cellId: s.cellId, role: side === 'allies' ? s.role : null, title: s.isMe ? 'Your champion' : side === 'allies' ? `Ally ${s.role ? ROLE_LABEL[s.role] : ''}` : 'Enemy champion' })}>{body}</button>
      : <div key={s.cellId} className={cls}>{body}</div>;
  };

  const banRow = (side: 'ally' | 'enemy') => (
    <div className="bans">
      {state.bans[side].map((b) => (lab
        ? <button key={b} className="btn ghost" style={{ padding: 0 }} title="Remove ban" onClick={() => lab.setBans(side, state.bans[side].filter((x) => x !== b))}><ChampIcon id={b} size={28} /></button>
        : <ChampIcon key={b} id={b} size={28} />))}
      {lab && state.bans[side].length < 5 ? <button className="btn sm ghost" onClick={() => setPicker({ side: side === 'ally' ? 'banAlly' : 'banEnemy', cellId: -1, role: null, title: 'Add ban' })}>+ Ban</button> : null}
      {!lab && !state.bans[side].length ? <span className="small faint">No bans yet</span> : null}
    </div>
  );

  return (
    <div className="draft">
      <div className="stack" style={{ gap: 16 }}>
        <div className="card stack">
          <div className="row"><h3>Your team</h3><span className="spacer" />{!lab ? <span className="chip good">Live</span> : null}</div>
          <div className="team">{state.allies.map((s) => slot(s, 'allies'))}</div>
          {banRow('ally')}
        </div>
        <div className="card stack">
          <h3>Enemy team</h3>
          <div className="team">{state.enemies.map((s) => slot(s, 'enemies'))}</div>
          {banRow('enemy')}
        </div>
        <CompCard advice={advice} />
      </div>

      <div className="stack" style={{ gap: 16 }}>
        {advice.notes.map((n, i) => <div className="banner" key={i}><span>{n}</span></div>)}

        {advice.guide ? <GuideCard guide={advice.guide} myKey={myKey} onPick={lab && me && advice.stage !== 'LOCKED' ? (id) => lab.setSlot('allies', me.cellId, id) : undefined} /> : null}

        {advice.stage !== 'LOCKED' ? (
          <div className="card">
            <div className="card-head">
              <div className="seg">
                <button className={tab === 'picks' ? 'on' : ''} onClick={() => setTab('picks')}>Pick suggestions</button>
                <button className={tab === 'bans' ? 'on' : ''} onClick={() => setTab('bans')}>Ban suggestions</button>
              </div>
              {tab === 'picks' && usedTags.length ? (
                <div className="row wrap" style={{ gap: 6 }}>
                  <button className={`btn sm ${filter === 'ALL' ? '' : 'ghost'}`} onClick={() => setFilter('ALL')}>All</button>
                  {usedTags.map((t) => <button key={t} className={`btn sm ${filter === t ? '' : 'ghost'}`} onClick={() => setFilter(t)}>{TAG_LABEL[t]}</button>)}
                </div>
              ) : null}
            </div>
            {tab === 'picks' ? (
              picks.length ? (
                <div className="grid cols-2" style={{ gap: 10 }}>
                  {picks.map((p) => <PickCard key={p.championId} p={p} on={p.championId === myKey} brief={collapsed} onPick={lab && me ? () => lab.setSlot('allies', me.cellId, p.championId) : undefined} />)}
                  {advice.brief && allPicks.length > 4 ? <button className="btn ghost sm" style={{ gridColumn: '1 / -1', justifySelf: 'start' }} onClick={() => setShowAll((v) => !v)}>{collapsed ? `Show all ${allPicks.length} options` : 'Show fewer'}</button> : null}
                </div>
              ) : <div className="empty">{advice.role ? 'No suggestions match this filter.' : 'Choose your role to see suggestions.'}</div>
            ) : (
              advice.bans.length ? (
                <div className="stack">
                  {advice.bans.map((b) => (
                    <div className="row" key={b.championId} style={{ alignItems: 'flex-start' }}>
                      <ChampIcon id={b.championId} size={40} />
                      <div style={{ flex: 1, minWidth: 0 }}><strong>{champ(b.championId)?.name}</strong><p className="muted">{b.reason}</p></div>
                      {lab && state.bans.ally.length < 5 ? <button className="btn sm" onClick={() => lab.setBans('ally', [...state.bans.ally, b.championId])}>Ban</button> : null}
                    </div>
                  ))}
                </div>
              ) : <div className="empty">No strong ban recommendation yet. Hover the champion you want to play and this list adapts to it.</div>
            )}
          </div>
        ) : null}

        {advice.brief
          ? <Brief brief={advice.brief} comp={advice.comp} />
          : advice.stage !== 'LOCKED' ? <div className="card empty"><h3>Matchup briefing</h3><p>{lab ? 'Choose a suggestion or click "Your pick" to see how the lane plays out.' : 'Hover a champion in the client to see how the lane plays out before you lock in.'}</p></div> : null}
      </div>

      {picker && lab ? (
        <ChampionPicker title={picker.title} role={picker.role} disabled={taken} onClose={() => setPicker(null)}
          onPick={(c) => {
            if (picker.side === 'banAlly' || picker.side === 'banEnemy') { const side = picker.side === 'banAlly' ? 'ally' : 'enemy'; if (c) lab.setBans(side, [...state.bans[side], c.key]); }
            else lab.setSlot(picker.side, picker.cellId, c?.key ?? 0);
            setPicker(null);
          }} />
      ) : null}
    </div>
  );
}

function PickCard({ p, on, onPick, brief }: { p: PickSuggestion; on: boolean; onPick?: () => void; brief?: boolean }) {
  const { champ } = useStore();
  const c = champ(p.championId);
  const body = (
    <>
      <ChampIcon id={p.championId} size={46} />
      <div style={{ minWidth: 0 }}>
        <div className="row wrap" style={{ gap: 6 }}>
          <strong style={{ fontSize: 14.5 }}>{c?.name}</strong>
          {p.tags.map((t) => <Chip key={t} tone={t === 'COMFORT' ? 'accent' : t === 'COUNTER' || t === 'SYNERGY' ? 'good' : 'neutral'}>{TAG_LABEL[t]}</Chip>)}
        </div>
        <div className="small muted">{p.headline}</div>
        {brief ? null : (
          <div className="stack" style={{ gap: 4, marginTop: 8 }}>
            {p.reasons.map((r, i) => <Note key={i} tone={r.tone}>{r.text}</Note>)}
          </div>
        )}
      </div>
      <div style={{ textAlign: 'right' }}>
        <div className="score num">{p.score}</div>
        <div className="small faint">fit</div>
        {p.winRate != null ? <div className="small num muted" style={{ marginTop: 6 }}>{pct(p.winRate, 1)}</div> : null}
      </div>
    </>
  );
  return onPick ? <button className={`pick${on ? ' on' : ''}`} onClick={onPick}>{body}</button> : <div className={`pick${on ? ' on' : ''}`}>{body}</div>;
}

/** Where you are in the draft: what to pick blind, what answers the enemy, and what pairs with your team. */
function GuideCard({ guide, myKey, onPick }: { guide: DraftGuide; myKey: number; onPick?: (championId: number) => void }) {
  const { champ } = useStore();
  const names = (ids: number[]) => ids.map((id) => champ(id)?.name).filter(Boolean).join(' and ');
  const idea = (i: DraftIdea) => {
    const body = (
      <>
        <ChampIcon id={i.championId} size={34} />
        <div style={{ minWidth: 0 }}>
          <div className="row wrap" style={{ gap: 6 }}>
            <strong>{champ(i.championId)?.name}</strong>
            <Chip tone={i.tone}>{i.label}</Chip>
            {i.yours ? <Chip tone="accent">You play this</Chip> : null}
          </div>
          <div className="small muted" style={{ marginTop: 2 }}>{i.reason}</div>
        </div>
      </>
    );
    const cls = `idea${i.championId === myKey ? ' on' : ''}`;
    return onPick ? <button key={i.championId} className={cls} onClick={() => onPick(i.championId)}>{body}</button> : <div key={i.championId} className={cls}>{body}</div>;
  };
  const sections: Array<{ title: string; hint?: string; ideas: DraftIdea[] }> = [
    { title: 'Good blind picks', ideas: guide.blind },
    { title: `Answers to ${names(guide.counters[0]?.with ?? []) || 'their lane'}`, ideas: guide.counters },
    { title: 'Synergy with your team', ideas: guide.synergies },
    { title: 'Better saved for a later pick', ideas: guide.risky },
  ].filter((s) => s.ideas.length);
  return (
    <div className="card stack" style={{ gap: 14 }}>
      <div>
        <div className="eyebrow">{{ BLIND: 'Picking blind', COUNTER: 'Counter-pick', LAST_PICK: 'Last pick', LOCKED: 'Your pick' }[guide.situation]}</div>
        <h2 style={{ fontSize: 17, marginTop: 4 }}>{guide.headline}</h2>
        {guide.text ? <p className="muted" style={{ marginTop: 6, maxWidth: '78ch' }}>{guide.text}</p> : null}
      </div>
      {guide.fit.length ? (
        <div className="stack" style={{ gap: 6 }}>
          <div className="eyebrow">{champ(myKey)?.name ?? 'Your pick'} in this draft</div>
          {guide.fit.map((f, i) => <Note key={i} tone={f.tone}>{f.text}</Note>)}
        </div>
      ) : null}
      {sections.length ? (
        <div className="ideas">
          {sections.map((s) => (
            <div className="stack" key={s.title} style={{ gap: 8 }}>
              <div className="eyebrow">{s.title}</div>
              {s.ideas.map(idea)}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function CompCard({ advice }: { advice: DraftAdvice }) {
  const { comp } = advice;
  if (comp.ally.count + comp.enemy.count < 2) return null;
  const side = (label: string, s: CompSide) => (
    <div className="stack" style={{ gap: 6 }}>
      <div className="row"><span className="eyebrow">{label}</span><span className="spacer" />{s.count >= 3 ? <Chip>{s.identity}</Chip> : null}</div>
      {s.count ? (
        <>
          <div className="bar" title={`${Math.round(s.damage.ad * 100)}% physical, ${Math.round(s.damage.ap * 100)}% magic`} style={{ background: 'var(--accent)' }}><i style={{ width: `${s.damage.ad * 100}%`, background: 'var(--warn)', borderRadius: 0 }} /></div>
          <div className="row small faint"><span>Physical {Math.round(s.damage.ad * 100)}%</span><span className="spacer" /><span>Magic {Math.round(s.damage.ap * 100)}%</span></div>
          {([['Frontline', s.frontline], ['Engage', s.engage], ['Peel', s.peel]] as const).map(([k, v]) => (
            <div className="cat" key={k} style={{ gridTemplateColumns: '70px 1fr' }}><span className="muted small">{k}</span><div className="bar"><i className={v < 1 ? 'bad' : v < 2 ? 'warn' : 'good'} style={{ width: `${Math.max(6, (v / 3) * 100)}%` }} /></div></div>
          ))}
        </>
      ) : <span className="small faint">No picks yet</span>}
    </div>
  );
  return (
    <div className="card stack" style={{ gap: 14 }}>
      <h3>Team compositions</h3>
      {side('Yours', comp.ally)}
      {side('Theirs', comp.enemy)}
      {comp.notes.length ? <div className="stack" style={{ gap: 6 }}>{comp.notes.map((n, i) => <Note key={i} tone={n.tone}>{n.text}</Note>)}</div> : null}
    </div>
  );
}
