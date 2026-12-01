/**
 * Player goals: templates, per-game metric extraction and evaluation.
 * Units: killParticipation is a percentage (0..100); csPerMin and visionPerMin are per minute;
 * soloDeaths counts deaths before 15:00 where only your lane opponent(s) were involved.
 */
import type { GameRecord, Goal, GoalMetric, GoalResult, Role } from '../../shared/types.ts';
import { computeMetrics, findSubject, type GameMetrics } from './debrief/metrics.ts';

export type GoalMetrics = Record<GoalMetric, number | null>;

export interface GoalTemplate {
  metric: GoalMetric;
  comparator: 'gte' | 'lte';
  target: number;
  label: string;
}

/** Human label for a goal, e.g. "70+ CS at 10 minutes", "5 or fewer deaths". */
export function goalLabel(metric: GoalMetric, comparator: 'gte' | 'lte', target: number): string {
  const t = Number.isInteger(target) ? String(target) : String(Math.round(target * 100) / 100);
  const gte = comparator === 'gte';
  switch (metric) {
    case 'csAt10': return gte ? `${t}+ CS at 10 minutes` : `At most ${t} CS at 10 minutes`;
    case 'csPerMin': return gte ? `${t}+ CS per minute` : `At most ${t} CS per minute`;
    case 'deaths': return gte ? `At least ${t} deaths` : target === 0 ? 'No deaths' : `${t} or fewer deaths`;
    case 'deathsBefore15': return gte ? `At least ${t} deaths before 15:00` : target === 0 ? 'No deaths before 15:00' : `${t} or fewer deaths before 15:00`;
    case 'visionPerMin': return gte ? `${t}+ vision score per minute` : `At most ${t} vision score per minute`;
    case 'controlWards': return gte ? `Buy ${t}+ control wards` : `At most ${t} control wards`;
    case 'killParticipation': return gte ? `${t}%+ kill participation` : `At most ${t}% kill participation`;
    case 'soloDeaths': return gte ? `At least ${t} solo deaths before 15:00` : target === 0 ? 'No solo deaths before 15:00' : `${t} or fewer solo deaths before 15:00`;
  }
}

type PerRole = [top: number | null, jungle: number | null, mid: number | null, bot: number | null, support: number | null];
const ROLE_ORDER: Role[] = ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'];

const RAW: Record<GoalMetric, { comparator: 'gte' | 'lte'; targets: PerRole }> = {
  csAt10: { comparator: 'gte', targets: [70, 55, 75, 75, null] },
  csPerMin: { comparator: 'gte', targets: [7, 6, 7.5, 8, null] },
  deaths: { comparator: 'lte', targets: [5, 5, 5, 5, 6] },
  deathsBefore15: { comparator: 'lte', targets: [1, 1, 1, 1, 1] },
  visionPerMin: { comparator: 'gte', targets: [0.7, 1, 0.75, 0.6, 2.2] },
  controlWards: { comparator: 'gte', targets: [2, 4, 2, 2, 6] },
  killParticipation: { comparator: 'gte', targets: [50, 65, 60, 60, 65] },
  soloDeaths: { comparator: 'lte', targets: [0, 0, 0, 0, 0] },
};

function buildTemplates(): Record<GoalMetric, Record<Role, GoalTemplate | null>> {
  const out = {} as Record<GoalMetric, Record<Role, GoalTemplate | null>>;
  for (const metric of Object.keys(RAW) as GoalMetric[]) {
    const { comparator, targets } = RAW[metric];
    const byRole = {} as Record<Role, GoalTemplate | null>;
    ROLE_ORDER.forEach((role, i) => {
      const target = targets[i];
      byRole[role] = target === null ? null : { metric, comparator, target, label: goalLabel(metric, comparator, target) };
    });
    out[metric] = byRole;
  }
  return out;
}

/** Suggested target per metric and role; null where the metric does not suit the role (support CS). */
export const GOAL_TEMPLATES: Record<GoalMetric, Record<Role, GoalTemplate | null>> = buildTemplates();

export function goalMetricsFrom(m: GameMetrics): GoalMetrics {
  return {
    csAt10: m.csAt10,
    csPerMin: Math.round(m.csPerMin * 10) / 10,
    deaths: m.me.deaths,
    deathsBefore15: m.deathsBefore15,
    visionPerMin: Math.round(m.visionPerMin * 100) / 100,
    controlWards: m.me.controlWardsBought,
    killParticipation: Math.round(m.killParticipation * 100),
    soloDeaths: m.soloDeathsBefore15,
  };
}

/** Goal metrics for one player in one game; null when the player is not in it. */
export function extractGoalMetrics(game: GameRecord, puuid: string): GoalMetrics | null {
  const me = findSubject(game, puuid);
  if (!me) return null;
  return goalMetricsFrom(computeMetrics(game, me));
}

export function evaluateGoal(goal: Goal, metrics: GoalMetrics): GoalResult {
  const value = metrics[goal.metric] ?? null;
  const met = value === null ? null : goal.comparator === 'gte' ? value >= goal.target : value <= goal.target;
  return { goalId: goal.id, label: goal.label, metric: goal.metric, value, target: goal.target, comparator: goal.comparator, met };
}
