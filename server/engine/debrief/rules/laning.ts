/** Laning phase: head-to-head with the lane opponent, early deaths, first blood, plates and towers. */
import { cap, countWord, fmtGold, fmtNum, fmtTime, joinList, plural } from '../format.ts';
import { zonePhrase } from '../geometry.ts';
import { participant, type DeathInfo } from '../metrics.ts';
import { bad, good, isJungle, isLaner, isSupport, matchupTip, type Rule, type RuleEnv } from './types.ts';

const MIN = 60_000;

function killersOf(env: RuleEnv, d: DeathInfo): string {
  return joinList(d.enemies.map((id) => {
    const p = participant(env.m, id);
    return p ? env.name(p.championId) : 'an enemy';
  }));
}

/** CS difference with the lane opponent at 15:00 (or 10:00 if the game is shorter). Laners only. */
const laneCs: Rule = (env) => {
  const { m } = env;
  if (!isLaner(env) || !env.oppName) return null;
  const snap = m.laneMid ?? m.lane10;
  if (!snap) return null;
  const thr = snap.min >= 14 ? 15 : 10;
  const at = snap.min * MIN;
  const early = m.lane10 && snap !== m.lane10 ? ` At 10:00 it was ${m.lane10.myCs} to ${m.lane10.oppCs}.` : '';
  if (snap.csDiff <= -thr) {
    const n = -snap.csDiff;
    const mt = matchupTip(env);
    const tip = 'Prioritise last hits over trades: step up when two or more minions are low or a cannon is about to die, and trade only when the enemy walks up to last-hit.' +
      (mt ? ` ${mt}` : '');
    return bad({
      id: 'lane_cs_deficit', category: 'laning', impact: n >= thr * 2 ? 3 : 2, topic: 'early_cs', weight: n,
      title: `Down ${n} CS to ${env.oppName} at ${snap.min}:00`,
      detail: `You had ${snap.myCs} CS to their ${snap.oppCs} at ${snap.min}:00, a gap worth roughly ${fmtGold(n * 20)}.${early}`,
      tip,
      drill: 'Practice tool, 10 minutes, no items and no abilities on minions: aim for 75+ CS by 10:00.',
      at: [at],
    });
  }
  if (snap.csDiff >= thr) {
    return good({
      id: 'lane_cs_lead', category: 'laning', impact: snap.csDiff >= thr * 2 ? 3 : 2, topic: 'early_cs', weight: snap.csDiff,
      title: `Out-farmed ${env.oppName} by ${snap.csDiff} CS by ${snap.min}:00`,
      detail: `You had ${snap.myCs} CS to their ${snap.oppCs} at ${snap.min}:00.${early}`,
      at: [at],
    });
  }
  return null;
};

