/** Farming: CS per minute overall, CS at 10 and how farming held up after laning. Supports are reviewed on income instead (income.ts). */
import { zScore } from '../benchmarks.ts';
import { fmtGold, fmtNum, fmtTime } from '../format.ts';
import { bad, good, isJungle, isSupport, type Rule } from './types.ts';

const csPerMin: Rule = (env) => {
  const { m, bench } = env;
  if (isSupport(env) || !m.role || m.durMin < 15) return null;
  const ref = bench.metrics.csPerMin;
  const z = zScore(m.csPerMin, ref);
  const rate = fmtNum(m.csPerMin, 1);
  const oppRate = m.opp && !isJungle(env) ? ` ${env.oppName} had ${fmtNum(m.opp.cs / m.durMin, 1)}.` : '';
  if (z <= -1) {
    const missing = Math.max(0, Math.round((ref.mean - m.csPerMin) * m.durMin));
    const tip = isJungle(env)
      ? 'Clear camps on the way to every play and right after it. When there is nothing to gank or take, you should be farming, never standing in a lane waiting.'
      : 'Between fights, go to the side wave closest to you and clear it before joining your team. A full wave is worth close to a kill in gold.';
    return bad({
      id: 'cs_per_min_low', category: 'farming', impact: z <= -2 ? 3 : 2, topic: 'cs_rate', weight: -z * 3,
      title: `${rate} CS per minute, well under average`,
      detail: `You finished with ${m.me.cs} CS in ${fmtTime(m.game.durationSec * 1000)} (${rate} per minute). An average ${env.roleLabel} player gets about ${fmtNum(ref.mean, 1)}, which would be about ${missing} more CS or ${fmtGold(missing * 20)}.${oppRate}`,
      tip,
      drill: isJungle(env)
        ? 'Practice tool: time your full clear and repeat until it is consistent, then do it once per game start without dropping a camp.'
        : 'Practice tool, 10 minutes, last hits only with no items: aim for 75+ CS, then repeat with one ability used on the wave.',
    });
  }
  if (z >= 1) {
    return good({
      id: 'cs_per_min_strong', category: 'farming', impact: z >= 2 ? 3 : 2, topic: 'cs_rate', weight: z * 3,
      title: `Farmed ${rate} CS per minute`,
      detail: `${m.me.cs} CS in ${fmtTime(m.game.durationSec * 1000)} is above the ${fmtNum(ref.mean, 1)} an average ${env.roleLabel} player gets.${oppRate}`,
    });
  }
  return null;
};

const csAt10: Rule = (env) => {
  const { m, bench } = env;
  if (isSupport(env) || !m.role || m.csAt10 === null) return null;
  const ref = bench.metrics.csAt10;
  const z = zScore(m.csAt10, ref);
  const opp = m.oppCsAt10 !== null && env.oppName && !isJungle(env) ? ` ${env.oppName} had ${m.oppCsAt10}.` : '';
  if (z <= -1) {
    return bad({
      id: 'cs_at_10_low', category: 'farming', impact: z <= -2 ? 3 : 2, topic: 'early_cs', weight: -z * 2,
      title: `${m.csAt10} CS at 10:00`,
      detail: `You had ${m.csAt10} CS at 10:00, against about ${fmtNum(ref.mean)} for an average ${env.roleLabel} player.${opp}`,
      tip: isJungle(env)
        ? 'Do a full clear before your first gank unless a lane is set up for an easy kill, and take camps on the way back from every gank.'
        : 'In the first 10 minutes, every last hit matters more than chip damage: stand where you can reach the lowest minion, and use an ability on the wave when you would otherwise miss two minions at once.',
      drill: isJungle(env) ? undefined : 'Practice tool, 10 minutes, last hits only: aim for 75+ CS by 10:00.',
      at: [10 * 60_000],
    });
  }
  if (z >= 1) {
    return good({
      id: 'cs_at_10_strong', category: 'farming', impact: 2, topic: 'early_cs', weight: z * 2,
      title: `${m.csAt10} CS at 10:00`,
      detail: `You had ${m.csAt10} CS at 10:00, above the ${fmtNum(ref.mean)} an average ${env.roleLabel} player gets.${opp}`,
      at: [10 * 60_000],
    });
  }
  return null;
};

/** Farming rate collapsing after laning, a very common habit. */
const farmDrop: Rule = (env) => {
  const { m } = env;
  if (isSupport(env) || !m.role) return null;
  const { early, mid, late } = m.csPhases;
  if (early === null || early < 4) return null;
  const check = (later: number | null, from: string, to: string) => {
    if (later === null) return null;
    if (later >= early * 0.7 || later >= 7) return null;
    return bad({
      id: 'midgame_farm_drop', category: 'farming', impact: later < early * 0.5 ? 3 : 2, topic: 'cs_rate', weight: (early - later) * 2,
      title: `Farming dropped from ${fmtNum(early, 1)} to ${fmtNum(later, 1)} CS per minute`,
      detail: `In the first 10 minutes you took ${fmtNum(early, 1)} CS per minute, from ${from} to ${to} only ${fmtNum(later, 1)}. Mid game gold usually comes from side waves${isJungle(env) ? ' and camps' : ''}, not from walking with the group.`,
      tip: isJungle(env)
        ? 'After each objective or fight, clear the camps nearest to you before the next play. Keep your camps on a timer so you never walk past a camp that is up.'
        : 'After laning, take the side wave closest to the next objective, then group. If nothing is happening in the next 30 seconds, you should be farming.',
    });
  };
  return check(mid, '10:00', '20:00') ?? (m.durMin >= 28 ? check(late, '20:00', 'the end') : null);
};

export const farmingRules: Rule[] = [csPerMin, csAt10, farmDrop];
