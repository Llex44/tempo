/**
 * Turns a GameRecord into the numbers the rules, scoring and story need, for one subject.
 * Pure and defensive: every timeline-derived value is null when the timeline cannot support it.
 */
import type {
  GameRecord, ObjectiveKind, ParticipantRecord, Role, TeamId, TeamRecord, TimelineEvent, TimelineFrame,
} from '../../../shared/types.ts';
import { distance, isEnemySide, relativeZone, type RelZone } from './geometry.ts';

const MIN = 60_000;
/** A pile this size buys any basic component, so holding it means a trip to base is overdue. */
export const UNSPENT_GOLD = 1200;

export type KillEvent = Extract<TimelineEvent, { type: 'KILL' }>;
export type ObjectiveEvent = Extract<TimelineEvent, { type: 'OBJECTIVE' }>;
export type BuildingEvent = Extract<TimelineEvent, { type: 'BUILDING' }>;

/** How a death happened, from the subject's point of view. */
export type DeathKind =
  | 'solo'        // exactly one enemy champion involved
  | 'lane'        // only the lane opponents (bot lane 2v2)
  | 'gank'        // enemy jungler or another lane joined
  | 'outnumbered' // 3+ enemies, typically a teamfight or a collapse
  | 'other';      // executed / no enemy champion credited

export interface DeathInfo {
  t: number;
  x: number;
  y: number;
  zone: RelZone;
  enemySide: boolean;
  killerId: number;
  /** Enemy champions credited with the kill (killer + assists). */
  enemies: number[];
  kind: DeathKind;
  /** Shutdown gold the enemy collected for killing you. */
  shutdown: number;
  /** Unspent gold in the last frame before the death. */
  goldOnHand: number | null;
  /** First enemy epic objective taken within 60s after this death. */
  enemyObjectiveAfter: { kind: ObjectiveKind; t: number } | null;
  /** No ally nearby and no ally in the fight. */
  isolated: boolean;
  /** Estimated respawn time, ms. */
  deadUntil: number;
}

export interface ObjectiveInfo {
  t: number;
  kind: ObjectiveKind;
  mine: boolean;
  participated: boolean;
  deadAtTime: boolean;
}

export interface LaneSnapshot {
  min: number;
  myCs: number;
  oppCs: number;
  csDiff: number;
  goldDiff: number;
  xpDiff: number;
  levelDiff: number;
}

export interface GameMetrics {
  game: GameRecord;
  me: ParticipantRecord;
  opp: ParticipantRecord | null;
  role: Role | null;
  allies: ParticipantRecord[];
  enemies: ParticipantRecord[];
  myTeam: TeamRecord | null;
  enemyTeam: TeamRecord | null;
  enemyJungler: ParticipantRecord | null;
  durMin: number;
  hasTimeline: boolean;

  teamKills: number;
  killParticipation: number;
  damageShare: number;
  goldShare: number;
  csPerMin: number;
  goldPerMin: number;
  damagePerMin: number;
  visionPerMin: number;
  kda: number;
  /** From the timeline frame at 10:00, else the record's csAt10. */
  csAt10: number | null;
  oppCsAt10: number | null;
  /** Head-to-head with the lane opponent at 10:00 (for a jungler: the enemy jungler). */
  lane10: LaneSnapshot | null;
  /** 15:00, or 14:00 in a short game. */
  laneMid: LaneSnapshot | null;
  csPhases: { early: number | null; mid: number | null; late: number | null };
  /** Total gold earned by 10:00 (timeline only). */
  goldAt10: number | null;
  oppGoldAt10: number | null;
  /**
   * When the subject's first support-item ward went down (ms). The item only carries wards once its first
   * quest stage is done, so this marks the upgrade plus the trip to base that followed. Null without ward events.
   */
  supportWardsAt: number | null;
  oppSupportWardsAt: number | null;
  /** Unspent gold between 5:00 and the last two minutes: minutes spent holding UNSPENT_GOLD or more, and the biggest pile. */
  unspent: { minutes: number; peak: number; peakMin: number } | null;
  csSeries: Array<{ min: number; you: number; opponent: number | null }>;
  teamGoldDiff: Array<{ min: number; team: number; lane: number | null }>;

  deaths: DeathInfo[];
  deathsBefore15: number | null;
  soloDeathsBefore15: number | null;
  /** Kill events where the subject was the killer. */
  myKills: KillEvent[];
  soloKills: number | null;
  teamKillsBefore15: number | null;
  takedownsBefore15: number | null;
  firstBlood: KillEvent | null;
  objectives: ObjectiveInfo[];
  /** Plates taken by the subject (timeline) or the record's turretPlates. */
  plates: number | null;
  /** Towers in the subject's lane, in time order. */
  laneTowers: BuildingEvent[];
  allEvents: TimelineEvent[];
  frames: TimelineFrame[];
}