/** Gold and XP state against the opponent (lane or enemy jungler). */
const laneState: Rule = (env) => {
  const { m } = env;
  if (!env.oppName || !m.role) return null;
  const snap = m.laneMid;
  if (!snap) return null;
  const thr = isSupport(env) ? 600 : 1000;
  const vs = isJungle(env) ? `the enemy ${env.oppName}` : env.oppName;
  const at = [snap.min * MIN];
  const lvl = snap.levelDiff !== 0 ? ` You were ${plural(Math.abs(snap.levelDiff), 'level')} ${snap.levelDiff > 0 ? 'ahead' : 'behind'}.` : '';
  if (snap.goldDiff >= thr) {
    return good({
      id: 'lane_gold_lead', category: 'laning', impact: snap.goldDiff >= thr * 2 ? 3 : 2, topic: 'lane_state', weight: snap.goldDiff / 100,
      title: `Ahead ${fmtGold(snap.goldDiff)} on ${vs} at ${snap.min}:00`,
      detail: `At ${snap.min}:00 you had ${fmtGold(snap.goldDiff)} more than ${vs}.${lvl}`,
      at,
    });
  }
  if (snap.goldDiff <= -thr) {
    const d15 = m.deaths.filter((d) => d.t < snap.min * MIN).length;
    const cause = d15 > 0
      ? ` ${cap(plural(d15, 'death'))} before ${snap.min}:00 account for a large part of it.`
      : snap.csDiff <= -10 ? ` Most of it is the ${-snap.csDiff} CS gap.` : '';
    const tip = d15 > 0
      ? 'When you fall behind, stop trading evenly: let the wave come to your tower, last-hit safely and wait for your jungler or your power spike before fighting again.'
      : 'Look for safe gold you are leaving behind: catch every cannon minion, and back with enough gold for a component instead of staying low on health.';
    return bad({
      id: 'lane_gold_deficit', category: 'laning', impact: snap.goldDiff <= -thr * 2 ? 3 : 2, topic: 'lane_state', weight: -snap.goldDiff / 100,
      title: `Behind ${fmtGold(snap.goldDiff)} to ${vs} at ${snap.min}:00`,
      detail: `At ${snap.min}:00 ${vs} had ${fmtGold(snap.goldDiff)} more than you.${lvl}${cause}`,
      tip,
      at,
    });
  }
  if (snap.xpDiff <= -900 && !isJungle(env)) {
    return bad({
      id: 'lane_xp_deficit', category: 'laning', impact: 2, topic: 'lane_state', weight: -snap.xpDiff / 100,
      title: `A level behind ${env.oppName} at ${snap.min}:00`,
      detail: `You were ${fmtNum(-snap.xpDiff)} XP behind at ${snap.min}:00 even though gold was close. XP is lost while you are dead or away from the wave.`,
      tip: 'Stay in XP range of your wave even when you cannot last-hit safely, and time your backs so you do not miss a full wave crashing under your tower.',
      at,
    });
  }
  return null;
};

/** Deaths before 15:00 where you lost a fight against your lane (1v1 or the 2v2 in bot lane). */
const earlySoloDeaths: Rule = (env) => {
  const { m } = env;
  if (!m.hasTimeline) return null;
  const ds = m.deaths.filter((d) => d.t < 15 * MIN && (d.kind === 'solo' || d.kind === 'lane'));
  if (!ds.length) return null;
  const n = ds.length;
  const where = isJungle(env) ? 'in the jungle' : 'in lane';
  const kinds = ds.every((d) => d.kind === 'lane') ? 'in the 2v2' : '1v1';
  const killers = [...new Set(ds.map((d) => killersOf(env, d)))];
  const who = killers.length === 1
    ? `${killers[0]} killed you at ${joinList(ds.map((d) => fmtTime(d.t)))}`
    : `You died at ${joinList(ds.map((d) => `${fmtTime(d.t)} (${killersOf(env, d)})`))}`;
  const mtip = matchupTip(env);
  // A support has no farm to fall back on: backing off means standing behind the carry, and a death leaves them alone.
  const fallBack = isSupport(env) ? 'drop back level with your carry and wait for the next window' : 'back off and farm at max range';
  const cost = isSupport(env)
    ? 'Each early death hands over the kill gold and leaves your carry alone against two, usually for a wave or more.'
    : 'Each early death costs you the kill gold plus a wave or two of CS and XP.';
  const tip = `Before you trade, check three things: is their main ability up, is their wave bigger than yours, and are you under half health? If any answer is yes, ${fallBack}.` +
    (mtip ? ` ${mtip}` : '');
  return bad({
    id: 'early_solo_deaths', category: 'laning', impact: n >= 2 ? 3 : 2, topic: 'early_deaths', weight: n * 10,
    title: n === 1 ? `Died ${kinds} ${where} at ${fmtTime(ds[0].t)}` : `${countWord(n)} deaths ${kinds} ${where} before 15:00`,
    detail: `${who} with no help from the rest of their team. ${cost}`,
    tip,
    drill: 'Next game, before every trade until 10:00, say out loud whether the enemy\'s key ability is up. Only commit when it is down.',
    at: ds.map((d) => d.t),
  });
};

