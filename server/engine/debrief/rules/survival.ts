/** Survival: how often, where and when you died, and what each death cost. */
import { countWord, fmtGold, fmtNum, fmtPct, fmtTime, joinList, OBJECTIVE_LABEL, plural } from '../format.ts';
import { zonePhrase } from '../geometry.ts';
import type { DeathInfo, GameMetrics } from '../metrics.ts';
import { bad, good, type Rule } from './types.ts';

const MIN = 60_000;

/** Expected deaths for this role in a game this long. */
export function expectedDeaths(m: GameMetrics, mean: number): number {
  return mean * Math.min(1.5, Math.max(0.5, m.durMin / 30));
}

function dominantPattern(m: GameMetrics): 'isolated' | 'gank' | 'outnumbered' | 'mixed' {
  const ds = m.deaths;
  if (!ds.length) return 'mixed';
  const iso = ds.filter((d) => d.isolated).length;
  const gank = ds.filter((d) => d.kind === 'gank').length;
  const out = ds.filter((d) => d.kind === 'outnumbered').length;
  const max = Math.max(iso, gank, out);
  if (max < ds.length * 0.4) return 'mixed';
  return max === iso ? 'isolated' : max === gank ? 'gank' : 'outnumbered';
}

const deathCount: Rule = (env) => {
  const { m, bench } = env;
  const ref = bench.metrics.deaths;
  const expected = expectedDeaths(m, ref.mean);
  const d = m.me.deaths;
  const z = (d - expected) / ref.sd;
  const dead = m.me.timeDeadSec;
  const deadShare = dead / m.game.durationSec;
  const deadText = dead > 0 ? ` You spent ${fmtTime(dead * 1000)} dead, ${fmtPct(deadShare)} of the game.` : '';
  if (d >= 6 && z >= 1) {
    const pattern = m.hasTimeline ? dominantPattern(m) : 'mixed';
    const tips: Record<typeof pattern, string> = {
      isolated: 'Most of your deaths came while you were alone. Before you walk forward on your own, check how many enemies are visible; if three or more are missing, play near your team or your tower.',
      gank: 'Most of your deaths came from enemies joining from fog. When you cannot see the enemy jungler or mid laner, keep your wave on your side of the map and keep an escape ready.',
      outnumbered: 'Most of your deaths came while outnumbered. Before you commit, count the enemies you can see against your allies nearby; if you are short, wait for your team or back off.',
      mixed: 'Before every risky step forward, ask two questions: who can see me, and which enemies are missing from the map? If you cannot answer both, step back.',
    };
    return bad({
      id: 'many_deaths', category: 'survival', impact: z >= 2 ? 3 : 2, topic: 'deaths', weight: z * 4,
      title: `Died ${d} times`,
      detail: `That is about ${fmtNum(Math.max(1, d - expected))} more than an average ${env.roleLabel} player in a ${fmtTime(m.game.durationSec * 1000)} game.${deadText}`,
      tip: tips[pattern],
      drill: `Next game, aim for ${Math.max(3, Math.round(expected) - 1)} deaths or fewer. Each time you die, note in one word why (alone, ganked, outnumbered, greedy).`,
      at: m.deaths.map((x) => x.t),
    });
  }
  if (deadShare >= 0.15 && dead >= 150) {
    return bad({
      id: 'long_time_dead', category: 'survival', impact: deadShare >= 0.22 ? 3 : 2, topic: 'deaths', weight: deadShare * 20,
      title: `Spent ${fmtTime(dead * 1000)} dead`,
      detail: `${fmtPct(deadShare)} of the game was spent on the death timer. Late deaths are long, and the map moves on without you.`,
      tip: 'Late in the game, a death costs close to a minute. After 25:00, do not take side waves past the middle of the map unless you can see most of the enemy team elsewhere.',
    });
  }
  if (m.durMin >= 20 && d <= Math.max(1, Math.floor(expected * 0.45))) {
    return good({
      id: 'few_deaths', category: 'survival', impact: d === 0 ? 3 : 2, topic: 'deaths', weight: (expected - d) * 2,
      title: d === 0 ? 'Did not die all game' : `Died just ${plural(d, 'time')} in ${fmtTime(m.game.durationSec * 1000)}`,
      detail: `An average ${env.roleLabel} player dies about ${fmtNum(expected)} times in a game this long. Staying alive kept you on the map and your gold working.`,
    });
  }
  return null;
};

