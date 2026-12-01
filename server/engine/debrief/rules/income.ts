/**
 * Income, the support's version of farming. A support earns roughly two thirds of a laner's gold and almost none
 * of it from minions, so CS says nothing about them. What they control is how fast the support item pays out,
 * how many takedowns they are part of, and whether the little gold they have is turned into items on time.
 */
import { zScore } from '../benchmarks.ts';
import { fmtGold, fmtNum, fmtPct, fmtTime } from '../format.ts';
import { UNSPENT_GOLD } from '../metrics.ts';
import { bad, good, isSupport, type Rule, type RuleEnv } from './types.ts';

/**
 * First support-item ward, measured over the 60 supports in 30 real ranked games: mean 8:25, standard deviation
 * about 55 seconds. Later than SLOW is the slowest fifth; earlier than FAST the quickest fifth.
 */
export const SUPPORT_WARDS = { mean: 505_000, sd: 55_000 };
const SLOW = SUPPORT_WARDS.mean + 1.3 * SUPPORT_WARDS.sd;
const FAST = SUPPORT_WARDS.mean - SUPPORT_WARDS.sd;

/** Gold per minute against the lane opponent, in gold per minute (null without one). */
export function incomeGap(env: RuleEnv): number | null {
  const { m } = env;
  return m.opp ? (m.me.gold - m.opp.gold) / m.durMin : null;
}

/** How to spend support item charges, by the champion's range. */
function chargeTip(env: RuleEnv): string {
  const range = env.profile(env.m.me.championId)?.range;
  if (range === 'MELEE') return `On ${env.you}, finish a low minion every time a charge is up (the cannon when there is one) and never sit on full charges.`;
  if (range) return `On ${env.you}, spend a charge on the enemy laners every time they step up for a minion, and use the rest on low minions so you never sit on full charges.`;
  return 'Spend every charge as it comes up, on a low minion or on the enemy laners, and never sit on full charges.';
}

/** z-score of the support item's pace: positive = earlier than typical. Null when there are no ward events. */
export function supportItemPace(m: RuleEnv['m']): number | null {
  if (m.supportWardsAt === null) return null;
  return Math.max(-3, Math.min(3, (SUPPORT_WARDS.mean - m.supportWardsAt) / SUPPORT_WARDS.sd));
}

const income: Rule = (env) => {
  const { m, bench } = env;
  if (!isSupport(env) || m.durMin < 15) return null;
  const ref = bench.metrics.goldPerMin;
  const z = zScore(m.goldPerMin, ref);
  const gap = incomeGap(env);
  const rate = fmtNum(m.goldPerMin);
  const typical = fmtNum(ref.mean);
  const vsOpp = gap !== null && env.oppName ? ` ${env.oppName} earned ${fmtNum(m.opp!.gold / m.durMin)}.` : '';

  if (z <= -1 && (gap === null || gap < 0)) {
    const kpRef = bench.metrics.killParticipation;
    const lowKp = m.teamKills >= 8 && m.killParticipation < kpRef.mean - 0.5 * kpRef.sd;
    const slowItem = m.supportWardsAt !== null && m.supportWardsAt >= SLOW;
    const short = Math.max(0, Math.round((ref.mean - m.goldPerMin) * m.durMin));
    const tip = lowKp
      ? `Takedowns are a support's second income after the support item, and you were in ${fmtPct(m.killParticipation)} of your team's kills. Move with whoever is about to fight (your carry in lane, your jungler at objectives) so the assist gold is yours too.`
      : slowItem
        ? `Your support item paid out late, and it is the one income a support fully controls. ${chargeTip(env)}`
        : 'Be next to the things that pay everyone nearby: tower plates, towers and objective fights. When a wave is about to die at your tower with no carry in reach, take it rather than lose it.';
    return bad({
      id: 'support_income_low', category: 'farming', impact: z <= -2 ? 2 : 1, topic: 'income', weight: -z * 2,
      title: `${rate} gold per minute, low even for a support`,
      detail: `You earned ${fmtGold(m.me.gold)} in ${fmtTime(m.game.durationSec * 1000)}. A typical support gets about ${typical} per minute, which over this game is ${fmtGold(short)} more${short >= 900 ? ', at least one item component you never had' : ''}.${vsOpp}`,
      tip,
    });
  }
  if (z >= 1 && (gap === null || gap > 0)) {
    return good({
      id: 'support_income_strong', category: 'farming', impact: z >= 2 ? 2 : 1, topic: 'income', weight: z * 2,
      title: `${rate} gold per minute on a support budget`,
      detail: `A typical support gets about ${typical} per minute.${vsOpp} With ${m.me.cs} CS, that gold came from your support item and from being part of ${fmtPct(m.killParticipation)} of your team's kills, not from farm your carries needed.`,
    });
  }
  return null;
};

