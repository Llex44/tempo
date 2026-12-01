/**
 * Trends across recent games: per-game series, per-champion and per-role summaries, recurring
 * weaknesses and strengths, and suggested goals. Input entries are newest first; `series` is
 * returned oldest first so it can be charted left to right.
 */
import type {
  CategoryId, Debrief, GameRecord, GoalMetric, Insight, Role, TrendsReport,
} from '../../shared/types.ts';
import { CATEGORY_IDS } from '../../shared/types.ts';
import { computeMetrics, findSubject } from './debrief/metrics.ts';
import { GOAL_TEMPLATES, goalLabel, goalMetricsFrom, type GoalMetrics } from './goals.ts';

type Entry = { game: GameRecord; debrief: Debrief };

/** Pattern names for recurring insights, independent of any single game's numbers. */
const PATTERN_TITLE: Record<string, string> = {
  early_solo_deaths: 'Dying in lane before 15:00 without a gank',
  early_gank_deaths: 'Getting caught by early ganks',
  lane_cs_deficit: 'Falling behind in CS in lane',
  lane_gold_deficit: 'Falling behind in gold in lane',
  lane_xp_deficit: 'Falling behind in levels in lane',
  lost_lane_tower_early: 'Losing your outer tower early',
  low_early_impact: 'Low involvement in early kills',
  jungle_invaded: 'Losing camps to enemy invades',
  cs_per_min_low: 'Low CS per minute',
  cs_at_10_low: 'Low CS at 10:00',
  midgame_farm_drop: 'Farming drops off after laning',
  support_income_low: 'Low gold income as a support',
  support_item_slow: 'Support item paying out late',
  gold_sitting: 'Sitting on unspent gold',
  kill_participation_low: 'Low kill participation',
  damage_low: 'Low damage output',
  low_damage_for_gold: 'Low damage for the gold you have',
  many_deaths: 'Dying too often',
  long_time_dead: 'Long time spent dead',
  isolated_deaths: 'Getting caught alone on the enemy side',
  death_before_objective: 'Dying right before enemy objectives',
  shutdown_given: 'Giving up shutdown gold',
  tilt_deaths: 'Several deaths in a short window',
  died_with_gold: 'Dying with unspent gold',
  vision_low: 'Low vision score',
  no_control_wards: 'Not buying control wards',
  few_control_wards: 'Few control wards',
  few_wards_cleared: 'Rarely clearing enemy wards',
  missed_objectives: 'Missing your team\'s objectives',
  objectives_conceded: 'Conceding neutral objectives',
  no_tower_pressure: 'No tower pressure',
  lane_cs_lead: 'Out-farming your lane opponent',
  lane_gold_lead: 'Winning lane on gold',
  clean_lane: 'Laning without dying',
  first_blood: 'Getting first blood',
  plates_taken: 'Taking turret plates',
  first_tower_lane: 'Taking the first tower in your lane',
  early_jungle_impact: 'High early kill involvement',
  enemy_jungle_pressure: 'Taking enemy jungle camps',
  cs_per_min_strong: 'Strong CS per minute',
  cs_at_10_strong: 'Strong CS at 10:00',
  support_income_strong: 'Strong gold income as a support',
  support_item_fast: 'Support item paying out early',
  kill_participation_high: 'High kill participation',
  damage_high: 'High damage output',
  multi_kill: 'Multi-kills',
  solo_kills: 'Winning 1v1s',
  efficient_kda: 'Efficient KDA',
  team_utility: 'Strong utility for your team',
  few_deaths: 'Staying alive',
  vision_high: 'Strong vision score',
  control_wards_good: 'Buying control wards',
  wards_cleared: 'Clearing enemy wards',
  objective_participation_high: 'Showing up for objectives',
  objective_control: 'Controlling neutral objectives',
  tower_pressure: 'Taking towers',
};

/** Which goal metric tracks each recurring weakness. */
const INSIGHT_METRIC: Record<string, GoalMetric> = {
  early_solo_deaths: 'soloDeaths',
  early_gank_deaths: 'deathsBefore15',
  lane_gold_deficit: 'deathsBefore15',
  many_deaths: 'deaths',
  tilt_deaths: 'deaths',
  isolated_deaths: 'deaths',
  long_time_dead: 'deaths',
  death_before_objective: 'deaths',
  shutdown_given: 'deaths',
  lane_cs_deficit: 'csAt10',
  cs_at_10_low: 'csAt10',
  cs_per_min_low: 'csPerMin',
  midgame_farm_drop: 'csPerMin',
  vision_low: 'visionPerMin',
  few_wards_cleared: 'visionPerMin',
  no_control_wards: 'controlWards',
  few_control_wards: 'controlWards',
  kill_participation_low: 'killParticipation',
  low_early_impact: 'killParticipation',
  missed_objectives: 'killParticipation',
};

