/**
 * Test-only builder for GameRecords with timelines. Participants 1..5 are blue (team 100) in role
 * order TOP, JUNGLE, MIDDLE, BOTTOM, UTILITY; 6..10 are red in the same order. The subject is the
 * blue player in `role` (default MIDDLE) with puuid SUBJECT. Kills, deaths and assists are derived
 * from KILL events unless overridden.
 */
import type {
  ChampionProfile, GameRecord, ParticipantRecord, Role, TeamRecord, TimelineEvent, TimelineFrame,
} from '../../../shared/types.ts';
import { ROLES } from '../../../shared/types.ts';
import { defaultBenchmarks } from './benchmarks.ts';
import type { DebriefContext } from './index.ts';

export const SUBJECT = 'subject-puuid';
export const MIN = 60_000;

export function pidFor(role: Role, team: 'blue' | 'red' = 'blue'): number {
  return ROLES.indexOf(role) + 1 + (team === 'red' ? 5 : 0);
}

const LANE_POS: Record<Role, { blue: [number, number]; red: [number, number] }> = {
  TOP: { blue: [1500, 9000], red: [5500, 13500] },
  JUNGLE: { blue: [3800, 7000], red: [11000, 8000] },
  MIDDLE: { blue: [6500, 6500], red: [8300, 8300] },
  BOTTOM: { blue: [9000, 1500], red: [13400, 5500] },
  UTILITY: { blue: [9300, 1700], red: [13300, 5800] },
};

/** Useful map points. */
export const POS = {
  blueMid: [6800, 6800] as [number, number],
  redJungle: [11000, 7500] as [number, number],
  redJungleTop: [7500, 11500] as [number, number],
  river: [9800, 4400] as [number, number],
  baronPit: [5000, 10400] as [number, number],
};

export interface BuildOpts {
  role?: Role;
  durationMin?: number;
  timeline?: boolean;
  /** Blue team wins (default true). */
  win?: boolean;
  remake?: boolean;
  noRoles?: boolean;
  source?: GameRecord['source'];
  /** CS per minute per participant id. */
  csRate?: Record<number, number>;
  /** Gold per minute per participant id. */
  goldRate?: Record<number, number>;
  events?: TimelineEvent[];
  participants?: Record<number, Partial<ParticipantRecord>>;
  frameHook?: (min: number, frame: TimelineFrame) => void;
  teams?: Partial<Record<100 | 200, Partial<TeamRecord>>>;
  id?: string;
  startedAt?: number;
}

export function kill(tMin: number, killerId: number, victimId: number, assistIds: number[] = [], pos: [number, number] = POS.blueMid, extra: { shutdown?: number } = {}): TimelineEvent {
  return { type: 'KILL', t: Math.round(tMin * MIN), killerId, victimId, assistIds, x: pos[0], y: pos[1], bounty: 300, shutdown: extra.shutdown ?? 0 };
}

export function objective(tMin: number, teamId: 100 | 200, kind: 'DRAGON' | 'BARON' | 'HERALD' | 'GRUBS' | 'ELDER', killerId: number, assistIds: number[] = []): TimelineEvent {
  return { type: 'OBJECTIVE', t: Math.round(tMin * MIN), teamId, killerId, assistIds, kind };
}

export function tower(tMin: number, lostBy: 100 | 200, lane: 'TOP' | 'MID' | 'BOT', killerId: number, assistIds: number[] = []): TimelineEvent {
  return { type: 'BUILDING', t: Math.round(tMin * MIN), teamId: lostBy, killerId, assistIds, kind: 'TOWER', lane, tier: 'OUTER' };
}

