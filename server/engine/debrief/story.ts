/** The game's story: gold swings, headline, summary and key moments. */
import type { CategoryScore, Insight, KeyMoment } from '../../../shared/types.ts';
import { cap, fmtGold, fmtTime, joinList, OBJECTIVE_LABEL } from './format.ts';
import { zonePhrase } from './geometry.ts';
import { participant, type GameMetrics } from './metrics.ts';

const MIN = 60_000;

export interface Swing {
  /** Minute at which the swing window ends. */
  min: number;
  /** Team gold change over the window (positive = your team gained). */
  delta: number;
  window: number;
}

/** Biggest 2-minute changes in team gold difference, at least 4 minutes apart. */
export function findSwings(m: GameMetrics, threshold = 1500, max = 3): Swing[] {
  const g = m.teamGoldDiff;
  const window = 2;
  const cands: Swing[] = [];
  for (let i = window; i < g.length; i++) {
    const delta = g[i].team - g[i - window].team;
    if (Math.abs(delta) >= threshold) cands.push({ min: i, delta, window });
  }
  cands.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  const out: Swing[] = [];
  for (const c of cands) {
    if (out.length >= max) break;
    if (out.some((o) => Math.abs(o.min - c.min) < 4)) continue;
    out.push(c);
  }
  return out.sort((a, b) => a.min - b.min);
}

export interface GameArc {
  maxLead: number;
  maxLeadMin: number;
  maxDeficit: number;
  maxDeficitMin: number;
  comeback: boolean;
  thrown: boolean;
}

export function gameArc(m: GameMetrics): GameArc | null {
  const g = m.teamGoldDiff;
  if (g.length < 5) return null;
  let maxLead = 0, maxLeadMin = 0, maxDeficit = 0, maxDeficitMin = 0;
  for (const p of g) {
    if (p.team > maxLead) { maxLead = p.team; maxLeadMin = p.min; }
    if (p.team < maxDeficit) { maxDeficit = p.team; maxDeficitMin = p.min; }
  }
  return {
    maxLead, maxLeadMin, maxDeficit, maxDeficitMin,
    comeback: m.me.win && maxDeficit <= -3000,
    thrown: !m.me.win && maxLead >= 3000,
  };
}

export function headline(m: GameMetrics, overall: number): string {
  const win = m.me.win;
  const arc = gameArc(m);
  const snap = m.laneMid;
  const lanePlayer = m.role && m.role !== 'JUNGLE' && m.opp;
  const laneWon = !!(lanePlayer && snap && snap.goldDiff >= 800);
  const laneLost = !!(lanePlayer && snap && snap.goldDiff <= -800);
  if (arc) {
    if (arc.comeback) return `Came back from ${fmtGold(arc.maxDeficit)} down`;
    if (arc.thrown) return `Led by ${fmtGold(arc.maxLead)}, lost the game`;
    if (!win && laneWon) return 'Won lane, lost the map';
    if (win && laneLost) return 'Lost lane, won the game';
    if (!win && overall >= 65) return 'Strong game in a loss';
    if (win && arc.maxDeficit > -1000 && arc.maxLead >= 2000) return 'Clean win from ahead';
    if (!win && arc.maxLead < 1000 && arc.maxDeficit <= -2000) {
      const behindAt = m.teamGoldDiff.find((p) => p.team <= -1500)?.min ?? 99;
      return behindAt <= 20 ? 'Fell behind early, never recovered' : 'Even early, lost the late game';
    }
    if (win && overall >= 65) return 'Strong game, solid win';
    return win ? 'Close game, won late' : 'Close game, lost late';
  }
  if (!win && overall >= 65) return 'Strong game in a loss';
  if (win && overall >= 65) return 'Strong game, solid win';
  if (win && overall < 45) return 'Won despite a rough game';
  if (!win && overall < 45) return 'Tough game with clear lessons';
  return win ? 'Solid win' : 'Even game, lost';
}

function lowerFirst(s: string): string {
  return s.length > 1 && s[1] === s[1].toLowerCase() ? s[0].toLowerCase() + s.slice(1) : s;
}