export function findSubject(game: GameRecord, puuid: string): ParticipantRecord | null {
  return game.participants.find((p) => p.puuid === puuid) ?? null;
}

export function laneOpponent(game: GameRecord, me: ParticipantRecord): ParticipantRecord | null {
  if (!me.role) return null;
  const opps = game.participants.filter((p) => p.teamId !== me.teamId && p.role === me.role);
  return opps.length === 1 ? opps[0] : null;
}

/** Map lane for a role, used to find "your" towers. */
export function roleLane(role: Role | null): 'TOP' | 'MID' | 'BOT' | null {
  if (role === 'TOP') return 'TOP';
  if (role === 'MIDDLE') return 'MID';
  if (role === 'BOTTOM' || role === 'UTILITY') return 'BOT';
  return null;
}

// Base respawn timer by level (seconds), before late-game scaling. Approximate on purpose.
const BASE_RESPAWN = [10, 10, 12, 12, 14, 16, 20, 25, 28, 32.5, 35, 37.5, 40, 42.5, 45, 47.5, 50, 52.5];

export function estimateRespawnSec(level: number, tMs: number): number {
  const base = BASE_RESPAWN[Math.max(1, Math.min(18, level)) - 1];
  const minutes = tMs / MIN;
  const scale = minutes <= 15 ? 1 : 1 + Math.min(0.5, (minutes - 15) * 0.02);
  return base * scale;
}

/**
 * Frames may report cs as total (lane + jungle, like ParticipantRecord.cs) or as lane minions only.
 * Decide once per game by comparing the subject's last frame with the final record.
 */
function frameCsIsLaneOnly(frames: TimelineFrame[], me: ParticipantRecord): boolean {
  const last = frames[frames.length - 1]?.p[me.participantId];
  if (!last || last.jungleCs <= 0) return false;
  return Math.abs(last.cs + last.jungleCs - me.cs) < Math.abs(last.cs - me.cs);
}

