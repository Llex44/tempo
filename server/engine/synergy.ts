/**
 * How two champions on the same team work together. Knowledge comes from the profiles (kit shape and power
 * curve); sampled results for the pair are blended in when the meta sample has enough of them.
 *
 * Three kinds of pairing, strongest first: the bot lane (the two play one lane together for ten minutes), the
 * jungler with a laner (ganks and river fights), and any other two teammates (teamfights only).
 */
import type { ChampionProfile, ChampionStatic, MetaProvider, Role } from '../../shared/types.ts';

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const has = (p: ChampionProfile, ...a: string[]) => p.archetypes.some((x) => a.includes(x));

const engager = (p: ChampionProfile) => p.traits.engage >= 2 && p.traits.hardCC >= 2;
const followUp = (p: ChampionProfile) => p.traits.burst >= 2 || p.traits.allIn >= 2;
const hyperCarry = (p: ChampionProfile) => has(p, 'MARKSMAN') && p.power.late >= 4;
const protector = (p: ChampionProfile) => p.traits.peel >= 2 && (has(p, 'ENCHANTER', 'WARDEN') || p.traits.sustain >= 2);
const poker = (p: ChampionProfile) => p.traits.poke >= 2;
const strongEarly = (p: ChampionProfile) => p.power.early >= 4;
const weakEarly = (p: ChampionProfile) => p.power.early <= 2;
const scaler = (p: ChampionProfile) => weakEarly(p) && p.power.late >= 4;
const diver = (p: ChampionProfile) => has(p, 'DIVER', 'ASSASSIN', 'VANGUARD');
const aoeMage = (p: ChampionProfile) => p.traits.burst >= 2 && has(p, 'BURST_MAGE', 'BATTLE_MAGE', 'CONTROL_MAGE');

export type PairKind = 'LANE' | 'JUNGLE' | 'TEAM';

export function pairKind(a: Role | null, b: Role | null): PairKind {
  if ((a === 'BOTTOM' && b === 'UTILITY') || (a === 'UTILITY' && b === 'BOTTOM')) return 'LANE';
  if (a !== b && (a === 'JUNGLE' || b === 'JUNGLE')) return 'JUNGLE';
  return 'TEAM';
}

export interface Member { champ: ChampionStatic; profile: ChampionProfile; role: Role | null }

export interface PairRead {
  kind: PairKind;
  partner: ChampionStatic;
  /** −1 (work against each other) … 1 (made for each other). */
  score: number;
  /** A few words naming the pairing, e.g. "Kill lane". Empty when nothing stands out. */
  label: string;
  /** One sentence, written about the two champions by name. Empty when nothing stands out. */
  text: string;
  /** Sampled results of the pair, when there are enough. */
  winRate: number | null;
  games: number;
}

type Hit = { score: number; label: string; text: string };

/** Bot lane. `s` is the support, `c` the carry. */
function lanePatterns(s: Member, c: Member): Hit[] {
  const S = s.champ.name; const C = c.champ.name; const sp = s.profile; const cp = c.profile;
  const out: Hit[] = [];
  if (engager(sp) && (followUp(cp) || strongEarly(cp))) out.push({ score: 0.6, label: 'Kill lane', text: `${S} starts the fight and ${C} has the damage to finish it, so the lane can win all-ins early.` });
  if (has(sp, 'CATCHER') && !engager(sp) && followUp(cp)) out.push({ score: 0.5, label: 'Pick lane', text: `One catch from ${S} is a kill with ${C}'s damage behind it.` });
  if (protector(sp) && hyperCarry(cp)) out.push({ score: 0.55, label: 'Protect the carry', text: `${S} keeps ${C} alive through lane and through late fights, which is exactly where ${C} wins games.` });
  if (poker(sp) && (poker(cp) || cp.range === 'LONG')) out.push({ score: 0.45, label: 'Poke lane', text: `${S} and ${C} both hit from range, so the enemy is low before any all-in can start.` });
  if (sp.traits.sustain >= 2 && scaler(cp) && !protector(sp)) out.push({ score: 0.3, label: 'Safe scaling', text: `${S}'s healing lets ${C} farm through a weak early game.` });

  if (engager(sp) && scaler(cp) && cp.traits.allIn <= 1) out.push({ score: -0.4, label: 'Mixed plans', text: `${S} wants to fight early while ${C} wants to farm and scale, so the lane pulls in two directions.` });
  if (!engager(sp) && !has(sp, 'CATCHER') && strongEarly(cp) && cp.traits.allIn >= 2 && cp.power.late <= 3) out.push({ score: -0.3, label: 'No engage', text: `${C} needs someone to start fights while it is strong early, and ${S} cannot.` });
  if (weakEarly(sp) && weakEarly(cp)) out.push({ score: -0.35, label: 'Weak early lane', text: `${S} and ${C} are both weak early, so expect to be pushed under tower and dived.` });
  if (sp.traits.peel <= 1 && sp.traits.hardCC <= 1 && cp.traits.mobility === 0 && cp.traits.tankiness === 0) out.push({ score: -0.25, label: 'No protection', text: `Nothing in the lane stops a dive on ${C}: ${S} has no real peel.` });
  return out;
}