/** Deaths before 15:00 to the enemy jungler or roamers. */
const earlyGankDeaths: Rule = (env) => {
  const { m } = env;
  if (!m.hasTimeline || isJungle(env)) return null;
  const ds = m.deaths.filter((d) => d.t < 15 * MIN && d.kind === 'gank');
  if (!ds.length) return null;
  const n = ds.length;
  const deep = ds.filter((d) => d.enemySide).length;
  const list = ds.map((d) => `${fmtTime(d.t)} ${zonePhrase(d.x, d.y, m.me.teamId)} (${killersOf(env, d)})`);
  const pos = deep ? ` ${deep === n ? (n === 1 ? 'It was' : 'All of them were') : `${countWord(deep)} of them were`} past the middle of the map, far from your tower.` : '';
  return bad({
    id: 'early_gank_deaths', category: 'laning', impact: n >= 2 ? 3 : 2, topic: 'early_deaths', weight: n * 9,
    title: n === 1 ? `Caught by a gank at ${fmtTime(ds[0].t)}` : `Caught by ${n} ganks before 15:00`,
    detail: `You died at ${joinList(list)}.${pos}`,
    tip: 'Track the enemy jungler: note where they show up and count where they can be next. When you cannot see them and your wave is past the middle, stop pushing and stand where you can walk back to your tower.',
    drill: 'Every time a wave crashes, look at the minimap and name where the enemy jungler was last seen.',
    at: ds.map((d) => d.t),
  });
};

const cleanLane: Rule = (env) => {
  const { m } = env;
  if (!m.hasTimeline || isJungle(env) || !m.role || m.durMin < 15 || m.deathsBefore15 !== 0) return null;
  const snap = m.laneMid;
  if (snap && snap.goldDiff < -300) return null;
  const extra = snap && env.oppName && snap.goldDiff >= 300 ? ` and finished it ${fmtGold(snap.goldDiff)} ahead of ${env.oppName}` : '';
  return good({
    id: 'clean_lane', category: 'laning', impact: 2, topic: 'early_deaths', weight: 5,
    title: 'No deaths before 15:00',
    detail: `You got through the laning phase without dying${extra}.`,
  });
};

const firstBlood: Rule = (env) => {
  const { m } = env;
  const fb = m.firstBlood;
  const pid = m.me.participantId;
  if (fb) {
    if (fb.killerId === pid) {
      return good({ id: 'first_blood', category: 'laning', impact: 2, topic: 'first_blood', weight: 3,
        title: `First blood at ${fmtTime(fb.t)}`,
        detail: `You killed ${env.name(participant(m, fb.victimId)?.championId ?? 0)} for first blood at ${fmtTime(fb.t)}.`, at: [fb.t] });
    }
    if (fb.assistIds.includes(pid) && m.allies.some((a) => a.participantId === fb.killerId)) {
      return good({ id: 'first_blood', category: 'laning', impact: 1, topic: 'first_blood', weight: 2,
        title: `Helped get first blood at ${fmtTime(fb.t)}`,
        detail: `You assisted on first blood at ${fmtTime(fb.t)}.`, at: [fb.t] });
    }
    return null;
  }
  if (!m.hasTimeline && m.me.firstBlood) {
    return good({ id: 'first_blood', category: 'laning', impact: 1, topic: 'first_blood', weight: 2,
      title: 'You were in on first blood', detail: 'You got or assisted first blood.' });
  }
  return null;
};

const plates: Rule = (env) => {
  const { m } = env;
  if (!isLaner(env) || m.plates === null || m.plates < 3) return null;
  return good({
    id: 'plates_taken', category: 'laning', impact: m.plates >= 5 ? 2 : 1, topic: 'plates', weight: m.plates,
    title: `Took ${m.plates} turret plates`,
    detail: `You took ${m.plates} plates, which is extra gold your opponent could not answer.`,
  });
};

