/**
 * Category scores, 0..100 with 50 = average. Each category blends z-scores against role benchmarks
 * with the head-to-head against the lane opponent. The result of the game is deliberately not an input.
 */
import type { CategoryId, CategoryScore, Grade, Role, RoleBenchmarks } from '../../../shared/types.ts';
import { zScore } from './benchmarks.ts';
import { fmtGold, fmtNum, fmtPct, fmtTime } from './format.ts';
import type { GameMetrics } from './metrics.ts';
import { SUPPORT_WARDS, supportItemPace } from './rules/income.ts';
import { objectiveTally } from './rules/objectives.ts';
import { expectedDeaths } from './rules/survival.ts';

const MIN = 60_000;

export const CATEGORY_LABEL: Record<CategoryId, string> = {
  laning: 'Laning', farming: 'Farming', fighting: 'Fighting', survival: 'Survival', vision: 'Vision', objectives: 'Objectives',
};

export const ROLE_WEIGHTS: Record<Role | 'NONE', Record<CategoryId, number>> = {
  TOP: { laning: 0.22, farming: 0.18, fighting: 0.2, survival: 0.2, vision: 0.08, objectives: 0.12 },
  JUNGLE: { laning: 0.12, farming: 0.15, fighting: 0.2, survival: 0.16, vision: 0.12, objectives: 0.25 },
  MIDDLE: { laning: 0.22, farming: 0.18, fighting: 0.22, survival: 0.18, vision: 0.08, objectives: 0.12 },
  BOTTOM: { laning: 0.2, farming: 0.22, fighting: 0.24, survival: 0.2, vision: 0.06, objectives: 0.08 },
  // "farming" is income for a support: the support item's pace, gold against the other support, and spending it.
  UTILITY: { laning: 0.14, farming: 0.07, fighting: 0.22, survival: 0.19, vision: 0.26, objectives: 0.12 },
  NONE: { laning: 0.15, farming: 0.15, fighting: 0.25, survival: 0.2, vision: 0.1, objectives: 0.15 },
};

export const OVERALL_SPREAD = 2.2;

/** Grade for the whole game: an average game (50) sits on the B/C line. */
export function overallGrade(score: number): Grade {
  if (score >= 85) return 'S';
  if (score >= 68) return 'A';
  if (score >= 50) return 'B';
  if (score >= 35) return 'C';
  return 'D';
}

export function gradeFor(score: number): Grade {
  if (score >= 85) return 'S';
  if (score >= 70) return 'A';
  if (score >= 55) return 'B';
  if (score >= 40) return 'C';
  return 'D';
}

type Part = { z: number; w: number };

function clip(z: number): number {
  return Math.max(-3, Math.min(3, z));
}

/** 50 + 15 per weighted standard deviation, clamped to 3..99. */
function toScore(parts: Part[]): number | null {
  const valid = parts.filter((p) => Number.isFinite(p.z) && p.w > 0);
  const wSum = valid.reduce((s, p) => s + p.w, 0);
  if (!wSum) return null;
  const z = valid.reduce((s, p) => s + clip(p.z) * p.w, 0) / wSum;
  return Math.round(Math.max(3, Math.min(99, 50 + 15 * z)));
}

interface Scored { score: number | null; note: string }

function laning(m: GameMetrics, b: RoleBenchmarks): Scored {
  const parts: Part[] = [];
  const support = m.role === 'UTILITY';
  const jungle = m.role === 'JUNGLE';
  const snap = m.laneMid ?? m.lane10;
  let note = '';
  if (snap) {
    parts.push({ z: snap.goldDiff / (support ? 700 : 1100), w: 1.2 });
    parts.push({ z: snap.xpDiff / 900, w: 0.6 });
    if (!support && !jungle) parts.push({ z: snap.csDiff / 15, w: 1 });
    note = `${Math.abs(snap.goldDiff) < 100 ? 'Even gold' : `${snap.goldDiff > 0 ? 'Up' : 'Down'} ${fmtGold(snap.goldDiff)}`}${!support && !jungle ? `, ${snap.csDiff >= 0 ? '+' : ''}${snap.csDiff} CS` : ''} at ${snap.min}:00`;
  }
  if (m.hasTimeline) {
    const early = m.deaths.filter((d) => d.t < 15 * MIN);
    const solo = early.filter((d) => d.kind === 'solo' || d.kind === 'lane').length;
    const other = early.length - solo;
    parts.push({ z: early.length === 0 ? 0.6 : -(solo * 0.9 + other * 0.5), w: 1.2 });
    if (!note) note = early.length ? `${early.length} ${early.length === 1 ? 'death' : 'deaths'} before 15:00` : 'No deaths before 15:00';
    if (jungle && m.teamKillsBefore15 && m.teamKillsBefore15 >= 2 && m.takedownsBefore15 !== null) {
      const share = m.takedownsBefore15 / m.teamKillsBefore15;
      parts.push({ z: (share - 0.5) / 0.2, w: 1.2 });
      note += `, in ${m.takedownsBefore15} of ${m.teamKillsBefore15} early kills`;
    }
    if (m.plates !== null && !support && !jungle) parts.push({ z: (m.plates - 1.5) / 1.5, w: 0.4 });
  } else if (m.csAt10 !== null && !support) {
    parts.push({ z: zScore(m.csAt10, b.metrics.csAt10), w: 1 });
    if (m.oppCsAt10 !== null && !jungle) parts.push({ z: (m.csAt10 - m.oppCsAt10) / 15, w: 1 });
    note = `${m.csAt10} CS at 10:00 (no timeline)`;
  }
  return { score: toScore(parts), note: note || 'Not enough laning data' };
}

