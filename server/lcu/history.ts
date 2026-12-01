import { staticNow, toPatch } from '../static/ddragon.ts';
import { rolePrior } from '../static/roles.ts';
import { estimateRespawnSec } from '../engine/debrief/metrics.ts';
import { ROLES } from '../../shared/types.ts';
import type { LcuReader } from './client.ts';
import type {
  GameRecord, MapLane, ObjectiveKind, ParticipantRecord, Role, TeamId, TeamRecord, TimelineEvent, TimelineFrame, TimelineRecord,
} from '../../shared/types.ts';

/**
 * The player's own match history from the League client (works without a Riot API key).
 * The LCU serves the older match-v4-like shape; this maps it onto GameRecord.
 */

const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : d);
const numOrNull = (v: unknown): number | null => (v === undefined || v === null || !Number.isFinite(Number(v)) ? null : Number(v));
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const teamOf = (v: unknown): TeamId => (num(v) === 200 ? 200 : 100);

const TEAM_POSITION: Record<string, Role> = {
  TOP: 'TOP', JUNGLE: 'JUNGLE', MIDDLE: 'MIDDLE', MID: 'MIDDLE', BOTTOM: 'BOTTOM', BOT: 'BOTTOM', ADC: 'BOTTOM', UTILITY: 'UTILITY', SUPPORT: 'UTILITY',
};

/** Role from lane/role (v4 style). Returns 'BOT_UNKNOWN' for bottom-lane players without a clear duo role. */
function laneRole(lane: unknown, role: unknown): Role | 'BOT_UNKNOWN' | null {
  const l = typeof lane === 'string' ? lane.toUpperCase() : '';
  const r = typeof role === 'string' ? role.toUpperCase() : '';
  if (l === 'TOP') return 'TOP';
  if (l === 'JUNGLE') return 'JUNGLE';
  if (l === 'MIDDLE' || l === 'MID') return 'MIDDLE';
  if (l === 'BOTTOM' || l === 'BOT') {
    if (r === 'DUO_CARRY') return 'BOTTOM';
    if (r === 'DUO_SUPPORT') return 'UTILITY';
    return 'BOT_UNKNOWN';
  }
  return null;
}

/** Assigns roles per team: teamPosition wins, else lane/role, and ambiguous bot duos are split by minions. */
export function deriveRoles(participants: Array<{ teamId: TeamId; teamPosition?: unknown; lane?: unknown; role?: unknown; minions: number }>): Array<Role | null> {
  const out: Array<Role | null> = participants.map(() => null);
  const pending: number[] = [];
  participants.forEach((p, i) => {
    const tp = typeof p.teamPosition === 'string' ? TEAM_POSITION[p.teamPosition.toUpperCase()] : undefined;
    if (tp) { out[i] = tp; return; }
    const lr = laneRole(p.lane, p.role);
    if (lr === 'BOT_UNKNOWN') pending.push(i);
    else out[i] = lr;
  });
  for (const team of [100, 200] as const) {
    const bot = participants.map((p, i) => ({ p, i })).filter(({ p, i }) => p.teamId === team && (pending.includes(i) || out[i] === 'BOTTOM' || out[i] === 'UTILITY'));
    const unresolved = bot.filter(({ i }) => pending.includes(i));
    if (unresolved.length === 0) continue;
    const takenCarry = bot.some(({ i }) => out[i] === 'BOTTOM');
    const takenSupport = bot.some(({ i }) => out[i] === 'UTILITY');
    if (unresolved.length === 1) {
      const i = unresolved[0].i;
      if (takenCarry && !takenSupport) out[i] = 'UTILITY';
      else if (takenSupport && !takenCarry) out[i] = 'BOTTOM';
      continue;
    }
    if (unresolved.length === 2 && !takenCarry && !takenSupport) {
      const [a, b] = unresolved;
      const lo = participants[a.i].minions <= participants[b.i].minions ? a : b;
      const hi = lo === a ? b : a;
      const loM = participants[lo.i].minions;
      const hiM = participants[hi.i].minions;
      // "Far fewer": the support typically has a fraction of the carry's minions.
      if (hiM - loM >= 40 || (hiM > 0 && loM <= hiM * 0.5)) {
        out[lo.i] = 'UTILITY';
        out[hi.i] = 'BOTTOM';
      }
    }
  }
  return out;
}

