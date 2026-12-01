/** Fighting: kill participation, damage output, damage for the gold you had, multi-kills, solo kills, utility. */
import { zScore } from '../benchmarks.ts';
import { fmtNum, fmtPct, fmtTime } from '../format.ts';
import { bad, good, isJungle, isLaner, isSupport, isTank, type Rule } from './types.ts';

const killParticipation: Rule = (env) => {
  const { m, bench } = env;
  if (m.teamKills < 5 || !m.role) return null;
  const z = zScore(m.killParticipation, bench.metrics.killParticipation);
  const kp = fmtPct(m.killParticipation);
  const takedowns = m.me.kills + m.me.assists;
  if (z >= 1 || m.killParticipation >= 0.72) {
    return good({
      id: 'kill_participation_high', category: 'fighting', impact: z >= 2 ? 3 : 2, topic: 'kp', weight: z * 3,
      title: `In ${kp} of your team's kills`,
      detail: `You took part in ${takedowns} of ${m.teamKills} team kills (${kp}). An average ${env.roleLabel} player is at about ${fmtPct(bench.metrics.killParticipation.mean)}.`,
    });
  }
  if (z <= -1.2) {
    const tip = m.role === 'TOP'
      ? 'Use the minute before an objective to set up: push your wave and walk early, or keep Teleport ready for the fight instead of using it to return to lane.'
      : 'Check the minimap every few seconds. When two or more allies start moving toward a fight or objective, finish the wave you are on and go with them.';
    return bad({
      id: 'kill_participation_low', category: 'fighting', impact: z <= -2 ? 3 : 2, topic: 'kp', weight: -z * 3,
      title: `In only ${kp} of your team's kills`,
      detail: `You took part in ${takedowns} of ${m.teamKills} team kills (${kp}), against about ${fmtPct(bench.metrics.killParticipation.mean)} for an average ${env.roleLabel} player.`,
      tip,
      drill: 'Next game, glance at the minimap after every last hit for the first 15 minutes.',
    });
  }
  return null;
};

const damage: Rule = (env) => {
  const { m, bench } = env;
  if (!m.role || isSupport(env) || m.durMin < 15) return null;
  const zShare = zScore(m.damageShare, bench.metrics.damageShare);
  const zDpm = zScore(m.damagePerMin, bench.metrics.damagePerMin);
  const z = (zShare + zDpm) / 2;
  const share = fmtPct(m.damageShare);
  const dpm = fmtNum(m.damagePerMin);
  if (z >= 1) {
    return good({
      id: 'damage_high', category: 'fighting', impact: z >= 2 ? 3 : 2, topic: 'damage', weight: z * 3,
      title: `Dealt ${share} of your team's damage`,
      detail: `${fmtNum(m.me.damageToChampions)} damage to champions, ${dpm} per minute. An average ${env.roleLabel} player does about ${fmtNum(bench.metrics.damagePerMin.mean)} per minute.`,
    });
  }
  if (z <= -1.2 && !isTank(env) && !isJungle(env)) {
    return bad({
      id: 'damage_low', category: 'fighting', impact: 2, topic: 'damage', weight: -z * 3,
      title: `Only ${share} of your team's damage`,
      detail: `${fmtNum(m.me.damageToChampions)} damage to champions, ${dpm} per minute, against about ${fmtNum(bench.metrics.damagePerMin.mean)} for an average ${env.roleLabel} player.`,
      tip: 'In fights, stay at the edge of your range and keep hitting the closest enemy you can reach safely. Damage comes from staying alive for the whole fight, not only from the first combo.',
    });
  }
  return null;
};