function farming(m: GameMetrics, b: RoleBenchmarks): Scored {
  if (m.role === 'UTILITY') {
    // A support's income: gold against the role's norm and against the other support, how early the support
    // item paid out, and how long earned gold sat unspent. CS is not an input.
    const parts: Part[] = [{ z: zScore(m.goldPerMin, b.metrics.goldPerMin), w: 1 }];
    if (m.opp) parts.push({ z: (m.me.gold - m.opp.gold) / m.durMin / 45, w: 0.6 });
    const pace = supportItemPace(m);
    if (pace !== null) parts.push({ z: pace, w: 0.5 });
    if (m.unspent && m.durMin >= 15) parts.push({ z: (0.08 - m.unspent.minutes / m.durMin) / 0.1, w: 0.3 });
    const item = m.supportWardsAt !== null ? `, support item wards at ${fmtTime(m.supportWardsAt)} (typical ${fmtTime(SUPPORT_WARDS.mean)})` : '';
    return { score: toScore(parts), note: `${fmtNum(m.goldPerMin)} gold per minute${item}` };
  }
  const parts: Part[] = [{ z: zScore(m.csPerMin, b.metrics.csPerMin), w: 1.5 }];
  if (m.csAt10 !== null) parts.push({ z: zScore(m.csAt10, b.metrics.csAt10), w: 0.6 });
  if (m.opp && m.role !== 'JUNGLE') parts.push({ z: (m.csPerMin - m.opp.cs / m.durMin) / 1.0, w: 0.7 });
  parts.push({ z: zScore(m.goldPerMin, b.metrics.goldPerMin), w: 0.4 });
  return { score: toScore(parts), note: `${fmtNum(m.csPerMin, 1)} CS per minute` };
}

function fighting(m: GameMetrics, b: RoleBenchmarks, tank: boolean): Scored {
  const support = m.role === 'UTILITY';
  const parts: Part[] = [
    { z: zScore(m.killParticipation, b.metrics.killParticipation), w: 1.2 },
    { z: zScore(m.damageShare, b.metrics.damageShare), w: support || tank ? 0.4 : 1 },
    { z: zScore(m.damagePerMin, b.metrics.damagePerMin), w: support || tank ? 0.3 : 0.7 },
    { z: (m.kda - 2.8) / 1.6, w: 0.8 },
  ];
  if (support || tank) {
    // Healing and shielding only counts for champions that do it (and sources that report it): an engage
    // support with no heals must not be marked down, and the League client's history has no such field.
    const hsPerMin = m.me.healShieldOnAllies / m.durMin;
    if (hsPerMin >= 100) parts.push({ z: (hsPerMin - 250) / 200, w: support ? 0.5 : 0.2 });
    parts.push({ z: (m.me.ccTimeSec / m.durMin - 1) / 0.6, w: 0.5 });
  }
  return { score: toScore(parts), note: `${fmtPct(m.killParticipation)} kill participation, ${fmtPct(m.damageShare)} of team damage` };
}

function survival(m: GameMetrics, b: RoleBenchmarks): Scored {
  const ref = b.metrics.deaths;
  const expected = expectedDeaths(m, ref.mean);
  const parts: Part[] = [
    { z: -(m.me.deaths - expected) / ref.sd, w: 1.6 },
    { z: -(m.me.timeDeadSec / m.game.durationSec - 0.08) / 0.05, w: 0.6 },
  ];
  if (m.hasTimeline) {
    const costly = m.deaths.filter((d) => (d.isolated && d.enemySide) || d.enemyObjectiveAfter || d.shutdown >= 300).length;
    parts.push({ z: costly ? -0.7 * costly : 0.3, w: 0.8 });
  }
  return { score: toScore(parts), note: `${m.me.deaths} ${m.me.deaths === 1 ? 'death' : 'deaths'} against about ${fmtNum(expected)} expected` };
}