export function summary(m: GameMetrics, you: string, oppName: string | null, categories: CategoryScore[], focus: Insight | null): string {
  const me = m.me;
  const s: string[] = [];
  s.push(`You ${me.win ? 'won' : 'lost'} as ${you}${oppName ? ` against ${oppName}` : ''}, going ${me.kills}/${me.deaths}/${me.assists} in ${fmtTime(m.game.durationSec * 1000)}.`);
  const parts: string[] = [];
  const snap = m.laneMid;
  if (snap && oppName) {
    const csPart = m.role !== 'UTILITY' && m.role !== 'JUNGLE' && Math.abs(snap.csDiff) >= 5
      ? ` and ${Math.abs(snap.csDiff)} CS ${snap.csDiff > 0 ? 'ahead' : 'behind'}` : '';
    parts.push(Math.abs(snap.goldDiff) < 300
      ? `You were even with ${oppName} at ${snap.min}:00`
      : `You were ${fmtGold(snap.goldDiff)} ${snap.goldDiff > 0 ? 'ahead of' : 'behind'} ${oppName} at ${snap.min}:00${csPart}`);
  }
  const arc = gameArc(m);
  if (arc) {
    if (arc.comeback) parts.push(`your team was down ${fmtGold(arc.maxDeficit)} at ${arc.maxDeficitMin}:00 and came back`);
    else if (arc.thrown) parts.push(`your team led by ${fmtGold(arc.maxLead)} at ${arc.maxLeadMin}:00 and the lead slipped away`);
    else if (arc.maxLead >= 2000 && me.win) parts.push(`your team built a lead of up to ${fmtGold(arc.maxLead)}`);
    else if (arc.maxDeficit <= -2000 && !me.win) parts.push(`your team fell up to ${fmtGold(arc.maxDeficit)} behind`);
  }
  if (parts.length) s.push(`${cap(parts.join(', and '))}.`);
  const best = [...categories].sort((a, b) => b.score - a.score)[0];
  if (focus) s.push(`Your strongest area was ${best.label.toLowerCase()}; the main thing to work on: ${lowerFirst(focus.title)}.`);
  else if (best) s.push(`Your strongest area was ${best.label.toLowerCase()} (${best.grade}).`);
  return s.join(' ');
}

type Cand = KeyMoment & { prio: number };