function deathsWhere(m: GameMetrics, ds: DeathInfo[]): string {
  return joinList(ds.map((d) => `${fmtTime(d.t)} ${zonePhrase(d.x, d.y, m.me.teamId)}`));
}

/** Caught alone deep on the enemy side. */
const isolatedDeaths: Rule = (env) => {
  const { m } = env;
  if (!m.hasTimeline) return null;
  const ds = m.deaths.filter((d) => d.isolated && (d.zone === 'enemy_jungle' || d.zone === 'enemy_base' || (d.enemySide && d.zone !== 'lane')) && d.t >= 8 * MIN);
  if (!ds.length) return null;
  const n = ds.length;
  return bad({
    id: 'isolated_deaths', category: 'survival', impact: n >= 2 ? 3 : 2, topic: 'isolated', weight: n * 6,
    title: n === 1 ? `Caught alone on the enemy side at ${fmtTime(ds[0].t)}` : `Caught alone on the enemy side ${n} times`,
    detail: `You died at ${deathsWhere(m, ds)} with no ally close enough to help.`,
    tip: `Only walk into the enemy half when you have vision there and an ally nearby, or when you can see most enemies on the map somewhere else. Otherwise ${m.role === 'UTILITY' ? 'stay with your carry and ward from your own half' : 'farm the side wave on your half'}.`,
    drill: 'Next game, before you cross the river alone, check the minimap: if three or more enemies are missing, turn back.',
    at: ds.map((d) => d.t),
  });
};

const OBJ_IMPACT: Record<string, 1 | 2 | 3> = { BARON: 3, ELDER: 3, DRAGON: 2, HERALD: 2, ATAKHAN: 2, GRUBS: 1 };

/** Died shortly before the enemy took a major objective. */
const deathBeforeObjective: Rule = (env) => {
  const { m } = env;
  if (!m.hasTimeline) return null;
  // Only deaths where you were picked off (alone, or by one or two enemies). Dying in the 5v5 at the pit is a
  // lost fight, not this mistake, and counting it made the rule fire in most games.
  const ds = m.deaths.filter((d) => d.enemyObjectiveAfter && (d.isolated || d.enemies.length <= 2));
  if (!ds.length) return null;
  const sorted = [...ds].sort((a, b) => (OBJ_IMPACT[b.enemyObjectiveAfter!.kind] ?? 1) - (OBJ_IMPACT[a.enemyObjectiveAfter!.kind] ?? 1));
  const worst = sorted[0];
  const obj = worst.enemyObjectiveAfter!;
  const gap = Math.max(1, Math.round((obj.t - worst.t) / 1000));
  const label = OBJECTIVE_LABEL[obj.kind] ?? 'an objective';
  let impact = OBJ_IMPACT[obj.kind] ?? 1;
  if (ds.length >= 2 && impact < 3) impact = (impact + 1) as 2 | 3;
  const more = ds.length > 1
    ? ` It happened ${ds.length} times in total (${joinList(ds.map((d) => `${OBJECTIVE_LABEL[d.enemyObjectiveAfter!.kind]} at ${fmtTime(d.enemyObjectiveAfter!.t)}`))}).`
    : '';
  return bad({
    id: 'death_before_objective', category: 'survival', impact, topic: 'objective_deaths', weight: impact * 3 + ds.length,
    title: `Died ${gap}s before the enemy took ${label}`,
    detail: `You died at ${fmtTime(worst.t)} ${zonePhrase(worst.x, worst.y, m.me.teamId)} and the enemy took ${label} at ${fmtTime(obj.t)} while your team was a player down.${more}`,
    tip: 'In the minute before a major objective, play for being alive: no face-checking brush, no side wave past the river, and arrive at the pit with your team.',
    drill: 'Next game, when an objective is about a minute away, say out loud where you will be standing when it starts.',
    at: ds.flatMap((d) => [d.t, d.enemyObjectiveAfter!.t]),
  });
};