export interface RoleEvidence {
  participantId: number;
  teamId: TeamId;
  championId: number;
  /** Explicit position, when the payload has one. It outweighs everything else. */
  teamPosition?: unknown;
  lane?: unknown;
  role?: unknown;
  laneCs: number;
  jungleCs: number;
  spells: number[];
}

type Zone = 'TOP' | 'MID' | 'BOT' | 'JUNGLE' | 'BASE';
/** Which lane a map position belongs to (Summoner's Rift, blue base bottom-left). */
export function laneZone(x: number, y: number): Zone {
  if ((x < 3200 && y < 3200) || (x > 11600 && y > 11600)) return 'BASE';
  if ((x < 2600 && y > 4500) || (y > 12300 && x < 10400) || (x < 4600 && y > 10300)) return 'TOP';
  if ((y < 2600 && x > 4500) || (x > 12300 && y < 10400) || (x > 10300 && y < 4600)) return 'BOT';
  if (Math.abs(x - y) < 1700 && x > 3500 && x < 11400) return 'MID';
  return 'JUNGLE';
}

const SMITE = 11;
function defaultPrior(championId: number): Partial<Record<Role, number>> | null {
  try { const c = staticNow().byKey.get(championId); return c ? rolePrior(c.key, c.id) : null; } catch { return null; }
}

/**
 * Works out who played where. The client's match history has no reliable position field (its old lane/role
 * values are often wrong), so this combines where each player stood during the laning phase, Smite, how much
 * they farmed, and where the champion is usually played, then picks the best one-role-each assignment per team.
 */
export function inferRoles(
  players: RoleEvidence[],
  frames: TimelineFrame[] | undefined,
  durationSec: number,
  prior: (championId: number) => Partial<Record<Role, number>> | null = defaultPrior,
): Map<number, Role> {
  const out = new Map<number, Role>();
  const minutes = Math.max(1, durationSec / 60);
  for (const team of [100, 200] as const) {
    const five = players.filter((p) => p.teamId === team);
    if (five.length !== 5) continue;
    const scores = five.map((p) => {
      const seen: Record<Zone, number> = { TOP: 0, MID: 0, BOT: 0, JUNGLE: 0, BASE: 0 };
      let n = 0;
      for (const f of (frames ?? []).slice(2, 13)) {
        const pos = f.p[p.participantId];
        if (!pos || (pos.x === 0 && pos.y === 0)) continue;
        const z = laneZone(pos.x, pos.y);
        if (z === 'BASE') continue;
        seen[z]++; n++;
      }
      const fr = (z: Zone) => (n ? seen[z] / n : 0);
      const pr = prior(p.championId) ?? {};
      const smite = p.spells.includes(SMITE);
      const csMin = p.laneCs / minutes;
      const jungleShare = p.jungleCs / Math.max(1, p.laneCs + p.jungleCs);
      const lane = typeof p.lane === 'string' ? p.lane.toUpperCase() : '';
      const duo = typeof p.role === 'string' ? p.role.toUpperCase() : '';
      const hint = (on: boolean) => (on ? 0.6 : 0);
      const fixed = typeof p.teamPosition === 'string' ? TEAM_POSITION[p.teamPosition.toUpperCase()] : undefined;
      const pin = (r: Role) => (fixed === r ? 20 : 0);
      const base = {
        TOP: 4 * fr('TOP') + 1.2 * (pr.TOP ?? 0) + hint(lane === 'TOP'),
        JUNGLE: 3.2 * fr('JUNGLE') + (smite ? 5 : -2) + 3 * jungleShare + 1.2 * (pr.JUNGLE ?? 0) + hint(lane === 'JUNGLE'),
        MIDDLE: 4 * fr('MID') + 1.2 * (pr.MIDDLE ?? 0) + hint(lane === 'MIDDLE' || lane === 'MID'),
        BOTTOM: 4 * fr('BOT') + 1.2 * (pr.BOTTOM ?? 0) + (csMin >= 3.5 ? 1.5 : csMin < 2 ? -3 : 0) + hint(lane === 'BOTTOM') + hint(duo.includes('CARRY')),
        UTILITY: 3.6 * fr('BOT') + 1.2 * (pr.UTILITY ?? 0) + (csMin < 2 ? 3 : csMin < 3.5 ? 0 : -3) - (smite ? 3 : 0) + hint(lane === 'BOTTOM') + hint(duo.includes('SUPPORT')),
      } as Record<Role, number>;
      for (const r of ROLES) base[r] += pin(r);
      return base;
    });
    let best: Role[] = []; let bestScore = -Infinity;
    const used = new Set<Role>(); const pick: Role[] = [];
    const walk = (i: number, total: number) => {
      if (i === 5) { if (total > bestScore) { bestScore = total; best = [...pick]; } return; }
      for (const r of ROLES) {
        if (used.has(r)) continue;
        used.add(r); pick.push(r);
        walk(i + 1, total + scores[i][r]);
        pick.pop(); used.delete(r);
      }
    };
    walk(0, 0);
    five.forEach((p, i) => out.set(p.participantId, best[i]));
  }
  return out;
}

