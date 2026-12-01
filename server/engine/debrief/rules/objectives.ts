/** Objectives: neutral objectives taken with or without you, and tower pressure. */
import { fmtNum, fmtTime, joinList, OBJECTIVE_LABEL } from '../format.ts';
import type { GameMetrics, ObjectiveInfo } from '../metrics.ts';
import { bad, good, isJungle, isLaner, isSupport, type Rule } from './types.ts';

/** Grubs come in groups; count each group take (events within 90s) once. */
export function groupObjectives(objs: ObjectiveInfo[]): ObjectiveInfo[] {
  const out: ObjectiveInfo[] = [];
  for (const o of objs) {
    const prev = out[out.length - 1];
    if (prev && o.kind === 'GRUBS' && prev.kind === 'GRUBS' && prev.mine === o.mine && o.t - prev.t <= 90_000) {
      prev.participated = prev.participated || o.participated;
      continue;
    }
    out.push({ ...o });
  }
  return out;
}

export function objectiveTally(m: GameMetrics): { mine: ObjectiveInfo[]; theirs: ObjectiveInfo[]; joined: ObjectiveInfo[] } {
  const all = groupObjectives(m.objectives);
  const mine = all.filter((o) => o.mine);
  return { mine, theirs: all.filter((o) => !o.mine), joined: mine.filter((o) => o.participated) };
}

const participation: Rule = (env) => {
  const { m } = env;
  if (!m.hasTimeline || !m.role) return null;
  const { mine, joined } = objectiveTally(m);
  if (mine.length < 3) return null;
  const share = joined.length / mine.length;
  if (share >= 0.75) {
    return good({
      id: 'objective_participation_high', category: 'objectives', impact: isJungle(env) || share === 1 ? 2 : 1, topic: 'obj_participation', weight: share * 5,
      title: `Helped take ${joined.length} of your team's ${mine.length} objectives`,
      detail: `You were there for ${joinList(joined.slice(0, 5).map((o) => `${OBJECTIVE_LABEL[o.kind]} at ${fmtTime(o.t)}`))}${joined.length > 5 ? ' and more' : ''}.`,
      at: joined.map((o) => o.t),
    });
  }
  const limit = m.role === 'TOP' || m.role === 'BOTTOM' ? 0.2 : 0.34;
  if (share <= limit) {
    const missed = mine.filter((o) => !o.participated);
    const deadFor = missed.filter((o) => o.deadAtTime).length;
    return bad({
      id: 'missed_objectives', category: 'objectives', impact: isJungle(env) || isSupport(env) ? 2 : 1, topic: 'obj_participation', weight: (1 - share) * 5,
      title: `Missed ${missed.length} of your team's ${mine.length} objectives`,
      detail: `You were part of ${joined.length} of the ${mine.length} neutral objectives your team took.${deadFor ? ` You were dead for ${deadFor} of them.` : ''}`,
      tip: isJungle(env)
        ? 'Plan your clears so you finish next to the next objective about a minute before it spawns, and call your lanes over before you start it.'
        : 'When an objective is about a minute away, push your wave and walk toward it with your jungler. Arriving late means the fight starts 4v5.',
      at: missed.map((o) => o.t),
    });
  }
  return null;
};

/** Junglers own neutral objective control. */
const control: Rule = (env) => {
  const { m } = env;
  if (!isJungle(env)) return null;
  let ours: number;
  let total: number;
  if (m.hasTimeline) {
    const t = objectiveTally(m);
    ours = t.mine.length;
    total = t.mine.length + t.theirs.length;
  } else {
    if (!m.myTeam || !m.enemyTeam) return null;
    ours = m.myTeam.dragons + m.myTeam.barons + m.myTeam.heralds;
    total = ours + m.enemyTeam.dragons + m.enemyTeam.barons + m.enemyTeam.heralds;
  }
  if (total < 4) return null;
  const share = ours / total;
  if (share >= 0.7) {
    return good({ id: 'objective_control', category: 'objectives', impact: 2, topic: 'obj_control', weight: share * 5,
      title: `Your team took ${ours} of ${total} neutral objectives`,
      detail: `Objective control is the jungler's main job, and this game it went your way.` });
  }
  if (share <= 0.3) {
    return bad({ id: 'objectives_conceded', category: 'objectives', impact: 2, topic: 'obj_control', weight: (1 - share) * 5,
      title: `The enemy took ${total - ours} of ${total} neutral objectives`,
      detail: `Your team took ${ours} of the ${total} neutral objectives this game.`,
      tip: 'Move toward each objective 60 to 90 seconds early, ward around the pit, and if you cannot contest it, trade: take camps, plates or a tower on the other side of the map at the same time.' });
  }
  return null;
};

const towers: Rule = (env) => {
  const { m } = env;
  const me = m.me;
  if (!m.role || isSupport(env)) return null;
  if (me.turretTakedowns >= 4 || me.damageToTurrets >= 6000) {
    return good({
      id: 'tower_pressure', category: 'objectives', impact: me.damageToTurrets >= 9000 || me.turretTakedowns >= 6 ? 2 : 1, topic: 'towers', weight: me.turretTakedowns,
      title: `In on ${me.turretTakedowns} towers, ${fmtNum(me.damageToTurrets)} tower damage`,
      detail: `Towers are permanent gold and map space. You turned your fights and waves into structures.`,
    });
  }
  if (isLaner(env) && m.durMin >= 25 && me.turretTakedowns === 0 && me.damageToTurrets < 1000) {
    return bad({
      id: 'no_tower_pressure', category: 'objectives', impact: 1, topic: 'towers', weight: 1,
      title: `No towers in ${fmtTime(m.game.durationSec * 1000)}`,
      detail: `You did ${fmtNum(me.damageToTurrets)} damage to towers and were not part of any tower kill.`,
      tip: 'When your lane opponent dies or backs, push the wave into their tower and hit it, even for a few seconds. Plates and towers stay taken.',
    });
  }
  return null;
};

export const objectiveRules: Rule[] = [participation, control, towers];