const shutdownGiven: Rule = (env) => {
  const { m } = env;
  const ds = m.deaths.filter((d) => d.shutdown >= 300);
  if (!ds.length) return null;
  const top = ds.reduce((a, b) => (b.shutdown > a.shutdown ? b : a));
  const total = ds.reduce((s, d) => s + d.shutdown, 0);
  return bad({
    id: 'shutdown_given', category: 'survival', impact: total >= 700 ? 3 : 2, topic: 'shutdown', weight: total / 100,
    title: ds.length === 1 ? `Gave up a ${fmtNum(top.shutdown)} gold shutdown at ${fmtTime(top.t)}` : `Gave up ${fmtGold(total)} in shutdowns`,
    detail: `You died with a bounty on your head ${ds.length === 1 ? `at ${fmtTime(top.t)} ${zonePhrase(top.x, top.y, m.me.teamId)}` : `${ds.length} times (${deathsWhere(m, ds)})`}, which handed the enemy team their way back into the game.`,
    tip: 'When you have a bounty, you are worth more than most objectives. Stay with your team, let the enemy come to you, and do not walk into unwarded fog alone.',
    at: ds.map((d) => d.t),
  });
};

/** Several deaths in a short window: chasing a loss instead of resetting. */
const tiltDeaths: Rule = (env) => {
  const { m } = env;
  const ds = m.deaths;
  if (ds.length < 3) return null;
  let best: DeathInfo[] = [];
  for (let i = 0; i < ds.length; i++) {
    const win = ds.filter((d) => d.t >= ds[i].t && d.t - ds[i].t <= 5 * MIN);
    if (win.length > best.length) best = win;
  }
  if (best.length < 3) return null;
  const span = best[best.length - 1].t - best[0].t;
  return bad({
    id: 'tilt_deaths', category: 'survival', impact: best.length >= 4 ? 3 : 2, topic: 'tilt', weight: best.length * 4,
    title: `${countWord(best.length)} deaths in ${Math.max(1, Math.ceil(span / MIN))} minutes`,
    detail: `You died at ${deathsWhere(m, best)}. Deaths that come in a row usually mean going straight back to the same fight before the situation changed.`,
    tip: 'After a death, use the timer to reset: look at the map, pick the next safe thing to do (a wave, your jungle, grouping), and do not walk back to the spot where you died to win it back.',
    drill: 'Next game, after every death, wait until you respawn to decide where to go, and say the reason out loud.',
    at: best.map((d) => d.t),
  });
};

/** Dying while holding a lot of unspent gold. */
const diedWithGold: Rule = (env) => {
  const { m } = env;
  const ds = m.deaths.filter((d) => d.goldOnHand !== null && d.goldOnHand >= 1500);
  if (!ds.length) return null;
  const most = ds.reduce((a, b) => ((b.goldOnHand ?? 0) > (a.goldOnHand ?? 0) ? b : a));
  return bad({
    id: 'died_with_gold', category: 'survival', impact: ds.length >= 2 || (most.goldOnHand ?? 0) >= 2500 ? 2 : 1, topic: 'unspent_gold', weight: ds.length * 2,
    title: ds.length === 1 ? `Died holding ${fmtGold(most.goldOnHand ?? 0)} at ${fmtTime(most.t)}` : `Died with 1.5k+ gold unspent ${ds.length} times`,
    detail: `At ${joinList(ds.map((d) => `${fmtTime(d.t)} (${fmtGold(d.goldOnHand ?? 0)})`))} you died with gold in your pocket. That gold was not helping you win the fight.`,
    tip: 'When you have enough for your next component and no fight is about to start, back and spend it before the next play.',
    at: ds.map((d) => d.t),
  });
};

export const survivalRules: Rule[] = [deathCount, isolatedDeaths, deathBeforeObjective, shutdownGiven, tiltDeaths, diedWithGold];