/** Jungler `j` with a laner `l`. */
function junglePatterns(j: Member, l: Member): Hit[] {
  const J = j.champ.name; const L = l.champ.name; const jp = j.profile; const lp = l.profile;
  const out: Hit[] = [];
  if (lp.traits.hardCC >= 2 && followUp(jp)) out.push({ score: 0.4, label: 'Gank setup', text: `${L}'s crowd control holds a target in place for ${J}, so ganks on that lane land.` });
  if (jp.traits.hardCC >= 2 && followUp(lp) && lp.traits.hardCC < 2) out.push({ score: 0.35, label: 'Gank follow-up', text: `${J} brings the crowd control and ${L} brings the damage, so a gank is usually a kill.` });
  if (strongEarly(jp) && strongEarly(lp)) out.push({ score: 0.35, label: 'Early pressure', text: `${J} and ${L} are both strong early: they can take river fights and invade together.` });
  if (engager(jp) && aoeMage(lp)) out.push({ score: 0.3, label: 'Engage and follow', text: `${J}'s engage groups targets for ${L}'s damage.` });
  if (scaler(jp) && scaler(lp)) out.push({ score: -0.3, label: 'Slow start', text: `${J} and ${L} both need time, so nobody holds the early game around them.` });
  return out;
}

/** Two teammates who only meet in fights. `a` is the champion being judged. */
function teamPatterns(a: Member, b: Member): Hit[] {
  const A = a.champ.name; const B = b.champ.name; const ap = a.profile; const bp = b.profile;
  const out: Hit[] = [];
  if (engager(ap) && aoeMage(bp)) out.push({ score: 0.4, label: 'Engage and follow', text: `${A}'s engage sets up ${B}'s damage.` });
  if (aoeMage(ap) && engager(bp)) out.push({ score: 0.4, label: 'Engage and follow', text: `${B}'s engage sets up ${A}'s damage.` });
  if (protector(ap) && hyperCarry(bp)) out.push({ score: 0.45, label: 'Protect the carry', text: `${A} keeps ${B} alive in fights.` });
  if (hyperCarry(ap) && (protector(bp) || bp.traits.tankiness >= 3)) out.push({ score: 0.4, label: 'Front to back', text: `${B} gives ${A} the space to deal damage from the back.` });
  if (diver(ap) && diver(bp)) out.push({ score: 0.35, label: 'Dive together', text: `${A} and ${B} go in at the same time, which gives the enemy backline two threats to answer at once.` });
  if (diver(ap) && bp.traits.engage === 0 && bp.traits.poke >= 2 && bp.range === 'LONG') out.push({ score: -0.15, label: 'Split plans', text: `${A} wants to dive in while ${B} wants to poke from range.` });
  return out;
}

/** Read one pairing. `a` is the champion being judged, `b` the ally. */
export function pairSynergy(a: Member, b: Member, meta?: MetaProvider): PairRead {
  const kind = pairKind(a.role, b.role);
  let hits: Hit[];
  if (kind === 'LANE') hits = a.role === 'UTILITY' ? lanePatterns(a, b) : lanePatterns(b, a);
  else if (kind === 'JUNGLE') hits = a.role === 'JUNGLE' ? junglePatterns(a, b) : junglePatterns(b, a);
  else hits = teamPatterns(a, b);
  // A generated profile is a guess from tags, not a read of the kit: say nothing rather than something wrong.
  if (a.profile.generated || b.profile.generated) hits = [];

  const best = hits.filter((h) => h.score > 0).sort((x, y) => y.score - x.score)[0];
  const worst = hits.filter((h) => h.score < 0).sort((x, y) => x.score - y.score)[0];
  let score = clamp((best?.score ?? 0) + (worst?.score ?? 0), -1, 1);
  let lead: Hit | undefined = best && worst ? (best.score >= -worst.score ? best : worst) : best ?? worst;

  let winRate: number | null = null;
  let games = 0;
  if (meta && a.role && b.role && kind !== 'TEAM') {
    const stat = meta.duo(a.champ.key, a.role, b.champ.key, b.role);
    if (stat && stat.games >= 10) {
      winRate = stat.winRate; games = stat.games;
      const fromData = clamp((stat.winRate - 0.5) / 0.07, -1, 1);
      const w = stat.games / (stat.games + 40);
      score = (1 - w) * score + w * fromData;
      // Results that disagree with the kit read win the wording once there are enough of them.
      if (lead && Math.sign(lead.score) !== Math.sign(score) && Math.abs(score) >= 0.1) lead = undefined;
    }
  }
  const sample = winRate !== null ? `${(winRate * 100).toFixed(0)}% together over ${games} sampled games` : '';
  const text = lead ? `${lead.text}${sample ? ` (${sample}.)` : ''}`
    : sample && Math.abs(score) >= 0.1 ? `${a.champ.name} and ${b.champ.name} win ${sample}.` : '';
  const label = lead?.label ?? (text ? (score > 0 ? 'Winning pair' : 'Losing pair') : '');
  return { kind, partner: b.champ, score, label, text, winRate, games };
}

const KIND_WEIGHT: Record<PairKind, number> = { LANE: 1, JUNGLE: 0.6, TEAM: 0.35 };

export interface SynergyRead {
  /** −1…1 over the whole team, lane partner first. Null when no teammate has shown a champion. */
  score: number | null;
  /** The pairings worth mentioning, most important first. */
  pairs: PairRead[];
}

/** How a champion fits with the teammates shown so far. */
export function teamSynergy(me: Member, allies: Member[], meta?: MetaProvider): SynergyRead {
  if (!allies.length) return { score: null, pairs: [] };
  const reads = allies.map((b) => pairSynergy(me, b, meta));
  const weighted = reads.map((r) => ({ r, v: r.score * KIND_WEIGHT[r.kind] })).sort((x, y) => Math.abs(y.v) - Math.abs(x.v));
  // The lane partner and the jungler always count; of the rest, only the two that matter most.
  let total = 0; let team = 0;
  for (const { r, v } of weighted) {
    if (r.kind === 'TEAM') { if (team >= 2) continue; team++; }
    total += v;
  }
  return { score: clamp(total, -1, 1), pairs: weighted.filter((x) => x.r.text).map((x) => x.r) };
}