/** A player with a big share of the gold who does little with it. */
const damageForGold: Rule = (env) => {
  const { m } = env;
  if (!m.role || isSupport(env) || isTank(env) || m.durMin < 18) return null;
  if (m.goldShare < 0.22 || m.damageShare <= 0) return null;
  const ratio = m.damageShare / m.goldShare;
  if (ratio >= 0.7) return null;
  return bad({
    id: 'low_damage_for_gold', category: 'fighting', impact: 2, topic: 'damage', weight: (1 - ratio) * 8,
    title: `Had ${fmtPct(m.goldShare)} of team gold, did ${fmtPct(m.damageShare)} of the damage`,
    detail: `You were one of the richest players on your team but your damage did not match: ${fmtNum(m.me.damageToChampions)} to champions with ${fmtNum(m.me.gold)} gold earned.`,
    tip: 'A lead only counts if you use it. After you finish an item, look to fight, take a tower or force an objective within the next minute while your build is ahead.',
  });
};

const multiKill: Rule = (env) => {
  const n = env.m.me.largestMultiKill;
  if (n < 3) return null;
  const word = n >= 5 ? 'pentakill' : n === 4 ? 'quadra kill' : 'triple kill';
  return good({
    id: 'multi_kill', category: 'fighting', impact: n >= 4 ? 2 : 1, topic: 'multi_kill', weight: n,
    title: `Got a ${word}`,
    detail: `You killed ${n} enemies in one fight.`,
  });
};

const soloKills: Rule = (env) => {
  const { m } = env;
  const n = m.soloKills;
  if (n === null || n < 2 || isSupport(env)) return null;
  const times = m.myKills.filter((k) => k.assistIds.length === 0).map((k) => fmtTime(k.t));
  return good({
    id: 'solo_kills', category: 'fighting', impact: n >= 3 ? 2 : 1, topic: 'solo_kills', weight: n,
    title: `${n} solo kills`,
    detail: `You won ${n} fights on your own${times.length ? ` (${times.slice(0, 4).join(', ')})` : ''}${isLaner(env) && env.oppName ? `, a sign you read the matchup against ${env.oppName} well` : ''}.`,
  });
};

const efficientKda: Rule = (env) => {
  const { me } = env.m;
  const takedowns = me.kills + me.assists;
  if (env.m.kda < 5 || takedowns < 10 || me.deaths > 4) return null;
  return good({
    id: 'efficient_kda', category: 'fighting', impact: 2, topic: 'kda', weight: env.m.kda,
    title: `Went ${me.kills}/${me.deaths}/${me.assists}`,
    detail: `${takedowns} takedowns for ${me.deaths} ${me.deaths === 1 ? 'death' : 'deaths'}, a KDA of ${fmtNum(env.m.kda, 1)}. You found fights you could win and got out of the rest.`,
  });
};

/** Supports and tanks: shielding, healing and crowd control. */
const utility: Rule = (env) => {
  const { m } = env;
  if (!(isSupport(env) || isTank(env)) || m.durMin < 15) return null;
  const hsPerMin = m.me.healShieldOnAllies / m.durMin;
  const ccPerMin = m.me.ccTimeSec / m.durMin;
  if (hsPerMin >= 400) {
    return good({ id: 'team_utility', category: 'fighting', impact: hsPerMin >= 700 ? 2 : 1, topic: 'utility', weight: hsPerMin / 200,
      title: `Healed and shielded ${fmtNum(m.me.healShieldOnAllies)} for your team`,
      detail: `${fmtNum(hsPerMin)} healing and shielding on allies per minute kept your carries in fights longer.` });
  }
  if (ccPerMin >= 1.5) {
    return good({ id: 'team_utility', category: 'fighting', impact: ccPerMin >= 2.5 ? 2 : 1, topic: 'utility', weight: ccPerMin,
      title: `${fmtNum(m.me.ccTimeSec)} seconds of crowd control`,
      detail: `You locked enemies down for ${fmtNum(m.me.ccTimeSec)} seconds over the game (${fmtNum(ccPerMin, 1)} per minute), which sets up kills for your team.` });
  }
  return null;
};

export const fightingRules: Rule[] = [killParticipation, damage, damageForGold, multiKill, soloKills, efficientKda, utility];
