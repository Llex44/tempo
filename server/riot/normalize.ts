import { ROLES } from '../../shared/types.ts';
import type {
  GameRecord, MapLane, ObjectiveKind, ParticipantRecord, Role, TeamId, TeamRecord, TimelineEvent, TimelineFrame, TimelineRecord,
} from '../../shared/types.ts';
import { toPatch } from '../static/ddragon.ts';

/**
 * match-v5 MatchDto (+ optional TimelineDto) → GameRecord. Defensive: every field may be missing.
 */

const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const numOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d);
const teamOf = (v: unknown): TeamId | null => (v === 100 || v === 200 ? v : null);
const idList = (v: unknown): number[] => (Array.isArray(v) ? v.filter((x) => typeof x === 'number' && x > 0) : []);

function toRole(v: unknown): Role | null {
  return typeof v === 'string' && (ROLES as readonly string[]).includes(v) ? (v as Role) : null;
}

/**
 * Duration in seconds. Before patch 11.20 gameDuration was in ms (and gameEndTimestamp was absent). No game
 * lasts 20 000 s (5.5 h), while any legacy ms value above a few seconds exceeds it, so the size decides.
 */
function durationSec(info: any): number {
  const raw = num(info?.gameDuration);
  if (raw > 20_000) return Math.round(raw / 1000);
  if (raw === 0 && num(info?.gameEndTimestamp) > 0 && num(info?.gameStartTimestamp) > 0) {
    return Math.round((info.gameEndTimestamp - info.gameStartTimestamp) / 1000);
  }
  return Math.round(raw);
}

function participant(p: any, timeline: TimelineRecord | undefined): ParticipantRecord {
  const ch = p?.challenges && typeof p.challenges === 'object' ? p.challenges : null;
  const role = toRole(p?.teamPosition) ?? toRole(p?.individualPosition);
  const laneCs = num(p?.totalMinionsKilled);
  const jungleCs = num(p?.neutralMinionsKilled);
  const participantId = num(p?.participantId);

  let csAt10: number | null = null;
  if (ch && typeof ch.laneMinionsFirst10Minutes === 'number') {
    csAt10 = ch.laneMinionsFirst10Minutes + (role === 'JUNGLE' ? num(ch.jungleCsBefore10Minutes) : 0);
  } else if (timeline && timeline.frames.length > 10) {
    const f = timeline.frames[10].p[participantId];
    if (f) csAt10 = f.cs + f.jungleCs;
  }

  const items: number[] = [];
  for (let i = 0; i <= 6; i++) {
    const it = num(p?.[`item${i}`]);
    if (it > 0) items.push(it);
  }

  const keystone = numOrNull(p?.perks?.styles?.[0]?.selections?.[0]?.perk);

  return {
    participantId,
    puuid: str(p?.puuid),
    name: str(p?.riotIdGameName) || str(p?.summonerName),
    teamId: teamOf(p?.teamId) ?? (participantId > 5 ? 200 : 100),
    championId: num(p?.championId),
    championName: str(p?.championName),
    role,
    win: p?.win === true,
    kills: num(p?.kills),
    deaths: num(p?.deaths),
    assists: num(p?.assists),
    level: num(p?.champLevel),
    cs: laneCs + jungleCs,
    laneCs,
    jungleCs,
    gold: num(p?.goldEarned),
    damageToChampions: num(p?.totalDamageDealtToChampions),
    damageTaken: num(p?.totalDamageTaken),
    damageToObjectives: num(p?.damageDealtToObjectives),
    damageToTurrets: num(p?.damageDealtToTurrets, num(p?.damageDealtToBuildings)),
    visionScore: num(p?.visionScore),
    wardsPlaced: num(p?.wardsPlaced),
    wardsKilled: num(p?.wardsKilled),
    controlWardsBought: num(p?.visionWardsBoughtInGame),
    timeDeadSec: num(p?.totalTimeSpentDead),
    ccTimeSec: num(p?.timeCCingOthers),
    healShieldOnAllies: num(p?.totalHealsOnTeammates) + num(p?.totalDamageShieldedOnTeammates),
    items,
    summonerSpells: [num(p?.summoner1Id), num(p?.summoner2Id)].filter((s) => s > 0),
    keystone: keystone && keystone > 0 ? keystone : null,
    firstBlood: p?.firstBloodKill === true || p?.firstBloodAssist === true,
    turretTakedowns: num(p?.turretTakedowns, num(ch?.turretTakedowns)),
    soloKills: ch ? numOrNull(ch.soloKills) : null,
    turretPlates: ch ? numOrNull(ch.turretPlatesTaken) : null,
    csAt10,
    enemyJungleCs: numOrNull(p?.totalEnemyJungleMinionsKilled),
    largestMultiKill: num(p?.largestMultiKill),
  };
}

