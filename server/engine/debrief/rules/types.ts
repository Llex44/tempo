import type { CategoryId, ChampionProfile, Insight, RoleBenchmarks } from '../../../../shared/types.ts';
import type { GameMetrics } from '../metrics.ts';

/** A rule's output before shaping. */
export interface Candidate extends Insight {
  polarity: 'good' | 'bad';
  /** Two candidates with the same topic are about the same thing; only the strongest survives. */
  topic: string;
  /** Tie-break within an impact level (bigger = more important). */
  weight: number;
}

export interface RuleEnv {
  m: GameMetrics;
  bench: RoleBenchmarks;
  name: (championKey: number) => string;
  profile: (championKey: number) => ChampionProfile | null;
  itemName: (itemId: number) => string;
  isCompletedItem: (itemId: number) => boolean;
  /** Subject's champion name. */
  you: string;
  /** Lane opponent's champion name, or null. */
  oppName: string | null;
  /** Human role label, e.g. "Mid". */
  roleLabel: string;
}

export type Rule = (env: RuleEnv) => Candidate | Candidate[] | null;

type Base = { id: string; category: CategoryId; impact: 1 | 2 | 3; title: string; detail: string; topic: string; weight?: number; at?: number[] };

export function good(b: Base): Candidate {
  return { id: b.id, category: b.category, impact: b.impact, title: b.title, detail: b.detail, tip: '', polarity: 'good', topic: b.topic, weight: b.weight ?? 0, ...(b.at && b.at.length ? { at: b.at } : {}) };
}

export function bad(b: Base & { tip: string; drill?: string }): Candidate {
  return {
    id: b.id, category: b.category, impact: b.impact, title: b.title, detail: b.detail, tip: b.tip,
    ...(b.drill ? { drill: b.drill } : {}),
    polarity: 'bad', topic: b.topic, weight: b.weight ?? 0, ...(b.at && b.at.length ? { at: b.at } : {}),
  };
}

export function isLaner(env: RuleEnv): boolean {
  const r = env.m.role;
  return r === 'TOP' || r === 'MIDDLE' || r === 'BOTTOM';
}

export function isSupport(env: RuleEnv): boolean {
  return env.m.role === 'UTILITY';
}

export function isJungle(env: RuleEnv): boolean {
  return env.m.role === 'JUNGLE';
}

/** Tanky frontliners are not judged on damage share. */
export function isTank(env: RuleEnv): boolean {
  const p = env.profile(env.m.me.championId);
  if (!p) return false;
  const primary = p.archetypes[0];
  return primary === 'VANGUARD' || primary === 'WARDEN' || (p.traits.tankiness >= 3 && p.traits.burst <= 1 && p.traits.dps <= 1);
}

/** A matchup-specific line from the opponent's profile, when one exists. */
export function matchupTip(env: RuleEnv, pick: (tips: string[]) => string | undefined = (t) => t[0]): string | null {
  const opp = env.m.opp;
  if (!opp || !env.oppName) return null;
  const p = env.profile(opp.championId);
  // Lines about what to pick or ban are for champion select, not for reviewing a game.
  const playable = (p?.counterTips ?? []).filter((t) => !/^(pick|ban|draft|choose)\b/i.test(t.trim()));
  const tip = playable.length ? pick(playable) : undefined;
  return tip ? `Against ${env.oppName}: ${tip}` : null;
}
