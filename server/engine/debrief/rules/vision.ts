/** Vision: vision score, control wards and ward clearing, judged by role. */
import { zScore } from '../benchmarks.ts';
import { fmtNum, fmtTime } from '../format.ts';
import { bad, good, isJungle, isSupport, type Rule } from './types.ts';

const visionScore: Rule = (env) => {
  const { m, bench } = env;
  if (!m.role || m.durMin < 15) return null;
  const ref = bench.metrics.visionPerMin;
  const z = zScore(m.visionPerMin, ref);
  const vpm = fmtNum(m.visionPerMin, 2);
  const oppVpm = m.opp ? m.opp.visionScore / m.durMin : null;
  const oppText = oppVpm !== null && env.oppName ? ` ${env.oppName} had ${m.opp!.visionScore}.` : '';
  if (z <= -1) {
    const heavy = isSupport(env) || isJungle(env);
    const tip = isSupport(env)
      ? 'Never sit on full ward charges: place one every time you move to a new area, and before each objective walk ahead of your team to ward the entrances.'
      : isJungle(env)
        ? 'Ward the enemy jungle entrance on your side of the map after each gank, and sweep the objective pit before your team starts it.'
        : 'Use your trinket every time it comes off cooldown, on the path the enemy jungler would take to reach you, and replace it before you leave base.';
    return bad({
      id: 'vision_low', category: 'vision', impact: heavy && z <= -1.5 ? 3 : 2, topic: 'vision_score', weight: -z * 3,
      title: `Vision score ${m.me.visionScore} in ${fmtTime(m.game.durationSec * 1000)}`,
      detail: `That is ${vpm} per minute; an average ${env.roleLabel} player gets about ${fmtNum(ref.mean, 2)}. You placed ${m.me.wardsPlaced} wards.${oppText}`,
      tip,
      drill: isSupport(env) ? 'Next game, aim for a vision score of at least 2 per minute.' : undefined,
    });
  }
  if (z >= 1) {
    return good({
      id: 'vision_high', category: 'vision', impact: z >= 2 ? 3 : 2, topic: 'vision_score', weight: z * 3,
      title: `Vision score ${m.me.visionScore}, ${vpm} per minute`,
      detail: `Above the ${fmtNum(ref.mean, 2)} per minute an average ${env.roleLabel} player gets. You placed ${m.me.wardsPlaced} wards and cleared ${m.me.wardsKilled}.${oppText}`,
    });
  }
  return null;
};

const controlWards: Rule = (env) => {
  const { m, bench } = env;
  const n = m.me.controlWardsBought;
  const heavy = isSupport(env) || isJungle(env);
  if (n === 0 && m.durMin >= 20) {
    return bad({
      id: 'no_control_wards', category: 'vision', impact: heavy ? 3 : 2, topic: 'control_wards', weight: 6,
      title: `No control wards in ${fmtTime(m.game.durationSec * 1000)}`,
      detail: `You did not buy a single control ward. One control ward stays until it is found and denies the enemy's vision in the same spot.`,
      tip: 'Buy a control ward on every back once your next component is covered, and place it in a brush on the path you take most often.',
      drill: `Next game, buy at least ${heavy ? 4 : 2} control wards.`,
    });
  }
  const ref = bench.metrics.controlWards;
  const expected = ref.mean * Math.min(1.5, m.durMin / 30);
  if (n >= 3 && zScore(n, { mean: expected, sd: ref.sd }) >= 1) {
    return good({
      id: 'control_wards_good', category: 'vision', impact: 1, topic: 'control_wards', weight: n,
      title: `Bought ${n} control wards`,
      detail: `An average ${env.roleLabel} player buys about ${fmtNum(expected)} in a game this long.`,
    });
  }
  if (heavy && m.durMin >= 25 && n > 0 && n <= expected - ref.sd * 1.2) {
    return bad({
      id: 'few_control_wards', category: 'vision', impact: 1, topic: 'control_wards', weight: 2,
      title: `Only ${n} control ${n === 1 ? 'ward' : 'wards'} in ${fmtTime(m.game.durationSec * 1000)}`,
      detail: `An average ${env.roleLabel} player buys about ${fmtNum(expected)} in a game this long.`,
      tip: 'Make a control ward part of every back: buy it first, then spend what is left.',
    });
  }
  return null;
};

const wardClearing: Rule = (env) => {
  const { m, bench } = env;
  const n = m.me.wardsKilled;
  const ref = bench.metrics.wardsKilled;
  const expected = ref.mean * Math.min(1.5, m.durMin / 30);
  if (n >= 4 && zScore(n, { mean: expected, sd: ref.sd }) >= 1) {
    return good({
      id: 'wards_cleared', category: 'vision', impact: n >= expected + ref.sd * 2 ? 2 : 1, topic: 'ward_clear', weight: n,
      title: `Cleared ${n} enemy wards`,
      detail: `An average ${env.roleLabel} player clears about ${fmtNum(expected)} in a game this long. Every ward you clear is a blind spot for the enemy.`,
    });
  }
  if ((isSupport(env) || isJungle(env)) && m.durMin >= 25 && n <= 1) {
    return bad({
      id: 'few_wards_cleared', category: 'vision', impact: 1, topic: 'ward_clear', weight: 2,
      title: `Cleared ${n === 0 ? 'no' : 'only one'} enemy ${n === 1 ? 'ward' : 'wards'}`,
      detail: `An average ${env.roleLabel} player clears about ${fmtNum(expected)} in a game this long.`,
      tip: 'Switch to the sweeper trinket once your early wards are placed, and sweep the objective area 30 to 60 seconds before your team starts it.',
    });
  }
  return null;
};

export const visionRules: Rule[] = [visionScore, controlWards, wardClearing];