function team(t: any, participants: ParticipantRecord[]): TeamRecord | null {
  const teamId = teamOf(t?.teamId);
  if (!teamId) return null;
  const o = t?.objectives ?? {};
  const members = participants.filter((p) => p.teamId === teamId);
  const bans = Array.isArray(t?.bans) ? t.bans.map((b: any) => num(b?.championId, -1)).filter((id: number) => id > 0) : [];
  return {
    teamId,
    win: t?.win === true,
    kills: numOrNull(o.champion?.kills) ?? members.reduce((s, p) => s + p.kills, 0),
    towers: num(o.tower?.kills),
    inhibitors: num(o.inhibitor?.kills),
    dragons: num(o.dragon?.kills),
    barons: num(o.baron?.kills),
    heralds: num(o.riftHerald?.kills),
    grubs: num(o.horde?.kills),
    bans,
  };
}

const LANES: Record<string, MapLane> = { TOP_LANE: 'TOP', MID_LANE: 'MID', BOT_LANE: 'BOT' };
const TIERS: Record<string, 'OUTER' | 'INNER' | 'BASE' | 'NEXUS'> = {
  OUTER_TURRET: 'OUTER', INNER_TURRET: 'INNER', BASE_TURRET: 'BASE', NEXUS_TURRET: 'NEXUS',
};

function objectiveKind(e: any): ObjectiveKind | null {
  switch (e?.monsterType) {
    case 'DRAGON': return e?.monsterSubType === 'ELDER_DRAGON' ? 'ELDER' : 'DRAGON';
    case 'BARON_NASHOR': return 'BARON';
    case 'RIFTHERALD': return 'HERALD';
    case 'HORDE': return 'GRUBS';
    case 'ATAKHAN': return 'ATAKHAN';
    default: return null;
  }
}

/** Team of a participant id (1–5 blue, 6–10 red) — fallback when an event lacks a team. */
const teamOfParticipant = (id: number): TeamId | null => (id >= 1 && id <= 5 ? 100 : id >= 6 && id <= 10 ? 200 : null);