const MONSTER: Record<string, ObjectiveKind> = {
  DRAGON: 'DRAGON', BARON_NASHOR: 'BARON', RIFTHERALD: 'HERALD', HORDE: 'GRUBS', ATAKHAN: 'ATAKHAN',
};
const LANE: Record<string, MapLane> = { TOP_LANE: 'TOP', MID_LANE: 'MID', BOT_LANE: 'BOT' };
const TIER: Record<string, 'OUTER' | 'INNER' | 'BASE' | 'NEXUS'> = {
  OUTER_TURRET: 'OUTER', INNER_TURRET: 'INNER', BASE_TURRET: 'BASE', NEXUS_TURRET: 'NEXUS',
};

function normalizeTimeline(timeline: any, teamByPid: Map<number, TeamId>): TimelineRecord | undefined {
  const rawFrames = arr(timeline?.frames);
  if (rawFrames.length === 0) return undefined;
  const frames: TimelineFrame[] = [];
  const events: TimelineEvent[] = [];
  const otherTeam = (t: TeamId): TeamId => (t === 100 ? 200 : 100);

  for (const f of rawFrames) {
    if (!f || typeof f !== 'object') continue;
    const p: TimelineFrame['p'] = {};
    const pf = f.participantFrames && typeof f.participantFrames === 'object' ? f.participantFrames : {};
    for (const [key, v] of Object.entries<any>(pf)) {
      const pid = num(v?.participantId, num(key));
      if (pid <= 0) continue;
      p[pid] = {
        gold: num(v?.totalGold),
        currentGold: num(v?.currentGold),
        xp: num(v?.xp),
        level: num(v?.level),
        cs: num(v?.minionsKilled) + num(v?.jungleMinionsKilled),
        jungleCs: num(v?.jungleMinionsKilled),
        x: num(v?.position?.x),
        y: num(v?.position?.y),
      };
    }
    frames.push({ t: num(f.timestamp), p });

    for (const e of arr(f.events)) {
      if (!e || typeof e !== 'object') continue;
      const t = num(e.timestamp);
      const assistIds = arr(e.assistingParticipantIds).map((x) => num(x)).filter((x) => x > 0);
      switch (e.type) {
        case 'CHAMPION_KILL':
          events.push({
            type: 'KILL', t, killerId: num(e.killerId), victimId: num(e.victimId), assistIds,
            x: num(e.position?.x), y: num(e.position?.y), bounty: num(e.bounty), shutdown: num(e.shutdownBounty),
          });
          break;
        case 'ELITE_MONSTER_KILL': {
          const type = typeof e.monsterType === 'string' ? e.monsterType.toUpperCase() : '';
          let kind = MONSTER[type];
          if (!kind) break;
          const sub = typeof e.monsterSubType === 'string' ? e.monsterSubType : undefined;
          if (kind === 'DRAGON' && sub === 'ELDER_DRAGON') kind = 'ELDER';
          const killerId = num(e.killerId);
          const teamRaw = num(e.killerTeamId);
          const teamId: TeamId | undefined = teamRaw === 100 || teamRaw === 200 ? teamRaw : teamByPid.get(killerId);
          if (!teamId) break;
          events.push({ type: 'OBJECTIVE', t, teamId, killerId, assistIds, kind, ...(sub ? { subType: sub } : {}) });
          break;
        }
        case 'BUILDING_KILL': {
          const buildingType = typeof e.buildingType === 'string' ? e.buildingType : '';
          const kindB = buildingType === 'TOWER_BUILDING' ? 'TOWER' : buildingType === 'INHIBITOR_BUILDING' ? 'INHIBITOR' : null;
          const lane = LANE[typeof e.laneType === 'string' ? e.laneType : ''];
          if (!kindB || !lane) break;
          const killerId = num(e.killerId);
          const teamRaw = num(e.teamId);
          const killerTeam = teamByPid.get(killerId);
          const teamId: TeamId | undefined = teamRaw === 100 || teamRaw === 200 ? teamRaw : killerTeam ? otherTeam(killerTeam) : undefined;
          if (!teamId) break;
          const tier = TIER[typeof e.towerType === 'string' ? e.towerType : ''];
          events.push({ type: 'BUILDING', t, teamId, killerId, assistIds, kind: kindB, lane, ...(kindB === 'TOWER' && tier ? { tier } : {}) });
          break;
        }
        case 'WARD_PLACED': {
          const creatorId = num(e.creatorId);
          if (creatorId > 0) events.push({ type: 'WARD_PLACED', t, creatorId, wardType: String(e.wardType ?? 'UNDEFINED') });
          break;
        }
        case 'WARD_KILL': {
          const killerId = num(e.killerId);
          if (killerId > 0) events.push({ type: 'WARD_KILL', t, killerId, wardType: String(e.wardType ?? 'UNDEFINED') });
          break;
        }
        case 'ITEM_PURCHASED':
        case 'ITEM_SOLD':
        case 'ITEM_UNDO': {
          const participantId = num(e.participantId);
          const itemId = e.type === 'ITEM_UNDO' ? num(e.beforeId) || num(e.afterId) : num(e.itemId);
          if (participantId <= 0 || itemId <= 0) break;
          const action = e.type === 'ITEM_PURCHASED' ? 'BUY' : e.type === 'ITEM_SOLD' ? 'SELL' : 'UNDO';
          events.push({ type: 'ITEM', t, participantId, itemId, action });
          break;
        }
        case 'LEVEL_UP': {
          const participantId = num(e.participantId);
          const level = num(e.level);
          if (participantId > 0 && level > 0) events.push({ type: 'LEVEL', t, participantId, level });
          break;
        }
        default:
          break; // SKILL_LEVEL_UP, BUILDING plates (not in this shape), etc.
      }
    }
  }
  events.sort((a, b) => a.t - b.t);
  return { frames, events };
}