const METRIC_UNIT: Record<GoalMetric, string> = {
  csAt10: 'CS at 10:00',
  csPerMin: 'CS per minute',
  deaths: 'deaths per game',
  deathsBefore15: 'deaths before 15:00',
  visionPerMin: 'vision score per minute',
  controlWards: 'control wards per game',
  killParticipation: '% kill participation',
  soloDeaths: 'solo deaths before 15:00',
};

/** Minimum occurrences for a pattern to count as recurring. */
export function recurringThreshold(n: number): number {
  if (n < 2) return Infinity;
  if (n <= 4) return Math.max(2, Math.ceil(n * 0.5));
  return Math.max(3, Math.ceil(n * 0.3));
}

function avg(xs: number[]): number {
  return xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0;
}

function r1(n: number): number {
  return Math.round(n * 10) / 10;
}

/** A target a bit better than the recent average, rounded to a friendly number. */
export function nextTarget(metric: GoalMetric, recentAvg: number): number {
  switch (metric) {
    case 'csAt10': return Math.ceil((recentAvg + 4) / 5) * 5;
    case 'csPerMin': return Math.ceil((recentAvg + 0.3) * 2) / 2;
    case 'visionPerMin': return Math.ceil(recentAvg * 1.15 * 10) / 10;
    case 'controlWards': return Math.floor(recentAvg) + 1;
    case 'killParticipation': return Math.min(80, Math.ceil((recentAvg + 4) / 5) * 5);
    case 'deaths': return Math.max(2, Math.ceil(recentAvg) - 1);
    case 'deathsBefore15':
    case 'soloDeaths': return Math.max(0, Math.ceil(recentAvg) - 1);
  }
}

interface Occ { idx: number; insight: Insight }

function collect(entries: Entry[], pick: (d: Debrief) => Insight[]): Map<string, Occ[]> {
  const map = new Map<string, Occ[]>();
  entries.forEach((e, idx) => {
    const seen = new Set<string>();
    for (const ins of pick(e.debrief)) {
      if (seen.has(ins.id)) continue;
      seen.add(ins.id);
      const list = map.get(ins.id) ?? [];
      list.push({ idx, insight: ins });
      map.set(ins.id, list);
    }
  });
  return map;
}