export function buildMoments(
  m: GameMetrics,
  name: (championKey: number) => string,
  itemName: (itemId: number) => string,
  isCompletedItem: (itemId: number) => boolean,
): KeyMoment[] {
  if (!m.hasTimeline) return [];
  const me = m.me;
  const pid = me.participantId;
  const champ = (id: number) => {
    const p = participant(m, id);
    return p ? name(p.championId) : 'a minion or tower';
  };
  const isAlly = (id: number) => m.allies.some((a) => a.participantId === id);
  const out: Cand[] = [];

  // First blood (when not already the subject's own kill or death)
  const fb = m.firstBlood;
  if (fb && fb.killerId !== pid && fb.victimId !== pid) {
    out.push({ t: fb.t, kind: 'KILL', tone: isAlly(fb.killerId) ? 'good' : 'bad', prio: 4.5,
      title: `First blood: ${champ(fb.killerId)} killed ${champ(fb.victimId)}`,
      detail: fb.assistIds.includes(pid) ? 'You assisted.' : undefined });
  }

  let killN = 0;
  let deathN = 0;
  for (const e of m.allEvents) {
    if (e.type === 'KILL') {
      if (e.killerId === pid) {
        killN++;
        const helpers = e.assistIds.filter(isAlly).map(champ);
        const bits = [cap(zonePhrase(e.x, e.y, me.teamId))];
        bits.push(helpers.length ? `with ${joinList(helpers)}` : 'on your own');
        if (e.shutdown >= 300) bits.push(`collected a ${e.shutdown} gold shutdown`);
        out.push({ t: e.t, kind: 'KILL', tone: 'good', prio: (e === fb ? 5 : killN <= 3 ? 4.2 : 3) + (e.shutdown >= 300 ? 0.5 : 0),
          title: e === fb ? `First blood on ${champ(e.victimId)}` : `You killed ${champ(e.victimId)}`,
          detail: `${bits.join(', ')}.` });
      } else if (e.victimId === pid) {
        deathN++;
        const d = m.deaths.find((x) => x.t === e.t);
        const killers = d && d.enemies.length ? joinList(d.enemies.map(champ)) : champ(e.killerId);
        const bits: string[] = [`Killed by ${killers} ${zonePhrase(e.x, e.y, me.teamId)}`];
        if (d?.enemyObjectiveAfter) bits.push(`the enemy took ${OBJECTIVE_LABEL[d.enemyObjectiveAfter.kind]} ${Math.round((d.enemyObjectiveAfter.t - e.t) / 1000)}s later`);
        if (e.shutdown >= 300) bits.push(`gave up a ${e.shutdown} gold shutdown`);
        if (d?.goldOnHand !== null && d?.goldOnHand !== undefined && d.goldOnHand >= 1500) bits.push(`${fmtGold(d.goldOnHand)} unspent`);
        const title = d?.kind === 'gank' ? 'Died to a gank'
          : d?.kind === 'outnumbered' ? 'Died outnumbered'
            : d?.isolated && d.enemySide ? 'Caught alone'
              : d?.kind === 'solo' ? `Lost a 1v1 to ${killers}` : 'You died';
        out.push({ t: e.t, kind: 'DEATH', tone: 'bad', prio: (e === fb ? 5 : deathN <= 4 ? 4.8 : 3.5) + (d?.enemyObjectiveAfter ? 0.5 : 0),
          title: e === fb ? 'Gave up first blood' : title,
          detail: `${bits.join(', ')}.` });
      } else if (e.assistIds.includes(pid) && !isAlly(e.victimId)) {
        out.push({ t: e.t, kind: 'ASSIST', tone: 'good', prio: 1.5,
          title: `Helped kill ${champ(e.victimId)}`, detail: `${champ(e.killerId)} got the kill.` });
      }
    } else if (e.type === 'OBJECTIVE') {
      const mine = e.teamId === me.teamId;
      const label = OBJECTIVE_LABEL[e.kind] ?? 'an objective';
      const took = e.killerId === pid || e.assistIds.includes(pid);
      const dead = m.deaths.some((d) => e.t >= d.t && e.t <= d.deadUntil);
      const big = e.kind === 'BARON' || e.kind === 'ELDER';
      const base = big ? 5 : e.kind === 'GRUBS' ? 1.8 : 3;
      if (e.kind === 'GRUBS' && out.some((o) => o.kind === 'OBJECTIVE' && o.title.includes('Void Grubs') && e.t - o.t < 90_000)) continue;
      out.push({ t: e.t, kind: 'OBJECTIVE', tone: mine ? 'good' : 'bad', prio: base + (took ? 0.5 : 0),
        title: mine ? `Your team took ${label}` : `The enemy took ${label}`,
        detail: mine ? (took ? 'You took part.' : dead ? 'You were dead at the time.' : 'You were not there.')
          : (dead ? 'You were dead at the time.' : undefined) });
    } else if (e.type === 'BUILDING') {
      const mine = e.teamId !== me.teamId; // teamId lost the building
      const took = e.killerId === pid || e.assistIds.includes(pid);
      const laneName = e.lane === 'TOP' ? 'top' : e.lane === 'MID' ? 'mid' : 'bot';
      const what = e.kind === 'INHIBITOR' ? `${laneName} inhibitor` : `${laneName} ${e.tier ? `${e.tier.toLowerCase()} ` : ''}tower`;
      out.push({ t: e.t, kind: 'TOWER', tone: mine ? 'good' : 'bad',
        prio: (e.kind === 'INHIBITOR' ? 3 : 1.6) + (took ? 1 : 0) + (m.laneTowers[0] === e ? 1 : 0),
        title: mine ? `Your team destroyed the ${what}` : `You lost the ${what}`,
        detail: mine && took ? 'You took part.' : undefined });
    } else if (e.type === 'ITEM' && e.participantId === pid && e.action === 'BUY' && isCompletedItem(e.itemId)) {
      const n = out.filter((o) => o.kind === 'ITEM').length;
      if (n < 3) out.push({ t: e.t, kind: 'ITEM', tone: 'neutral', prio: n === 0 ? 3 : 2, title: `Finished ${itemName(e.itemId)}` });
    }
  }

  for (const snap of [m.lane10, m.laneMid]) {
    if (!snap || !m.opp) continue;
    const oppName = name(m.opp.championId);
    const showCs = m.role !== 'UTILITY' && m.role !== 'JUNGLE';
    const tone = snap.goldDiff >= 300 ? 'good' : snap.goldDiff <= -300 ? 'bad' : 'neutral';
    const g = Math.abs(snap.goldDiff) < 100 ? 'even gold' : `${snap.goldDiff > 0 ? 'up' : 'down'} ${fmtGold(snap.goldDiff)}`;
    const cs = showCs ? (snap.csDiff === 0 ? ', even CS' : `, ${snap.csDiff > 0 ? 'up' : 'down'} ${Math.abs(snap.csDiff)} CS`) : '';
    out.push({ t: snap.min * MIN, kind: 'LANE', tone, prio: 6,
      title: `${snap.min}:00: ${g}${cs} on ${oppName}`,
      detail: showCs ? `${snap.myCs} CS to ${snap.oppCs}.` : `Levels ${snap.levelDiff === 0 ? 'even' : `${Math.abs(snap.levelDiff)} ${snap.levelDiff > 0 ? 'ahead' : 'behind'}`}.` });
  }

  for (const sw of findSwings(m)) {
    const from = (sw.min - sw.window) * MIN;
    const to = sw.min * MIN;
    const ev = m.allEvents.filter((e) => e.t > from && e.t <= to);
    const ourKills = ev.filter((e) => e.type === 'KILL' && isAlly(e.killerId)).length;
    const theirKills = ev.filter((e) => e.type === 'KILL' && !isAlly(e.killerId) && isAlly(e.victimId)).length;
    const objs = ev.filter((e) => e.type === 'OBJECTIVE').map((e) => (e.type === 'OBJECTIVE' ? OBJECTIVE_LABEL[e.kind] : ''));
    const why: string[] = [];
    if (ourKills || theirKills) why.push(`kills ${ourKills} to ${theirKills}`);
    if (objs.length) why.push(joinList([...new Set(objs)]));
    out.push({ t: to, kind: 'SWING', tone: sw.delta > 0 ? 'good' : 'bad', prio: 4,
      title: `${sw.delta > 0 ? 'Your team' : 'The enemy'} gained ${fmtGold(sw.delta)} in ${sw.window} minutes`,
      detail: why.length ? `${cap(why.join(', '))}.` : undefined });
  }

  const picked = out.length <= 16 ? out : [...out].sort((a, b) => b.prio - a.prio).slice(0, 16);
  return picked
    .sort((a, b) => a.t - b.t)
    .map(({ prio: _p, ...k }) => (k.detail === undefined ? { t: k.t, kind: k.kind, tone: k.tone, title: k.title } : k));
}