/** Pure: one LCU game (+ optional timeline) → GameRecord. */
export function normalizeLcuGame(game: any, timeline: any | null, championIdToName: (key: number) => string): GameRecord {
  const g = game && typeof game === 'object' ? game : {};
  const identities = new Map<number, any>();
  for (const id of arr(g.participantIdentities)) identities.set(num(id?.participantId), id?.player ?? {});

  let durationSec = num(g.gameDuration);
  if (durationSec > 36_000) durationSec = Math.round(durationSec / 1000); // defensive: ms instead of s

  const raw = arr(g.participants).filter((p) => p && typeof p === 'object');
  const roles = deriveRoles(raw.map((p) => ({
    teamId: teamOf(p.teamId),
    teamPosition: p.teamPosition ?? p.stats?.teamPosition ?? p.timeline?.teamPosition,
    lane: p.timeline?.lane,
    role: p.timeline?.role,
    minions: num(p.stats?.totalMinionsKilled),
  })));

  const nameOf = (key: number): string => {
    try { return championIdToName(key) || ''; } catch { return ''; }
  };

  const participants: ParticipantRecord[] = raw.map((p, i) => {
    const s = p.stats ?? {};
    const participantId = num(p.participantId, i + 1);
    const player = identities.get(participantId) ?? {};
    const championId = num(p.championId);
    const laneCs = num(s.totalMinionsKilled);
    const jungleCs = num(s.neutralMinionsKilled);
    const keystone = num(s.perk0);
    return {
      participantId,
      puuid: typeof player.puuid === 'string' ? player.puuid : '',
      name: typeof player.gameName === 'string' && player.gameName ? player.gameName : typeof player.summonerName === 'string' ? player.summonerName : '',
      teamId: teamOf(p.teamId),
      championId,
      championName: nameOf(championId),
      role: roles[i],
      win: s.win === true,
      kills: num(s.kills),
      deaths: num(s.deaths),
      assists: num(s.assists),
      level: num(s.champLevel),
      cs: laneCs + jungleCs,
      laneCs,
      jungleCs,
      gold: num(s.goldEarned),
      damageToChampions: num(s.totalDamageDealtToChampions),
      damageTaken: num(s.totalDamageTaken),
      damageToObjectives: num(s.damageDealtToObjectives),
      damageToTurrets: num(s.damageDealtToTurrets),
      visionScore: num(s.visionScore),
      wardsPlaced: num(s.wardsPlaced),
      wardsKilled: num(s.wardsKilled),
      controlWardsBought: num(s.visionWardsBoughtInGame),
      timeDeadSec: num(s.totalTimeSpentDead),
      ccTimeSec: num(s.timeCCingOthers),
      healShieldOnAllies: num(s.totalHealsOnTeammates) + num(s.totalDamageShieldedOnTeammates),
      items: [0, 1, 2, 3, 4, 5, 6].map((k) => num(s[`item${k}`])),
      summonerSpells: [num(p.spell1Id), num(p.spell2Id)],
      keystone: keystone > 0 ? keystone : null,
      firstBlood: s.firstBloodKill === true || s.firstBloodAssist === true,
      turretTakedowns: num(s.turretTakedowns, num(s.turretKills)),
      soloKills: null,
      turretPlates: null,
      csAt10: null,
      enemyJungleCs: numOrNull(s.neutralMinionsKilledEnemyJungle),
      largestMultiKill: num(s.largestMultiKill),
    };
  }).sort((a, b) => a.participantId - b.participantId);

  const teams: TeamRecord[] = arr(g.teams).filter((t) => t && typeof t === 'object').map((t) => {
    const teamId = teamOf(t.teamId);
    const win = typeof t.win === 'string' ? t.win.toLowerCase() === 'win' : t.win === true;
    return {
      teamId,
      win,
      kills: participants.filter((p) => p.teamId === teamId).reduce((sum, p) => sum + p.kills, 0),
      towers: num(t.towerKills),
      inhibitors: num(t.inhibitorKills),
      dragons: num(t.dragonKills),
      barons: num(t.baronKills),
      heralds: num(t.riftHeraldKills),
      grubs: num(t.hordeKills),
      bans: arr(t.bans).map((b) => num(typeof b === 'object' && b !== null ? b.championId : b)).filter((id) => id > 0),
    };
  });
  // Older payloads sometimes omit team win: fall back to the participants'.
  for (const t of teams) {
    if (!t.win && participants.some((p) => p.teamId === t.teamId && p.win)) t.win = true;
  }

  const platform = typeof g.platformId === 'string' && g.platformId ? g.platformId.toUpperCase() : 'UNKNOWN';
  const teamByPid = new Map<number, TeamId>(participants.map((p) => [p.participantId, p.teamId]));
  const tl = timeline ? normalizeTimeline(timeline, teamByPid) : undefined;

  // Positions: an explicit teamPosition wins; everything else is inferred (see inferRoles).
  {
    const byPid = new Map(raw.map((p, i) => [num(p.participantId, i + 1), p]));
    const inferred = inferRoles(participants.map((p) => ({
      participantId: p.participantId, teamId: p.teamId, championId: p.championId,
      teamPosition: byPid.get(p.participantId)?.teamPosition ?? byPid.get(p.participantId)?.stats?.teamPosition,
      lane: byPid.get(p.participantId)?.timeline?.lane, role: byPid.get(p.participantId)?.timeline?.role,
      laneCs: p.laneCs, jungleCs: p.jungleCs, spells: p.summonerSpells,
    })), tl?.frames, durationSec);
    for (const p of participants) p.role = inferred.get(p.participantId) ?? p.role;
  }
  // Fields the client's history does not report but the timeline lets us work out.
  const at10 = tl?.frames[10];
  for (const p of participants) {
    const f = at10?.p[p.participantId];
    if (f) p.csAt10 = p.role === 'JUNGLE' ? f.cs : f.cs - f.jungleCs;
    if (!p.timeDeadSec && p.deaths > 0) {
      const deaths = (tl?.events ?? []).filter((e) => e.type === 'KILL' && e.victimId === p.participantId);
      p.timeDeadSec = deaths.length
        ? Math.round(deaths.reduce((sum, e) => sum + estimateRespawnSec(tl!.frames[Math.floor(e.t / 60_000)]?.p[p.participantId]?.level ?? Math.ceil(p.level / 2), e.t), 0))
        : Math.round(p.deaths * estimateRespawnSec(Math.ceil(p.level / 2), (durationSec * 1000) / 2));
    }
  }
  const earlySurrender = raw.some((p) => p.stats?.gameEndedInEarlySurrender === true);

  const record: GameRecord = {
    id: `${platform}_${num(g.gameId)}`,
    source: 'lcu',
    patch: typeof g.gameVersion === 'string' ? toPatch(g.gameVersion) : '',
    queueId: num(g.queueId),
    startedAt: num(g.gameCreation),
    durationSec,
    remake: durationSec < 300 || earlySurrender,
    participants,
    teams,
  };
  if (tl) record.timeline = tl;
  return record;
}