export function computeMetrics(game: GameRecord, me: ParticipantRecord): GameMetrics {
  const durMin = Math.max(1, game.durationSec / 60);
  const allies = game.participants.filter((p) => p.teamId === me.teamId);
  const enemies = game.participants.filter((p) => p.teamId !== me.teamId);
  const opp = laneOpponent(game, me);
  const enemyJungler = enemies.find((p) => p.role === 'JUNGLE') ?? null;
  const myTeam = game.teams.find((t) => t.teamId === me.teamId) ?? null;
  const enemyTeam = game.teams.find((t) => t.teamId !== me.teamId) ?? null;

  const teamKills = myTeam?.kills || allies.reduce((s, p) => s + p.kills, 0);
  const teamDamage = allies.reduce((s, p) => s + p.damageToChampions, 0);
  const teamGold = allies.reduce((s, p) => s + p.gold, 0);

  const tl = game.timeline && game.timeline.frames.length > 1 ? game.timeline : null;
  const frames = tl?.frames ?? [];
  const events = tl ? [...tl.events].sort((a, b) => a.t - b.t) : [];
  const laneOnly = tl ? frameCsIsLaneOnly(frames, me) : false;
  const fcs = (f: TimelineFrame | undefined, pid: number): number | null => {
    const s = f?.p[pid];
    if (!s) return null;
    return laneOnly ? s.cs + s.jungleCs : s.cs;
  };

  const snapshot = (min: number): LaneSnapshot | null => {
    if (!opp || !frames[min]) return null;
    const a = frames[min].p[me.participantId];
    const b = frames[min].p[opp.participantId];
    if (!a || !b) return null;
    const myCs = fcs(frames[min], me.participantId) ?? 0;
    const oppCs = fcs(frames[min], opp.participantId) ?? 0;
    return {
      min, myCs, oppCs, csDiff: myCs - oppCs, goldDiff: a.gold - b.gold, xpDiff: a.xp - b.xp, levelDiff: a.level - b.level,
    };
  };

  const midMin = frames.length > 15 ? 15 : frames.length > 14 ? 14 : null;

  // CS
  const csAt10 = frames[10] ? fcs(frames[10], me.participantId) : me.csAt10;
  const oppCsAt10 = opp ? (frames[10] ? fcs(frames[10], opp.participantId) : opp.csAt10) : null;
  const cs10 = frames[10] ? fcs(frames[10], me.participantId) : null;
  const cs20 = frames[20] ? fcs(frames[20], me.participantId) : null;
  const csPhases = {
    early: cs10 !== null ? cs10 / 10 : null,
    mid: cs10 !== null && cs20 !== null ? (cs20 - cs10) / 10 : null,
    late: cs20 !== null && durMin >= 25 ? (me.cs - cs20) / (durMin - 20) : null,
  };
  const goldAt = (pid: number): number | null => frames[10]?.p[pid]?.gold ?? null;
  const firstSupportWard = (pid: number): number | null => {
    const w = events.find((e) => e.type === 'WARD_PLACED' && e.creatorId === pid && e.wardType === 'SIGHT_WARD');
    return w ? w.t : null;
  };
  let unspent: GameMetrics['unspent'] = null;
  if (frames.length > 8) {
    unspent = { minutes: 0, peak: 0, peakMin: 0 };
    for (let min = 5; min < frames.length - 2; min++) {
      const held = frames[min].p[me.participantId]?.currentGold ?? 0;
      if (held >= UNSPENT_GOLD) unspent.minutes++;
      if (held > unspent.peak) { unspent.peak = held; unspent.peakMin = min; }
    }
  }
  const csSeries = frames.map((f, min) => ({
    min,
    you: fcs(f, me.participantId) ?? 0,
    opponent: opp ? fcs(f, opp.participantId) : null,
  }));
  const allyIds = new Set(allies.map((p) => p.participantId));
  const enemyIds = new Set(enemies.map((p) => p.participantId));
  const teamGoldDiff = frames.map((f, min) => {
    let team = 0;
    for (const [pid, s] of Object.entries(f.p)) {
      const id = Number(pid);
      if (allyIds.has(id)) team += s.gold;
      else if (enemyIds.has(id)) team -= s.gold;
    }
    const a = f.p[me.participantId];
    const b = opp ? f.p[opp.participantId] : undefined;
    return { min, team, lane: a && b ? a.gold - b.gold : null };
  });

  // Kills / deaths
  const kills = events.filter((e): e is KillEvent => e.type === 'KILL');
  const objectivesRaw = events.filter((e): e is ObjectiveEvent => e.type === 'OBJECTIVE');
  const firstBlood = kills.find((k) => enemyIds.has(k.victimId) || allyIds.has(k.victimId)) ?? null;
  const myKills = kills.filter((k) => k.killerId === me.participantId);

  const deathEvents = kills.filter((k) => k.victimId === me.participantId);
  const laneEnemyIds = new Set<number>();
  if (opp) laneEnemyIds.add(opp.participantId);
  if (me.role === 'BOTTOM' || me.role === 'UTILITY') {
    for (const e of enemies) if (e.role === 'BOTTOM' || e.role === 'UTILITY') laneEnemyIds.add(e.participantId);
  }

  const rawDeaths = deathEvents.map((k) => {
    const involved = [k.killerId, ...k.assistIds].filter((id) => enemyIds.has(id));
    const uniq = [...new Set(involved)];
    let kind: DeathKind;
    if (uniq.length === 0) kind = 'other';
    else if (uniq.length >= 3) kind = 'outnumbered';
    else if (uniq.length === 1) {
      const byJungler = me.role !== 'JUNGLE' && enemyJungler !== null && uniq[0] === enemyJungler.participantId;
      kind = byJungler ? 'gank' : 'solo';
    } else if (uniq.every((id) => laneEnemyIds.has(id))) kind = 'lane';
    else kind = me.role === 'JUNGLE' ? 'outnumbered' : 'gank';
    const before = frames[Math.floor(k.t / MIN)]?.p[me.participantId];
    const objAfter = objectivesRaw.find((o) => o.teamId !== me.teamId && o.t > k.t && o.t - k.t <= 60_000);
    const nearFrame = frames[Math.round(k.t / MIN)];
    let allyNear = false;
    if (nearFrame) {
      for (const a of allies) {
        if (a.participantId === me.participantId) continue;
        const s = nearFrame.p[a.participantId];
        if (s && distance(s.x, s.y, k.x, k.y) < 2500) { allyNear = true; break; }
      }
    }
    const allyInFight = kills.some((o) => o !== k && Math.abs(o.t - k.t) <= 15_000 &&
      ([o.killerId, ...o.assistIds].some((id) => allyIds.has(id) && id !== me.participantId) ||
        (allyIds.has(o.victimId) && o.victimId !== me.participantId)));
    const level = before?.level ?? me.level;
    return {
      t: k.t, x: k.x, y: k.y,
      zone: relativeZone(k.x, k.y, me.teamId),
      enemySide: isEnemySide(k.x, k.y, me.teamId),
      killerId: k.killerId,
      enemies: uniq,
      kind,
      shutdown: k.shutdown ?? 0,
      goldOnHand: before ? before.currentGold : null,
      enemyObjectiveAfter: objAfter ? { kind: objAfter.kind, t: objAfter.t } : null,
      isolated: !allyNear && !allyInFight,
      est: estimateRespawnSec(level, k.t),
    };
  });
  // Calibrate estimated respawn timers against the record's total time dead.
  const estTotal = rawDeaths.reduce((s, d) => s + d.est, 0);
  const calib = estTotal > 0 && me.timeDeadSec > 0 ? Math.max(0.6, Math.min(1.6, me.timeDeadSec / estTotal)) : 1;
  const deaths: DeathInfo[] = rawDeaths.map(({ est, ...d }) => ({ ...d, deadUntil: d.t + est * calib * 1000 }));

  const deadAt = (t: number) => deaths.some((d) => t >= d.t && t <= d.deadUntil);
  const objectives: ObjectiveInfo[] = objectivesRaw.map((o) => ({
    t: o.t,
    kind: o.kind,
    mine: o.teamId === me.teamId,
    participated: o.killerId === me.participantId || o.assistIds.includes(me.participantId),
    deadAtTime: deadAt(o.t),
  }));

  const T15 = 15 * MIN;
  const deathsBefore15 = tl ? deaths.filter((d) => d.t < T15).length : null;
  const soloDeathsBefore15 = tl ? deaths.filter((d) => d.t < T15 && (d.kind === 'solo' || d.kind === 'lane')).length : null;
  const teamKillsBefore15 = tl ? kills.filter((k) => k.t < T15 && allyIds.has(k.killerId) && enemyIds.has(k.victimId)).length : null;
  const takedownsBefore15 = tl
    ? kills.filter((k) => k.t < T15 && enemyIds.has(k.victimId) && (k.killerId === me.participantId || k.assistIds.includes(me.participantId))).length
    : null;

  const timelineSoloKills = tl ? myKills.filter((k) => enemyIds.has(k.victimId) && k.assistIds.filter((id) => allyIds.has(id)).length === 0).length : null;
  const platesTl = tl ? events.filter((e) => e.type === 'PLATE' && e.killerId === me.participantId).length : null;
  const lane = roleLane(me.role);
  const laneTowers = lane
    ? events.filter((e): e is BuildingEvent => e.type === 'BUILDING' && e.kind === 'TOWER' && e.lane === lane)
    : [];

  const kpDen = Math.max(1, teamKills);
  return {
    game, me, opp, role: me.role, allies, enemies, myTeam, enemyTeam, enemyJungler, durMin,
    hasTimeline: !!tl,
    teamKills,
    killParticipation: Math.min(1, (me.kills + me.assists) / kpDen),
    damageShare: teamDamage > 0 ? me.damageToChampions / teamDamage : 0,
    goldShare: teamGold > 0 ? me.gold / teamGold : 0,
    csPerMin: me.cs / durMin,
    goldPerMin: me.gold / durMin,
    damagePerMin: me.damageToChampions / durMin,
    visionPerMin: me.visionScore / durMin,
    kda: (me.kills + me.assists) / Math.max(1, me.deaths),
    csAt10,
    oppCsAt10,
    lane10: snapshot(10),
    laneMid: midMin !== null ? snapshot(midMin) : null,
    csPhases,
    goldAt10: goldAt(me.participantId),
    oppGoldAt10: opp ? goldAt(opp.participantId) : null,
    supportWardsAt: me.role === 'UTILITY' ? firstSupportWard(me.participantId) : null,
    oppSupportWardsAt: me.role === 'UTILITY' && opp ? firstSupportWard(opp.participantId) : null,
    unspent,
    csSeries,
    teamGoldDiff,
    deaths,
    deathsBefore15,
    soloDeathsBefore15,
    myKills,
    soloKills: me.soloKills ?? timelineSoloKills,
    teamKillsBefore15,
    takedownsBefore15,
    firstBlood,
    objectives,
    plates: platesTl !== null && (platesTl > 0 || me.turretPlates === null) ? platesTl : me.turretPlates,
    laneTowers,
    allEvents: events,
    frames,
  };
}

/** Team that a participant id belongs to, or null. */
export function teamOf(m: GameMetrics, pid: number): TeamId | null {
  return m.game.participants.find((p) => p.participantId === pid)?.teamId ?? null;
}

export function participant(m: GameMetrics, pid: number): ParticipantRecord | null {
  return m.game.participants.find((p) => p.participantId === pid) ?? null;
}