export function buildGame(o: BuildOpts = {}): GameRecord {
  const role = o.role ?? 'MIDDLE';
  const dur = o.durationMin ?? 30;
  const win = o.win ?? true;
  const events = [...(o.events ?? [])].sort((a, b) => a.t - b.t);
  const participants: ParticipantRecord[] = [];
  for (let pid = 1; pid <= 10; pid++) {
    const r = ROLES[(pid - 1) % 5];
    const teamId = pid <= 5 ? 100 : 200;
    const b = defaultBenchmarks(r).metrics;
    const csRate = o.csRate?.[pid] ?? b.csPerMin.mean;
    const goldRate = o.goldRate?.[pid] ?? b.goldPerMin.mean;
    const kills = events.filter((e) => e.type === 'KILL' && e.killerId === pid).length;
    const deaths = events.filter((e) => e.type === 'KILL' && e.victimId === pid).length;
    const assists = events.filter((e) => e.type === 'KILL' && e.assistIds.includes(pid)).length;
    participants.push({
      participantId: pid,
      puuid: pid === pidFor(role) ? SUBJECT : `p${pid}`,
      name: `Player${pid}`,
      teamId,
      championId: 100 + pid,
      championName: `Champ${pid}`,
      role: o.noRoles ? null : r,
      win: teamId === 100 ? win : !win,
      kills, deaths, assists,
      level: 16,
      cs: Math.round(csRate * dur),
      laneCs: r === 'JUNGLE' ? 20 : Math.round(csRate * dur),
      jungleCs: r === 'JUNGLE' ? Math.round(csRate * dur) - 20 : 0,
      gold: Math.round(500 + goldRate * dur),
      damageToChampions: Math.round(b.damagePerMin.mean * dur),
      damageTaken: 20000,
      damageToObjectives: 5000,
      damageToTurrets: 2000,
      visionScore: Math.round(b.visionPerMin.mean * dur),
      wardsPlaced: 10,
      wardsKilled: Math.round(b.wardsKilled.mean),
      controlWardsBought: Math.round(b.controlWards.mean),
      timeDeadSec: deaths * 30,
      ccTimeSec: 20,
      healShieldOnAllies: 1000,
      items: [],
      summonerSpells: [4, 14],
      keystone: null,
      firstBlood: false,
      turretTakedowns: 2,
      soloKills: null,
      turretPlates: null,
      csAt10: null,
      enemyJungleCs: null,
      largestMultiKill: kills > 0 ? 1 : 0,
      ...(o.participants?.[pid] ?? {}),
    });
  }
  const teams: TeamRecord[] = ([100, 200] as const).map((teamId) => ({
    teamId,
    win: teamId === 100 ? win : !win,
    kills: participants.filter((p) => p.teamId === teamId).reduce((s, p) => s + p.kills, 0),
    towers: 5, inhibitors: 1, dragons: 2, barons: 1, heralds: 1, grubs: 3, bans: [],
    ...(o.teams?.[teamId] ?? {}),
  }));

  let timeline: GameRecord['timeline'];
  if (o.timeline !== false) {
    const frames: TimelineFrame[] = [];
    for (let m = 0; m <= Math.floor(dur); m++) {
      const p: TimelineFrame['p'] = {};
      for (const part of participants) {
        const r = ROLES[(part.participantId - 1) % 5];
        const b = defaultBenchmarks(r).metrics;
        const csRate = o.csRate?.[part.participantId] ?? b.csPerMin.mean;
        const goldRate = o.goldRate?.[part.participantId] ?? b.goldPerMin.mean;
        const [x, y] = LANE_POS[r][part.teamId === 100 ? 'blue' : 'red'];
        p[part.participantId] = {
          gold: Math.round(500 + goldRate * m), currentGold: 300, xp: 450 * m, level: Math.min(18, 1 + Math.floor(m / 1.7)),
          cs: Math.round(csRate * m), jungleCs: r === 'JUNGLE' ? Math.round(csRate * m) : 0, x, y,
        };
      }
      const f: TimelineFrame = { t: m * MIN, p };
      o.frameHook?.(m, f);
      frames.push(f);
    }
    timeline = { frames, events };
  }

  return {
    id: o.id ?? 'NA1_1',
    source: o.source ?? 'riot',
    patch: '16.23',
    queueId: 420,
    startedAt: o.startedAt ?? 1_700_000_000_000,
    durationSec: Math.round(dur * 60),
    remake: o.remake ?? false,
    participants,
    teams,
    timeline,
  };
}

export function makeCtx(over: Partial<DebriefContext> = {}): DebriefContext {
  return {
    benchmarks: null,
    goals: [],
    championName: (k) => `Champ${k - 100}`,
    itemName: (id) => `Item${id}`,
    isCompletedItem: (id) => id >= 3000,
    profile: () => null,
    ...over,
  };
}

export function fakeProfile(counterTip: string): ChampionProfile {
  return {
    id: 'Fake', roles: ['MIDDLE'], archetypes: ['BURST_MAGE'], damageType: 'AP', range: 'MEDIUM',
    power: { early: 3, mid: 3, late: 3 },
    traits: { burst: 2, dps: 1, poke: 1, waveclear: 2, mobility: 1, hardCC: 1, engage: 1, peel: 1, tankiness: 0, sustain: 0, splitpush: 0, allIn: 1, roam: 1, antiTank: 0, objective: 0 },
    spikes: [], playstyle: '', strengths: [], weaknesses: [],
    laning: { goal: '', tradePattern: '' }, keyAbilities: [], tips: ['Play safe.'], counterTips: [counterTip],
    teamfight: '', vulnerableTo: [], reviewedPatch: '16.23',
  };
}

/** Every user-facing string in a value, for wording checks. */
export function allStrings(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => allStrings(x, out));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => allStrings(x, out));
  return out;
}