function defaultChampionName(key: number): string {
  try {
    return staticNow().byKey.get(key)?.id ?? '';
  } catch {
    return '';
  }
}

/**
 * Fetches the player's last `count` games with details and timelines.
 * Games whose details fail are skipped; a failed timeline yields a record without one.
 */
export async function fetchLcuGames(
  client: LcuReader,
  puuid: string,
  count: number,
  championIdToName: (key: number) => string = defaultChampionName,
): Promise<GameRecord[]> {
  const n = Math.max(1, Math.min(100, Math.floor(count) || 20));
  const list = await client.get<any>(`/lol-match-history/v1/products/lol/${encodeURIComponent(puuid)}/matches?begIndex=0&endIndex=${n}`);
  const ids = arr(list?.games?.games).map((x) => num(x?.gameId)).filter((id) => id > 0).slice(0, n);
  const out: GameRecord[] = [];
  for (const gameId of ids) {
    let game: any;
    try {
      game = await client.get<any>(`/lol-match-history/v1/games/${gameId}`);
    } catch {
      continue;
    }
    if (!game || typeof game !== 'object') continue;
    let timeline: any = null;
    try {
      timeline = await client.get<any>(`/lol-match-history/v1/game-timelines/${gameId}`);
    } catch {
      timeline = null;
    }
    out.push(normalizeLcuGame(game, timeline, championIdToName));
  }
  return out;
}
