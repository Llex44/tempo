/** The stat table: you, the lane opponent and the role benchmark side by side. */
import type { RoleBenchmarks, StatLine } from '../../../shared/types.ts';
import type { GameMetrics } from './metrics.ts';
import { SUPPORT_WARDS } from './rules/income.ts';

function r(n: number, d = 1): number {
  const f = 10 ** d;
  return Math.round(n * f) / f;
}

function verdict(you: number, bench: { mean: number; sd: number } | null, opp: number | null, higher: boolean): StatLine['verdict'] {
  const sign = higher ? 1 : -1;
  if (bench && bench.sd > 0) {
    const z = sign * (you - bench.mean) / bench.sd;
    return z >= 0.5 ? 'good' : z <= -0.5 ? 'bad' : 'ok';
  }
  if (opp !== null) {
    const ref = Math.max(Math.abs(opp), 1);
    const diff = sign * (you - opp) / ref;
    return diff >= 0.1 ? 'good' : diff <= -0.1 ? 'bad' : 'ok';
  }
  return 'ok';
}

export function buildStats(m: GameMetrics, b: RoleBenchmarks): StatLine[] {
  const me = m.me;
  const o = m.opp;
  const dur = m.durMin;
  const scale = Math.min(1.5, Math.max(0.5, dur / 30));
  const support = m.role === 'UTILITY';
  const lines: StatLine[] = [];
  const add = (
    id: string, label: string, you: number, opp: number | null,
    bench: { mean: number; sd: number } | null, unit: StatLine['unit'], higherIsBetter = true,
  ) => {
    lines.push({ id, label, you, opponent: opp, benchmark: bench ? r(bench.mean, 2) : null, unit, higherIsBetter, verdict: verdict(you, bench, opp, higherIsBetter) });
  };
  const oppKda = o ? r((o.kills + o.assists) / Math.max(1, o.deaths)) : null;
  add('kda', 'KDA', r(m.kda), oppKda, null, '');
  add('deaths', 'Deaths', me.deaths, o ? o.deaths : null, { mean: r(b.metrics.deaths.mean * scale), sd: b.metrics.deaths.sd }, '', false);
  if (!support) {
    add('csPerMin', 'CS per minute', r(me.cs / dur), o ? r(o.cs / dur) : null, b.metrics.csPerMin, '/min');
    if (m.csAt10 !== null) add('csAt10', 'CS at 10:00', m.csAt10, m.oppCsAt10, b.metrics.csAt10, '');
  }
  add('goldPerMin', 'Gold per minute', r(m.goldPerMin, 0), o ? r(o.gold / dur, 0) : null, b.metrics.goldPerMin, '/min');
  if (support) {
    // Where a support's economy shows: gold banked by the end of lane, and how early the support item paid out.
    if (m.goldAt10 !== null) add('goldAt10', 'Gold at 10:00', m.goldAt10, m.oppGoldAt10, null, '');
    if (m.supportWardsAt !== null) {
      add('supportItemWards', 'First support item ward', Math.round(m.supportWardsAt / 1000), m.oppSupportWardsAt !== null ? Math.round(m.oppSupportWardsAt / 1000) : null,
        { mean: SUPPORT_WARDS.mean / 1000, sd: SUPPORT_WARDS.sd / 1000 }, 'time', false);
    }
  }
  add('damagePerMin', 'Damage per minute', r(m.damagePerMin, 0), o ? r(o.damageToChampions / dur, 0) : null, b.metrics.damagePerMin, '/min');
  const oppTeamDmg = o ? m.game.participants.filter((p) => p.teamId === o.teamId).reduce((s, p) => s + p.damageToChampions, 0) : 0;
  add('damageShare', 'Damage share', r(m.damageShare * 100, 0), o && oppTeamDmg ? r((o.damageToChampions / oppTeamDmg) * 100, 0) : null,
    { mean: b.metrics.damageShare.mean * 100, sd: b.metrics.damageShare.sd * 100 }, '%');
  const oppTeamKills = o ? (m.enemyTeam?.kills || m.enemies.reduce((s, p) => s + p.kills, 0)) : 0;
  add('killParticipation', 'Kill participation', r(m.killParticipation * 100, 0),
    o && oppTeamKills ? r(Math.min(1, (o.kills + o.assists) / oppTeamKills) * 100, 0) : null,
    { mean: b.metrics.killParticipation.mean * 100, sd: b.metrics.killParticipation.sd * 100 }, '%');
  add('visionPerMin', 'Vision score per minute', r(m.visionPerMin, 2), o ? r(o.visionScore / dur, 2) : null, b.metrics.visionPerMin, '/min');
  add('controlWards', 'Control wards bought', me.controlWardsBought, o ? o.controlWardsBought : null,
    { mean: r(b.metrics.controlWards.mean * scale), sd: b.metrics.controlWards.sd }, '');
  add('wardsKilled', 'Wards cleared', me.wardsKilled, o ? o.wardsKilled : null,
    { mean: r(b.metrics.wardsKilled.mean * scale), sd: b.metrics.wardsKilled.sd }, '');
  add('timeDead', 'Time dead', me.timeDeadSec, o ? o.timeDeadSec : null, null, 's', false);
  // Only for champions that actually heal or shield: comparing an engage tank with an enchanter says nothing.
  if (support && me.healShieldOnAllies / dur >= 100) {
    add('healShieldPerMin', 'Heal and shield per minute', r(me.healShieldOnAllies / dur, 0), o ? r(o.healShieldOnAllies / dur, 0) : null, null, '/min');
  }
  return lines.slice(0, support ? 14 : 12);
}
