import { ROLE_LABEL } from '@shared/types.ts';
import type { CompReport, MatchupBrief } from '@shared/types.ts';
import { useStore } from '../store.tsx';
import { ChampIcon, Chip, Note, pct } from './ui.tsx';

const VERDICT_TONE: Record<MatchupBrief['verdict']['label'], { bg: string; fg: string }> = {
  'Favoured': { bg: 'var(--good-soft)', fg: 'var(--good)' },
  'Slightly favoured': { bg: 'var(--good-soft)', fg: 'var(--good)' },
  'Even': { bg: 'var(--surface-3)', fg: 'var(--text)' },
  'Slightly tough': { bg: 'var(--warn-soft)', fg: 'var(--warn)' },
  'Tough': { bg: 'var(--bad-soft)', fg: 'var(--bad)' },
  'Unknown': { bg: 'var(--surface-3)', fg: 'var(--muted)' },
};
const EDGE = { you: { label: 'Your edge', tone: 'good' as const }, them: { label: 'Their edge', tone: 'warn' as const }, even: { label: 'Even', tone: 'neutral' as const } };

/** The matchup briefing: verdict, phase-by-phase read, abilities to respect, do / avoid, build notes. */
export function Brief({ brief, comp, compact }: { brief: MatchupBrief; comp?: CompReport; compact?: boolean }) {
  const { champ, data } = useStore();
  const me = champ(brief.championId);
  const opp = champ(brief.opponentId);
  const tone = VERDICT_TONE[brief.verdict.label];
  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="card">
        <div className="row wrap" style={{ gap: 14 }}>
          <div className="row" style={{ gap: 8 }}>
            <ChampIcon id={brief.championId} size={52} />
            <span className="faint" style={{ fontWeight: 700 }}>vs</span>
            <ChampIcon id={brief.opponentId} size={52} />
          </div>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="eyebrow">{ROLE_LABEL[brief.role]} matchup</div>
            <h2 style={{ fontSize: 19 }}>{me?.name}{opp ? ` into ${opp.name}` : ''}</h2>
          </div>
          {opp ? (
            <div style={{ textAlign: 'right' }}>
              <span className="verdict" style={{ background: tone.bg, color: tone.fg }}>{brief.verdict.label}</span>
              <div className="small faint" style={{ marginTop: 4 }}>
                {brief.verdict.basis === 'data+knowledge' && brief.verdict.winRate != null ? `${pct(brief.verdict.winRate)} over ${brief.verdict.games} sampled games` : brief.verdict.basis === 'knowledge' ? 'From champion knowledge' : ''}
              </div>
            </div>
          ) : null}
        </div>
        <p style={{ marginTop: 14, fontSize: 14.5, maxWidth: '75ch' }}>{brief.gist}</p>
      </div>

      {brief.remember.length ? (
        <div className="focus">
          <div className="eyebrow" style={{ color: 'var(--accent)' }}>Three things to remember</div>
          <ol className="remember">{brief.remember.map((r, i) => <li key={i}><span>{r}</span></li>)}</ol>
        </div>
      ) : null}

      <div className={`grid ${compact ? '' : 'cols-2'}`}>
        <div className="card">
          <div className="card-head"><h2>How the game goes</h2></div>
          {brief.phases.map((p) => (
            <div className="phase" key={p.label}>
              <div><div style={{ fontWeight: 650 }}>{p.label}</div><div style={{ marginTop: 4 }}><Chip tone={EDGE[p.edge].tone}>{EDGE[p.edge].label}</Chip></div></div>
              <p className="muted">{p.text}</p>
            </div>
          ))}
        </div>
        <div className="card">
          <div className="card-head"><h2>Trading</h2></div>
          <div className="stack">
            <div><div className="eyebrow">Your pattern</div><p className="muted" style={{ marginTop: 4 }}>{brief.yourTrade}</p></div>
            {brief.theirTrade ? <div><div className="eyebrow">{opp?.name}'s pattern</div><p className="muted" style={{ marginTop: 4 }}>{brief.theirTrade}</p></div> : null}
          </div>
        </div>
      </div>

      {brief.respect.length ? (
        <div className="card">
          <div className="card-head"><h2>Abilities to play around</h2></div>
          <div className={`grid ${compact ? '' : 'cols-2'}`}>
            {brief.respect.map((a, i) => (
              <div className="ability" key={i}>
                {a.icon ? <img src={a.icon} alt="" loading="lazy" /> : <span className="ci" style={{ width: 40, height: 40 }} />}
                <div>
                  <div className="row wrap" style={{ gap: 8 }}>
                    <strong>{a.name}</strong><Chip>{champ(a.championId)?.name} {a.slot}</Chip>{a.cooldown ? <span className="small faint num">{a.cooldown}</span> : null}
                  </div>
                  <p className="muted" style={{ marginTop: 3 }}>{a.text}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <div className={`grid ${compact ? '' : 'cols-2'}`}>
        {brief.doThis.length ? (
          <div className="card">
            <div className="card-head"><h2>Against {opp?.name}</h2></div>
            <ul className="plain good">{brief.doThis.map((t, i) => <li key={i}><span>{t}</span></li>)}</ul>
            {brief.avoid.length ? (<><div className="eyebrow" style={{ margin: '16px 0 8px' }}>Avoid</div><ul className="plain bad">{brief.avoid.map((t, i) => <li key={i}><span>{t}</span></li>)}</ul></>) : null}
          </div>
        ) : null}
        <div className="card">
          <div className="card-head"><h2>Playing {me?.name}</h2></div>
          <ul className="plain">{brief.asYou.map((t, i) => <li key={i}><span>{t}</span></li>)}</ul>
          <div className="eyebrow" style={{ margin: '16px 0 6px' }}>In teamfights</div>
          <p className="muted">{brief.teamfight}</p>
        </div>
      </div>

      {brief.threats.length ? (
        <div className="card">
          <div className="card-head"><h2>The rest of their team</h2></div>
          <div className="stack">
            {brief.threats.map((t) => (
              <div className="row" key={t.championId} style={{ alignItems: 'flex-start' }}>
                <ChampIcon id={t.championId} size={34} />
                <div><strong>{champ(t.championId)?.name}</strong>{t.role ? <span className="faint small"> · {ROLE_LABEL[t.role]}</span> : null}<p className="muted">{t.text}</p></div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {(brief.build.notes.length || brief.build.items.length || brief.build.keystones.length) ? (
        <div className="card">
          <div className="card-head"><h2>Build notes</h2>{brief.build.sample ? <span className="small faint">From {brief.build.sample} sampled games</span> : null}</div>
          <div className="stack">
            {brief.build.notes.map((n, i) => <Note key={i} tone={n.tone}>{n.text}</Note>)}
            {brief.build.keystones.length || brief.build.items.length ? (
              <div className="row wrap" style={{ gap: 16, marginTop: 4 }}>
                {brief.build.keystones.map((k) => (
                  <div className="row small" key={k.perkId} style={{ gap: 6 }}>
                    {data?.runes[k.perkId] ? <img className="icon-sm" src={data.runes[k.perkId].icon} alt="" /> : null}
                    <span>{data?.runes[k.perkId]?.name ?? 'Keystone'}</span><span className="faint num">{pct(k.pickRate)} picked</span>
                  </div>
                ))}
                {brief.build.items.map((it) => (
                  <div className="row small" key={it.itemId} style={{ gap: 6 }} title={`${pct(it.pickRate)} of games, ${pct(it.winRate)} wins`}>
                    {data?.items[it.itemId] ? <img className="icon-sm" src={data.items[it.itemId].icon} alt="" /> : null}
                    <span>{data?.items[it.itemId]?.name ?? 'Item'}</span>
                  </div>
                ))}
              </div>
            ) : <p className="small faint">Popular runes and items appear here once current-patch games have been sampled.</p>}
          </div>
        </div>
      ) : null}

      {comp?.winCondition ? (
        <div className="card"><div className="card-head"><h2>How your team wins</h2><Chip tone="accent">{comp.ally.identity} vs {comp.enemy.identity}</Chip></div><p className="muted">{comp.winCondition}</p></div>
      ) : null}

      {brief.caveats.length ? <div className="small faint">{brief.caveats.join(' ')}</div> : null}
    </div>
  );
}