export function buildTrends(entries: Entry[], puuid: string): TrendsReport {
  type Row = { e: Entry; gm: GoalMetrics; kills: number; deaths: number; assists: number; role: Role | null; championId: number; win: boolean };
  const rows: Row[] = [];
  for (const e of entries) {
    const me = findSubject(e.game, puuid);
    if (!me) continue;
    const gm = goalMetricsFrom(computeMetrics(e.game, me));
    rows.push({ e, gm, kills: me.kills, deaths: me.deaths, assists: me.assists, role: me.role, championId: me.championId, win: me.win });
  }
  const n = rows.length;
  const wins = rows.filter((r) => r.win).length;
  const score = (r: Row) => r.e.debrief.overall.score;

  const series: TrendsReport['series'] = [...rows].reverse().map((r) => {
    const categories = {} as Record<CategoryId, number>;
    for (const id of CATEGORY_IDS) categories[id] = r.e.debrief.categories.find((c) => c.id === id)?.score ?? 50;
    return {
      gameId: r.e.game.id, startedAt: r.e.game.startedAt, win: r.win, championId: r.championId, role: r.role, score: score(r),
      categories,
      csAt10: r.gm.csAt10, csPerMin: r.gm.csPerMin ?? 0, deaths: r.deaths, deathsBefore15: r.gm.deathsBefore15,
      visionPerMin: r.gm.visionPerMin ?? 0, killParticipation: r.gm.killParticipation ?? 0,
    };
  });

  const champMap = new Map<number, Row[]>();
  for (const r of rows) champMap.set(r.championId, [...(champMap.get(r.championId) ?? []), r]);
  const byChampion: TrendsReport['byChampion'] = [...champMap.entries()].map(([championId, rs]) => ({
    championId,
    games: rs.length,
    wins: rs.filter((r) => r.win).length,
    avgScore: Math.round(avg(rs.map(score))),
    kda: r1(rs.reduce((s, r) => s + r.kills + r.assists, 0) / Math.max(1, rs.reduce((s, r) => s + r.deaths, 0))),
    csPerMin: r1(avg(rs.map((r) => r.gm.csPerMin ?? 0))),
  })).sort((a, b) => b.games - a.games || b.avgScore - a.avgScore);

  const roleMap = new Map<Role, Row[]>();
  for (const r of rows) if (r.role) roleMap.set(r.role, [...(roleMap.get(r.role) ?? []), r]);
  const byRole: TrendsReport['byRole'] = [...roleMap.entries()].map(([role, rs]) => ({
    role, games: rs.length, wins: rs.filter((r) => r.win).length, avgScore: Math.round(avg(rs.map(score))),
  })).sort((a, b) => b.games - a.games);

  const categoryAverages = {} as Record<CategoryId, number>;
  for (const id of CATEGORY_IDS) {
    categoryAverages[id] = n ? Math.round(avg(rows.map((r) => r.e.debrief.categories.find((c) => c.id === id)?.score ?? 50))) : 0;
  }

  const kept = rows.map((r) => r.e);
  const threshold = recurringThreshold(n);
  const half = Math.floor(n / 2);
  const trendOf = (occ: Occ[]): 'improving' | 'worsening' | 'flat' => {
    if (n < 4) return 'flat';
    const newer = occ.filter((o) => o.idx < half).length / half;
    const older = occ.filter((o) => o.idx >= half).length / (n - half);
    if (newer <= older - 0.2) return 'improving';
    if (newer >= older + 0.2) return 'worsening';
    return 'flat';
  };

  const GENERIC_TIP: Record<string, string> = {
    early_solo_deaths: 'Before you trade, check three things: is their main ability up, is their wave bigger than yours, and are you under half health? If any answer is yes, back off and farm at max range.',
  };
  const weak = collect(kept, (d) => d.toImprove);
  const recurring: TrendsReport['recurring'] = [...weak.entries()]
    .filter(([, occ]) => occ.length >= threshold)
    .map(([id, occ]) => {
      const generic = occ.find((o) => o.insight.tip && !o.insight.tip.startsWith('Against ')) ?? occ[0];
      // A pattern across many games needs advice that is not about one opponent.
      // Drop any "Against <champion>: ..." sentence: it belongs to one game, not to the pattern.
      const stripped = generic.insight.tip.replace(/\s*Against [^:]{1,30}: .*$/, '').trim();
      const tip = stripped || GENERIC_TIP[id] || generic.insight.tip;
      return {
        insightId: id,
        category: occ[0].insight.category,
        title: PATTERN_TITLE[id] ?? occ[0].insight.title,
        tip,
        count: occ.length,
        share: Math.round((occ.length / n) * 100) / 100,
        trend: trendOf(occ),
      };
    })
    .sort((a, b) => b.count - a.count);

  const strong = collect(kept, (d) => d.wentWell);
  const strengths: TrendsReport['strengths'] = [...strong.entries()]
    .filter(([, occ]) => occ.length >= threshold)
    .map(([id, occ]) => ({
      insightId: id,
      category: occ[0].insight.category,
      title: PATTERN_TITLE[id] ?? occ[0].insight.title,
      count: occ.length,
      share: Math.round((occ.length / n) * 100) / 100,
    }))
    .sort((a, b) => b.count - a.count);

  // Suggested goals from the most frequent recurring weaknesses.
  const mainRole = byRole[0]?.role ?? null;
  const recent = rows.slice(0, 10);
  const suggestedGoals: TrendsReport['suggestedGoals'] = [];
  const usedMetrics = new Set<GoalMetric>();
  for (const rec of recurring) {
    if (suggestedGoals.length >= 3) break;
    const metric = INSIGHT_METRIC[rec.insightId];
    if (!metric || usedMetrics.has(metric)) continue;
    if (mainRole && GOAL_TEMPLATES[metric][mainRole] === null) continue;
    const values = recent.map((r) => r.gm[metric]).filter((v): v is number => v !== null);
    if (!values.length) continue;
    const a = avg(values);
    const comparator = GOAL_TEMPLATES[metric][mainRole ?? 'MIDDLE']?.comparator ?? (metric.startsWith('death') || metric === 'soloDeaths' ? 'lte' : 'gte');
    const target = nextTarget(metric, a);
    usedMetrics.add(metric);
    const shown = metric === 'killParticipation' ? `${Math.round(a)}` : `${r1(a)}`;
    suggestedGoals.push({
      metric,
      comparator,
      target,
      label: goalLabel(metric, comparator, target),
      reason: `${rec.title} came up in ${rec.count} of your last ${n} games; you average ${shown}${metric === 'killParticipation' ? '' : ' '}${METRIC_UNIT[metric]}.`,
    });
  }

  return {
    games: n,
    wins,
    avgScore: n ? Math.round(avg(rows.map(score))) : 0,
    series,
    byChampion,
    byRole,
    categoryAverages,
    recurring,
    strengths,
    suggestedGoals,
  };
}