function vision(m: GameMetrics, b: RoleBenchmarks): Scored {
  const scale = Math.min(1.5, m.durMin / 30);
  const parts: Part[] = [
    { z: zScore(m.visionPerMin, b.metrics.visionPerMin), w: 1.5 },
    { z: zScore(m.me.controlWardsBought, { mean: b.metrics.controlWards.mean * scale, sd: b.metrics.controlWards.sd }), w: 0.7 },
    { z: zScore(m.me.wardsKilled, { mean: b.metrics.wardsKilled.mean * scale, sd: b.metrics.wardsKilled.sd }), w: 0.5 },
  ];
  if (m.opp) parts.push({ z: (m.visionPerMin - m.opp.visionScore / m.durMin) / Math.max(0.2, b.metrics.visionPerMin.sd), w: 0.5 });
  return { score: toScore(parts), note: `${fmtNum(m.visionPerMin, 2)} vision per minute, ${m.me.controlWardsBought} control ${m.me.controlWardsBought === 1 ? 'ward' : 'wards'}` };
}

function objectives(m: GameMetrics): Scored {
  const parts: Part[] = [];
  let note = '';
  const jungle = m.role === 'JUNGLE';
  if (m.hasTimeline) {
    const t = objectiveTally(m);
    if (t.mine.length) {
      parts.push({ z: (t.joined.length / t.mine.length - 0.5) / 0.25, w: m.role === 'TOP' || m.role === 'BOTTOM' ? 0.6 : 1.2 });
      note = `In ${t.joined.length} of ${t.mine.length} team objectives`;
    }
    const total = t.mine.length + t.theirs.length;
    if (total && jungle) parts.push({ z: (t.mine.length / total - 0.5) / 0.25, w: 1 });
  } else if (m.myTeam && m.enemyTeam && jungle) {
    const ours = m.myTeam.dragons + m.myTeam.barons + m.myTeam.heralds;
    const total = ours + m.enemyTeam.dragons + m.enemyTeam.barons + m.enemyTeam.heralds;
    if (total) parts.push({ z: (ours / total - 0.5) / 0.25, w: 1 });
  }
  if (m.role !== 'UTILITY') parts.push({ z: (m.me.turretTakedowns - 2) / 1.6, w: 0.7 });
  else parts.push({ z: (m.me.turretTakedowns - 1.5) / 1.5, w: 0.3 });
  if (!note) note = `${m.me.turretTakedowns} tower ${m.me.turretTakedowns === 1 ? 'takedown' : 'takedowns'}`;
  else note += `, ${m.me.turretTakedowns} ${m.me.turretTakedowns === 1 ? 'tower' : 'towers'}`;
  return { score: toScore(parts), note };
}

export function scoreCategories(m: GameMetrics, bench: RoleBenchmarks, tank: boolean): { categories: CategoryScore[]; overall: { score: number; grade: Grade } } {
  const raw: Record<CategoryId, Scored> = {
    laning: laning(m, bench),
    farming: farming(m, bench),
    fighting: fighting(m, bench, tank),
    survival: survival(m, bench),
    vision: vision(m, bench),
    objectives: objectives(m),
  };
  const weights = ROLE_WEIGHTS[m.role ?? 'NONE'];
  let wSum = 0;
  let total = 0;
  const categories: CategoryScore[] = (Object.keys(raw) as CategoryId[]).map((id) => {
    const r = raw[id];
    const score = r.score ?? 50;
    if (r.score !== null) { wSum += weights[id]; total += score * weights[id]; }
    const label = id === 'farming' && m.role === 'UTILITY' ? 'Income' : CATEGORY_LABEL[id];
    return { id, label, score, grade: gradeFor(score), note: r.note };
  });
  // Averaging six categories squeezes everything toward 50: on 40 real ranked games the plain mean ran from
  // 37 to 68, so nothing ever graded above B. Stretch around 50 so a standout game reads as one.
  const mean = wSum ? total / wSum : 50;
  const overall = Math.round(Math.max(3, Math.min(99, 50 + (mean - 50) * OVERALL_SPREAD)));
  return { categories, overall: { score: overall, grade: overallGrade(overall) } };
}
