/**
 * Post-game debrief: entry point. Pure function from a GameRecord to a Debrief for one player.
 *
 *   metrics.ts   numbers extracted from the record and timeline
 *   geometry.ts  map zones
 *   rules/       one file per category, each rule emits candidate insights
 *   scoring.ts   category and overall scores
 *   story.ts     headline, summary, moments, swings
 *   stats.ts     stat table
 *   format.ts    wording helpers
 */
import type {
  ChampionProfile, Debrief, GameRecord, Goal, Insight, Role, RoleBenchmarks,
} from '../../../shared/types.ts';
import { ROLE_LABEL } from '../../../shared/types.ts';
import { evaluateGoal, goalMetricsFrom } from '../goals.ts';
import { defaultBenchmarks, neutralBenchmarks, normalizeBenchmarks } from './benchmarks.ts';
import { computeMetrics, findSubject, type GameMetrics } from './metrics.ts';
import { runRules, type Candidate, type RuleEnv } from './rules/index.ts';
import { isTank } from './rules/types.ts';
import { scoreCategories } from './scoring.ts';
import { buildStats } from './stats.ts';
import { buildMoments, headline, summary } from './story.ts';

export { defaultBenchmarks } from './benchmarks.ts';
export { classifyZone, relativeZone } from './geometry.ts';

/** Bump when rules or scoring change so stored debriefs can be rebuilt. */
export const ENGINE_VERSION = 3;

export interface DebriefContext {
  benchmarks: RoleBenchmarks | null;
  goals: Goal[];
  championName: (championKey: number) => string;
  itemName: (itemId: number) => string;
  isCompletedItem: (itemId: number) => boolean;
  profile: (championKey: number) => ChampionProfile | null;
}

const MAX_PER_LIST = 4;
const ALWAYS_SHOW = ['no_control_wards'];

/** How much fixing this would move the next game. Deaths and laning fundamentals first. */
const FOCUS_PRIORITY: Record<string, number> = {
  early_solo_deaths: 7, early_gank_deaths: 6, isolated_deaths: 6, death_before_objective: 6, many_deaths: 5,
  tilt_deaths: 5, lane_cs_deficit: 5, cs_at_10_low: 4, lane_gold_deficit: 4, low_early_impact: 4,
  cs_per_min_low: 4, midgame_farm_drop: 3, shutdown_given: 3, long_time_dead: 3, lane_xp_deficit: 3,
  support_income_low: 3, support_item_slow: 3, gold_sitting: 2,
  no_control_wards: 2, vision_low: 2, kill_participation_low: 2, missed_objectives: 2, objectives_conceded: 2,
};

function focusScore(c: Candidate, role: Role | null): number {
  let p = FOCUS_PRIORITY[c.id] ?? 1;
  if (role === 'UTILITY' && (c.id === 'vision_low' || c.id === 'no_control_wards')) p += 3;
  if (role === 'JUNGLE' && (c.id === 'missed_objectives' || c.id === 'objectives_conceded')) p += 2;
  return c.impact * 10 + p + Math.min(2, c.weight / 10);
}

function toInsight(c: Candidate): Insight {
  const { polarity: _p, topic: _t, weight: _w, ...rest } = c;
  return rest;
}

/** Sort by impact, keep one insight per topic across both lists, cap each list. */
export function shapeInsights(cands: Candidate[]): { wentWell: Candidate[]; toImprove: Candidate[] } {
  const sorted = [...cands].sort((a, b) => b.impact - a.impact || b.weight - a.weight);
  const topics = new Set<string>();
  const wentWell: Candidate[] = [];
  const toImprove: Candidate[] = [];
  for (const c of sorted) {
    if (topics.has(c.topic)) continue;
    const list = c.polarity === 'good' ? wentWell : toImprove;
    if (list.length >= MAX_PER_LIST) continue;
    topics.add(c.topic);
    list.push(c);
  }
  // Some findings are always worth saying, even in a game with bigger problems.
  for (const id of ALWAYS_SHOW) {
    const c = sorted.find((x) => x.id === id);
    if (!c || toImprove.includes(c)) continue;
    const clash = toImprove.findIndex((x) => x.topic === c.topic);
    if (clash >= 0) continue;
    if (toImprove.length >= MAX_PER_LIST) toImprove.pop();
    toImprove.push(c);
  }
  toImprove.sort((a, b) => b.impact - a.impact || b.weight - a.weight);
  return { wentWell, toImprove };
}