/** Which outer tower fell first in your lane, if it fell early. */
const laneTower: Rule = (env) => {
  const { m } = env;
  if (!(isLaner(env) || isSupport(env)) || !m.hasTimeline) return null;
  const first = m.laneTowers[0];
  if (!first || first.t > 14 * MIN) return null;
  if (first.teamId !== m.me.teamId) {
    const took = first.killerId === m.me.participantId || first.assistIds.includes(m.me.participantId);
    return good({
      id: 'first_tower_lane', category: 'laning', impact: 2, topic: 'lane_tower', weight: 4,
      title: `Your lane took the first tower at ${fmtTime(first.t)}`,
      detail: `The enemy outer tower in your lane fell at ${fmtTime(first.t)}${took ? ' and you were part of it' : ''}. That opens the map for rotations and objectives.`,
      at: [first.t],
    });
  }
  return bad({
    id: 'lost_lane_tower_early', category: 'laning', impact: 2, topic: 'lane_tower', weight: 4,
    title: `Lost your outer tower at ${fmtTime(first.t)}`,
    detail: `Your outer tower in this lane fell at ${fmtTime(first.t)}, before 14:00, which gives the enemy free gold and room to roam.`,
    tip: 'When the lane is going badly, protect the tower first: clear each wave as it arrives, back right after a clear (not while a big wave is pushing in) and ask for help before the tower is low.',
    at: [first.t],
  });
};

/** Jungle: involvement in early kills. */
const jungleEarlyImpact: Rule = (env) => {
  const { m } = env;
  if (!isJungle(env) || m.teamKillsBefore15 === null || m.takedownsBefore15 === null) return null;
  const total = m.teamKillsBefore15;
  if (total < 3) return null;
  const share = m.takedownsBefore15 / total;
  if (share >= 0.6) {
    return good({ id: 'early_jungle_impact', category: 'laning', impact: share >= 0.8 ? 3 : 2, topic: 'early_impact', weight: share * 10,
      title: `In ${m.takedownsBefore15} of ${total} kills before 15:00`,
      detail: `You were part of ${Math.round(share * 100)}% of your team's kills before 15:00, so your early pathing turned into real pressure.` });
  }
  if (share <= 0.3) {
    return bad({ id: 'low_early_impact', category: 'laning', impact: 2, topic: 'early_impact', weight: (1 - share) * 10,
      title: `In only ${m.takedownsBefore15} of ${total} kills before 15:00`,
      detail: `Your team got ${total} kills before 15:00 and you were part of ${m.takedownsBefore15}. Your lanes were fighting without you.`,
      tip: 'Plan your first clear to end next to the lane that can fight: the one with the stronger early champion or the pushed wave. After every clear, check which lane has priority before choosing your next camp.',
      drill: 'In champion select, pick the lane you will gank first and plan the clear that ends there.' });
  }
  return null;
};

/** Jungle: CS taken from the enemy jungle, or lost to the enemy jungler. */
const jungleInvades: Rule = (env) => {
  const { m } = env;
  if (!isJungle(env)) return null;
  const mine = m.me.enemyJungleCs;
  const theirs = m.enemyJungler?.enemyJungleCs ?? null;
  if (theirs !== null && theirs >= 20 && (mine ?? 0) < theirs / 2) {
    return bad({ id: 'jungle_invaded', category: 'laning', impact: 2, topic: 'jungle_control', weight: theirs / 4,
      title: `Lost ${theirs} CS to enemy invades`,
      detail: `The enemy ${env.oppName ?? 'jungler'} took ${theirs} CS from your jungle${mine !== null ? `, while you took ${mine} from theirs` : ''}.`,
      tip: 'Ward the entrance to your far-side camps before your second clear, and when your lanes are pushed out, clear the side of your jungle the enemy can reach first.' });
  }
  if (mine !== null && mine >= 15) {
    return good({ id: 'enemy_jungle_pressure', category: 'laning', impact: mine >= 30 ? 2 : 1, topic: 'jungle_control', weight: mine / 5,
      title: `Took ${mine} CS from the enemy jungle`,
      detail: `You took ${mine} CS out of the enemy jungle, which slows their jungler and keeps them guessing where you are.` });
  }
  return null;
};

export const laningRules: Rule[] = [
  laneCs, laneState, earlySoloDeaths, earlyGankDeaths, cleanLane, firstBlood, plates, laneTower, jungleEarlyImpact, jungleInvades,
];