const supportItem: Rule = (env) => {
  const { m } = env;
  if (!isSupport(env) || m.supportWardsAt === null) return null;
  const at = m.supportWardsAt;
  const opp = m.oppSupportWardsAt;
  const oppText = opp !== null && env.oppName ? ` ${env.oppName}'s went down at ${fmtTime(opp)}.` : '';
  const what = 'The item only carries wards after its first quest stage, so this time is the upgrade plus your next trip to base.';
  if (at >= SLOW && (opp === null || at - opp >= 45_000)) {
    return bad({
      id: 'support_item_slow', category: 'farming', impact: at >= SLOW + 60_000 ? 2 : 1, topic: 'support_item', weight: (at - SUPPORT_WARDS.mean) / 30_000,
      title: `Support item wards only at ${fmtTime(at)}`,
      detail: `Your first support item ward went down at ${fmtTime(at)}; most supports have theirs by about ${fmtTime(SUPPORT_WARDS.mean)}.${oppText} ${what} Until then you ward with one trinket and earn the item's slowest gold.`,
      tip: `Treat the charges as your farm. ${chargeTip(env)} Then base soon after the upgrade so the wards are actually in your inventory.`,
      at: [at],
    });
  }
  if (at <= FAST && (opp === null || at <= opp)) {
    return good({
      id: 'support_item_fast', category: 'farming', impact: 1, topic: 'support_item', weight: (SUPPORT_WARDS.mean - at) / 30_000,
      title: `Support item wards out by ${fmtTime(at)}`,
      detail: `Your first support item ward went down at ${fmtTime(at)}, earlier than the usual ${fmtTime(SUPPORT_WARDS.mean)}.${oppText} ${what}`,
      at: [at],
    });
  }
  return null;
};

/** Gold sitting in the inventory is worth nothing, and on a support budget one component is a big share of your power. */
const goldSitting: Rule = (env) => {
  const { m } = env;
  if (!isSupport(env) || !m.unspent || m.durMin < 15) return null;
  const { minutes, peak, peakMin } = m.unspent;
  const share = minutes / m.durMin;
  if (minutes < 5 || share < 0.18) return null;
  return bad({
    id: 'gold_sitting', category: 'farming', impact: share >= 0.3 ? 2 : 1, topic: 'unspent_gold', weight: minutes,
    title: `Held ${fmtGold(UNSPENT_GOLD)} or more for ${minutes} minutes`,
    detail: `For ${minutes} of ${Math.round(m.durMin)} minutes you were carrying at least ${fmtGold(UNSPENT_GOLD)} unspent, peaking at ${fmtGold(peak)} around ${peakMin}:00. A support finishes the game with two or three items, so one unbought component is a real part of your strength.`,
    tip: 'Once you can afford your next component and a control ward, base at the next quiet moment: after a wave is pushed in, after an objective, or when your carry backs. Do not wait for the full item.',
  });
};

export const incomeRules: Rule[] = [income, supportItem, goldSitting];