function qualityNotes(game: GameRecord, m: GameMetrics, benchSample: number | null): string[] {
  const notes: string[] = [];
  if (!m.hasTimeline) {
    notes.push('No timeline for this game, so lane matchups, death locations and objective timing are not analysed.');
    if (m.csAt10 !== null) notes.push('CS at 10:00 comes from the end-of-game summary.');
  }
  if (!m.role) notes.push('Your role is unknown, so role-specific rules and the lane opponent are skipped.');
  else if (!m.opp) notes.push('No lane opponent could be identified, so head-to-head comparisons are skipped.');
  if (game.source === 'lcu') {
    const missing: string[] = [];
    if (m.me.soloKills === null) missing.push('solo kills');
    if (m.me.turretPlates === null) missing.push('turret plates');
    if (m.me.csAt10 === null && !m.hasTimeline) missing.push('CS at 10:00');
    if (m.me.enemyJungleCs === null && m.role === 'JUNGLE') missing.push('enemy jungle CS');
    if (missing.length) notes.push(`The League client does not report ${missing.join(', ')}, so those checks are skipped.`);
  }
  if (benchSample === null || benchSample === 0) {
    notes.push('Comparisons use built-in averages for your role until enough live games are sampled.');
  }
  return notes;
}

export function buildDebrief(game: GameRecord, puuid: string, ctx: DebriefContext): Debrief | null {
  if (game.remake || game.durationSec < 300) return null;
  const me = findSubject(game, puuid);
  if (!me) return null;

  const m = computeMetrics(game, me);
  const bench = ctx.benchmarks
    ? normalizeBenchmarks(ctx.benchmarks)
    : me.role ? defaultBenchmarks(me.role) : neutralBenchmarks();
  const env: RuleEnv = {
    m, bench,
    name: ctx.championName,
    profile: ctx.profile,
    itemName: ctx.itemName,
    isCompletedItem: ctx.isCompletedItem,
    you: ctx.championName(me.championId),
    oppName: m.opp ? ctx.championName(m.opp.championId) : null,
    roleLabel: me.role ? ROLE_LABEL[me.role] : 'player',
  };

  const cands = runRules(env);
  const shaped = shapeInsights(cands);
  const focusCand = shaped.toImprove.length
    ? [...shaped.toImprove].sort((a, b) => focusScore(b, m.role) - focusScore(a, m.role))[0]
    : null;
  const { categories, overall } = scoreCategories(m, bench, isTank(env));
  const focus = focusCand ? toInsight(focusCand) : null;

  const goalMetrics = goalMetricsFrom(m);
  const goalResults = ctx.goals.filter((g) => g.active).map((g) => evaluateGoal(g, goalMetrics));

  return {
    gameId: game.id,
    engineVersion: ENGINE_VERSION,
    subject: {
      participantId: me.participantId, championId: me.championId, championName: env.you, role: me.role, win: me.win,
      kills: me.kills, deaths: me.deaths, assists: me.assists, cs: me.cs, durationSec: game.durationSec,
    },
    opponent: m.opp ? { participantId: m.opp.participantId, championId: m.opp.championId, championName: env.oppName ?? '' } : null,
    headline: headline(m, overall.score),
    summary: summary(m, env.you, env.oppName, categories, focus),
    overall,
    categories,
    wentWell: shaped.wentWell.map(toInsight),
    toImprove: shaped.toImprove.map(toInsight),
    focus,
    moments: buildMoments(m, ctx.championName, ctx.itemName, ctx.isCompletedItem),
    charts: {
      goldDiff: m.teamGoldDiff,
      cs: m.csSeries,
    },
    stats: buildStats(m, bench),
    goalResults,
    dataQuality: {
      hasTimeline: m.hasTimeline,
      source: game.source,
      notes: qualityNotes(game, m, ctx.benchmarks ? ctx.benchmarks.sample : null),
    },
  };
}
