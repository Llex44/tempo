/**
 * Built-in role benchmarks, roughly an average ranked player. Used when the meta crawler has no
 * sample yet. Shares (damageShare, killParticipation) are fractions 0..1; deaths are per game
 * (about 30 minutes); everything else is per minute or per game as named.
 */
import type { BenchmarkMetric, Role, RoleBenchmarks } from '../../../shared/types.ts';

type Table = Record<BenchmarkMetric, [mean: number, sd: number]>;

const TABLES: Record<Role, Table> = {
  TOP: {
    csAt10: [62, 12], csPerMin: [6.6, 1.0], goldPerMin: [400, 60], damagePerMin: [620, 180],
    damageShare: [0.22, 0.06], killParticipation: [0.48, 0.13], deaths: [5.5, 2.5],
    visionPerMin: [0.6, 0.2], controlWards: [2.5, 2], wardsKilled: [2.5, 2],
  },
  JUNGLE: {
    csAt10: [52, 10], csPerMin: [5.6, 0.9], goldPerMin: [390, 55], damagePerMin: [520, 160],
    damageShare: [0.18, 0.05], killParticipation: [0.6, 0.12], deaths: [5.5, 2.5],
    visionPerMin: [0.9, 0.25], controlWards: [4, 2.5], wardsKilled: [5, 3],
  },
  MIDDLE: {
    csAt10: [66, 12], csPerMin: [7.0, 1.0], goldPerMin: [410, 60], damagePerMin: [720, 200],
    damageShare: [0.25, 0.06], killParticipation: [0.55, 0.12], deaths: [5.5, 2.5],
    visionPerMin: [0.65, 0.2], controlWards: [2.5, 2], wardsKilled: [3, 2],
  },
  BOTTOM: {
    csAt10: [66, 12], csPerMin: [7.3, 1.0], goldPerMin: [420, 60], damagePerMin: [700, 200],
    damageShare: [0.26, 0.06], killParticipation: [0.56, 0.12], deaths: [5.5, 2.5],
    visionPerMin: [0.55, 0.2], controlWards: [2, 2], wardsKilled: [2.5, 2],
  },
  UTILITY: {
    csAt10: [10, 8], csPerMin: [1.2, 0.6], goldPerMin: [270, 40], damagePerMin: [330, 130],
    damageShare: [0.1, 0.04], killParticipation: [0.6, 0.12], deaths: [6.5, 2.5],
    visionPerMin: [2.0, 0.5], controlWards: [7, 3.5], wardsKilled: [6, 3.5],
  },
};

export function defaultBenchmarks(role: Role): RoleBenchmarks {
  const t = TABLES[role];
  const metrics = {} as RoleBenchmarks['metrics'];
  for (const k of Object.keys(t) as BenchmarkMetric[]) metrics[k] = { mean: t[k][0], sd: t[k][1] };
  return { role, sample: 0, metrics };
}

/** Role-less games (ARAM, missing data) are judged against a blend of the five roles' laners. */
export function neutralBenchmarks(): RoleBenchmarks {
  const b = defaultBenchmarks('MIDDLE');
  return { ...b, sample: 0 };
}

/**
 * Accepts benchmarks from other sources and makes sure shares are fractions and SDs are usable.
 * The crawler may report shares as percentages (e.g. 55 instead of 0.55).
 */
export function normalizeBenchmarks(b: RoleBenchmarks): RoleBenchmarks {
  const fallback = defaultBenchmarks(b.role);
  const metrics = {} as RoleBenchmarks['metrics'];
  for (const k of Object.keys(fallback.metrics) as BenchmarkMetric[]) {
    const src = b.metrics?.[k];
    if (!src || !Number.isFinite(src.mean)) { metrics[k] = fallback.metrics[k]; continue; }
    let { mean, sd } = src;
    if ((k === 'damageShare' || k === 'killParticipation') && mean > 1.5) { mean /= 100; sd /= 100; }
    if (!Number.isFinite(sd) || sd <= 0) sd = fallback.metrics[k].sd;
    metrics[k] = { mean, sd };
  }
  return { role: b.role, sample: b.sample, metrics };
}

/** z-score, clipped to [-3, 3]. */
export function zScore(value: number, ref: { mean: number; sd: number }): number {
  if (!(ref.sd > 0)) return 0;
  return Math.max(-3, Math.min(3, (value - ref.mean) / ref.sd));
}