function event(e: any): TimelineEvent | null {
  const t = num(e?.timestamp);
  switch (e?.type) {
    case 'CHAMPION_KILL':
      return {
        type: 'KILL', t, killerId: num(e.killerId), victimId: num(e.victimId), assistIds: idList(e.assistingParticipantIds),
        x: num(e.position?.x), y: num(e.position?.y), bounty: num(e.bounty), shutdown: num(e.shutdownBounty),
      };
    case 'ELITE_MONSTER_KILL': {
      const kind = objectiveKind(e);
      const teamId = teamOf(e.killerTeamId) ?? teamOfParticipant(num(e.killerId));
      if (!kind || !teamId) return null;
      const ev: TimelineEvent = { type: 'OBJECTIVE', t, teamId, killerId: num(e.killerId), assistIds: idList(e.assistingParticipantIds), kind };
      if (typeof e.monsterSubType === 'string' && e.monsterSubType) ev.subType = e.monsterSubType;
      return ev;
    }
    case 'BUILDING_KILL': {
      const teamId = teamOf(e.teamId);
      const lane = LANES[e.laneType];
      if (!teamId || !lane) return null;
      const base = { type: 'BUILDING' as const, t, teamId, killerId: num(e.killerId), assistIds: idList(e.assistingParticipantIds), lane };
      if (e.buildingType === 'INHIBITOR_BUILDING') return { ...base, kind: 'INHIBITOR' };
      if (e.buildingType === 'TOWER_BUILDING' || TIERS[e.towerType]) {
        const tier = TIERS[e.towerType];
        return tier ? { ...base, kind: 'TOWER', tier } : { ...base, kind: 'TOWER' };
      }
      return null;
    }
    case 'TURRET_PLATE_DESTROYED': {
      // As with BUILDING_KILL, teamId is the team that owns (lost) the plate.
      const teamId = teamOf(e.teamId);
      const lane = LANES[e.laneType];
      if (!teamId || !lane) return null;
      return { type: 'PLATE', t, teamId, killerId: num(e.killerId), lane };
    }
    case 'WARD_PLACED':
      if (!e.wardType || e.wardType === 'UNDEFINED') return null;
      return { type: 'WARD_PLACED', t, creatorId: num(e.creatorId), wardType: str(e.wardType) };
    case 'WARD_KILL':
      return { type: 'WARD_KILL', t, killerId: num(e.killerId), wardType: str(e.wardType) };
    case 'ITEM_PURCHASED':
      return { type: 'ITEM', t, participantId: num(e.participantId), itemId: num(e.itemId), action: 'BUY' };
    case 'ITEM_SOLD':
      return { type: 'ITEM', t, participantId: num(e.participantId), itemId: num(e.itemId), action: 'SELL' };
    case 'ITEM_UNDO': {
      // beforeId is the item the undone action concerned (purchase undo); afterId is set when a sale is undone.
      const itemId = num(e.beforeId) || num(e.afterId) || num(e.itemId);
      return { type: 'ITEM', t, participantId: num(e.participantId), itemId, action: 'UNDO' };
    }
    case 'LEVEL_UP':
      return { type: 'LEVEL', t, participantId: num(e.participantId), level: num(e.level) };
    default:
      return null;
  }
}

export function normalizeTimeline(timeline: any): TimelineRecord | undefined {
  const rawFrames = timeline?.info?.frames;
  if (!Array.isArray(rawFrames)) return undefined;
  const frames: TimelineFrame[] = [];
  const events: TimelineEvent[] = [];
  for (const f of rawFrames) {
    const p: TimelineFrame['p'] = {};
    const pf = f?.participantFrames ?? {};
    for (const [key, v] of Object.entries<any>(pf)) {
      const id = num(v?.participantId, Number(key));
      if (!id) continue;
      p[id] = {
        gold: num(v?.totalGold), currentGold: num(v?.currentGold), xp: num(v?.xp), level: num(v?.level),
        cs: num(v?.minionsKilled), jungleCs: num(v?.jungleMinionsKilled), x: num(v?.position?.x), y: num(v?.position?.y),
      };
    }
    frames.push({ t: num(f?.timestamp), p });
    if (Array.isArray(f?.events)) {
      for (const e of f.events) {
        const ev = event(e);
        if (ev) events.push(ev);
      }
    }
  }
  events.sort((a, b) => a.t - b.t); // stable
  return { frames, events };
}

export function normalizeMatch(match: any, timeline?: any): GameRecord {
  const info = match?.info ?? {};
  const id = str(match?.metadata?.matchId) || `${str(info.platformId)}_${num(info.gameId)}`;
  const tl = timeline ? normalizeTimeline(timeline) : undefined;
  const rawParticipants: any[] = Array.isArray(info.participants) ? info.participants : [];
  const participants = rawParticipants.map((p) => participant(p, tl)).sort((a, b) => a.participantId - b.participantId);
  const teams = (Array.isArray(info.teams) ? info.teams : []).map((t: any) => team(t, participants)).filter((t: TeamRecord | null): t is TeamRecord => !!t);
  const dur = durationSec(info);
  const earlySurrender = rawParticipants.some((p) => p?.gameEndedInEarlySurrender === true);

  const game: GameRecord = {
    id,
    source: 'riot',
    patch: toPatch(str(info.gameVersion)),
    queueId: num(info.queueId),
    startedAt: num(info.gameStartTimestamp, num(info.gameCreation)),
    durationSec: dur,
    remake: earlySurrender || dur < 300,
    participants,
    teams,
  };
  if (tl) game.timeline = tl;
  return game;
}
