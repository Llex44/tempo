import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveRoles, fetchLcuGames, normalizeLcuGame } from './history.ts';

const NAMES: Record<number, string> = { 1: 'Annie', 22: 'Ashe', 64: 'LeeSin', 86: 'Garen', 103: 'Ahri', 412: 'Thresh', 61: 'Orianna', 238: 'Zed', 51: 'Caitlyn', 117: 'Lulu' };
const nameOf = (k: number) => NAMES[k] ?? '';

const part = (participantId: number, teamId: number, championId: number, lane: string, role: string, stats: Record<string, unknown>) => ({
  participantId, teamId, championId, spell1Id: 4, spell2Id: 14,
  stats: {
    participantId, kills: 0, deaths: 0, assists: 0, totalMinionsKilled: 0, neutralMinionsKilled: 0, goldEarned: 5000,
    totalDamageDealtToChampions: 1000, totalDamageTaken: 2000, damageDealtToObjectives: 300, damageDealtToTurrets: 100,
    visionScore: 10, wardsPlaced: 5, wardsKilled: 1, visionWardsBoughtInGame: 1, timeCCingOthers: 3, champLevel: 12,
    item0: 1001, item1: 0, item2: 0, item3: 0, item4: 0, item5: 0, item6: 3340, perk0: 8112, win: teamId === 100,
    firstBloodKill: false, firstBloodAssist: false, turretKills: 0, largestMultiKill: 1, neutralMinionsKilledEnemyJungle: 0,
    ...stats,
  },
  timeline: { participantId, lane, role },
});

const GAME = {
  gameId: 5123456789, platformId: 'NA1', gameCreation: 1763400000000, gameDuration: 1800, gameVersion: '16.22.734.1234',
  queueId: 420, mapId: 11, gameMode: 'CLASSIC', gameType: 'MATCHED_GAME',
  participantIdentities: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => ({ participantId: i, player: { puuid: `p${i}`, gameName: `Player${i}`, tagLine: 'NA1', summonerName: `Old${i}` } })),
  participants: [
    part(1, 100, 86, 'TOP', 'SOLO', { kills: 5, deaths: 2, assists: 3, totalMinionsKilled: 210, firstBloodKill: true, turretKills: 2 }),
    part(2, 100, 64, 'JUNGLE', 'NONE', { neutralMinionsKilled: 150, totalMinionsKilled: 20, neutralMinionsKilledEnemyJungle: 12 }),
    part(3, 100, 103, 'MIDDLE', 'SOLO', { kills: 7, totalMinionsKilled: 230 }),
    part(4, 100, 22, 'BOTTOM', 'DUO', { totalMinionsKilled: 240 }),
    part(5, 100, 412, 'BOTTOM', 'DUO', { totalMinionsKilled: 30 }),
    part(6, 200, 238, 'TOP', 'SOLO', { totalMinionsKilled: 190 }),
    part(7, 200, 1, 'NONE', 'NONE', { totalMinionsKilled: 100 }),
    part(8, 200, 61, 'MIDDLE', 'SOLO', { kills: 2, totalMinionsKilled: 200 }),
    part(9, 200, 51, 'BOTTOM', 'DUO_CARRY', { kills: 1, totalMinionsKilled: 220 }),
    part(10, 200, 117, 'BOTTOM', 'DUO_SUPPORT', { totalMinionsKilled: 25 }),
  ],
  teams: [
    { teamId: 100, win: 'Win', towerKills: 8, inhibitorKills: 1, dragonKills: 3, baronKills: 1, riftHeraldKills: 1, bans: [{ championId: 157, pickTurn: 1 }, { championId: -1, pickTurn: 2 }] },
    { teamId: 200, win: 'Fail', towerKills: 2, inhibitorKills: 0, dragonKills: 1, baronKills: 0, riftHeraldKills: 0, bans: [{ championId: 350, pickTurn: 6 }] },
  ],
};

const pf = (id: number, gold: number, cs: number) => ({ participantId: id, totalGold: gold, currentGold: 100, xp: 1000, level: 5, minionsKilled: cs, jungleMinionsKilled: id === 2 ? 30 : 0, position: { x: 1000 + id, y: 2000 } });
const TIMELINE = {
  frameInterval: 60000,
  frames: [
    { timestamp: 0, participantFrames: Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => [String(i), pf(i, 500, 0)])), events: [] },
    {
      timestamp: 60000,
      participantFrames: Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => [String(i), pf(i, 900, 8)])),
      events: [
        { type: 'ITEM_PURCHASED', timestamp: 1500, participantId: 1, itemId: 1054 },
        { type: 'ITEM_UNDO', timestamp: 1600, participantId: 1, beforeId: 1054, afterId: 0 },
        { type: 'ITEM_SOLD', timestamp: 1700, participantId: 2, itemId: 2003 },
        { type: 'WARD_PLACED', timestamp: 2000, creatorId: 5, wardType: 'YELLOW_TRINKET' },
        { type: 'WARD_KILL', timestamp: 2100, killerId: 10, wardType: 'YELLOW_TRINKET' },
        { type: 'SKILL_LEVEL_UP', timestamp: 2200, participantId: 1, skillSlot: 1 },
        { type: 'CHAMPION_KILL', timestamp: 50000, killerId: 1, victimId: 6, assistingParticipantIds: [2], position: { x: 1200, y: 13000 } },
        { type: 'ELITE_MONSTER_KILL', timestamp: 55000, killerId: 2, monsterType: 'DRAGON', monsterSubType: 'FIRE_DRAGON' },
        { type: 'ELITE_MONSTER_KILL', timestamp: 56000, killerId: 9, monsterType: 'DRAGON', monsterSubType: 'ELDER_DRAGON' },
        { type: 'ELITE_MONSTER_KILL', timestamp: 57000, killerId: 0, monsterType: 'RIFTHERALD' },
        { type: 'BUILDING_KILL', timestamp: 58000, killerId: 3, teamId: 200, buildingType: 'TOWER_BUILDING', laneType: 'MID_LANE', towerType: 'OUTER_TURRET', assistingParticipantIds: [] },
        { type: 'BUILDING_KILL', timestamp: 59000, killerId: 0, teamId: 200, buildingType: 'INHIBITOR_BUILDING', laneType: 'BOT_LANE', towerType: 'UNDEFINED_TURRET' },
      ],
    },
  ],
};

test('normalizeLcuGame maps the match-v4-like shape', () => {
  const g = normalizeLcuGame(GAME, null, nameOf);
  assert.equal(g.id, 'NA1_5123456789');
  assert.equal(g.source, 'lcu');
  assert.equal(g.patch, '16.22');
  assert.equal(g.queueId, 420);
  assert.equal(g.startedAt, 1763400000000);
  assert.equal(g.durationSec, 1800);
  assert.equal(g.remake, false);
  assert.equal(g.timeline, undefined);
  assert.equal(g.participants.length, 10);

  const p1 = g.participants[0];
  assert.equal(p1.puuid, 'p1');
  assert.equal(p1.name, 'Player1');
  assert.equal(p1.championName, 'Garen');
  assert.equal(p1.role, 'TOP');
  assert.equal(p1.win, true);
  assert.equal(p1.firstBlood, true);
  assert.equal(p1.turretTakedowns, 2);
  assert.equal(p1.cs, 210);
  assert.deepEqual(p1.items, [1001, 0, 0, 0, 0, 0, 3340]);
  assert.deepEqual(p1.summonerSpells, [4, 14]);
  assert.equal(p1.keystone, 8112);
  assert.equal(p1.soloKills, null);
  assert.equal(p1.csAt10, null);
  assert.equal(p1.turretPlates, null);
  assert.ok(p1.timeDeadSec > 0, 'time dead is estimated when the client does not report it');

  const p2 = g.participants[1];
  assert.equal(p2.cs, 170);
  assert.equal(p2.jungleCs, 150);
  assert.equal(p2.laneCs, 20);
  assert.equal(p2.enemyJungleCs, 12);

  assert.deepEqual(g.participants.map((p) => p.role), ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY', 'TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY']);

  assert.deepEqual(g.teams[0], { teamId: 100, win: true, kills: 12, towers: 8, inhibitors: 1, dragons: 3, barons: 1, heralds: 1, grubs: 0, bans: [157] });
  assert.equal(g.teams[1].win, false);
  assert.equal(g.teams[1].kills, 3);
});

test('normalizeLcuGame maps timeline frames and events', () => {
  const g = normalizeLcuGame(GAME, TIMELINE, nameOf);
  const tl = g.timeline!;
  assert.equal(tl.frames.length, 2);
  assert.deepEqual(tl.frames[1].p[2], { gold: 900, currentGold: 100, xp: 1000, level: 5, cs: 38, jungleCs: 30, x: 1002, y: 2000 });
  assert.deepEqual(tl.events.map((e) => e.type), ['ITEM', 'ITEM', 'ITEM', 'WARD_PLACED', 'WARD_KILL', 'KILL', 'OBJECTIVE', 'OBJECTIVE', 'BUILDING', 'BUILDING']);
  assert.deepEqual(tl.events[1], { type: 'ITEM', t: 1600, participantId: 1, itemId: 1054, action: 'UNDO' });
  assert.deepEqual(tl.events[5], { type: 'KILL', t: 50000, killerId: 1, victimId: 6, assistIds: [2], x: 1200, y: 13000, bounty: 0, shutdown: 0 });
  assert.deepEqual(tl.events[6], { type: 'OBJECTIVE', t: 55000, teamId: 100, killerId: 2, assistIds: [], kind: 'DRAGON', subType: 'FIRE_DRAGON' });
  assert.equal((tl.events[7] as any).kind, 'ELDER');
  assert.equal((tl.events[7] as any).teamId, 200);
  assert.deepEqual(tl.events[8], { type: 'BUILDING', t: 58000, teamId: 200, killerId: 3, assistIds: [], kind: 'TOWER', lane: 'MID', tier: 'OUTER' });
  assert.deepEqual(tl.events[9], { type: 'BUILDING', t: 59000, teamId: 200, killerId: 0, assistIds: [], kind: 'INHIBITOR', lane: 'BOT' });
});

test('normalizeLcuGame: teamPosition wins, remakes, junk input', () => {
  const g = structuredClone(GAME) as any;
  g.participants[0].teamPosition = 'JUNGLE';
  g.gameDuration = 200;
  const n = normalizeLcuGame(g, { frames: [] }, nameOf);
  assert.equal(n.participants[0].role, 'JUNGLE');
  assert.equal(n.remake, true);
  assert.equal(n.timeline, undefined);

  const j = normalizeLcuGame(null, null, () => { throw new Error('boom'); });
  assert.equal(j.source, 'lcu');
  assert.deepEqual(j.participants, []);
  assert.equal(j.remake, true);
});

test('deriveRoles leaves a close bot split unassigned', () => {
  assert.deepEqual(deriveRoles([
    { teamId: 100, lane: 'BOTTOM', role: 'DUO', minions: 150 },
    { teamId: 100, lane: 'BOTTOM', role: 'DUO', minions: 140 },
  ]), [null, null]);
  assert.deepEqual(deriveRoles([
    { teamId: 100, lane: 'BOTTOM', role: 'DUO_CARRY', minions: 150 },
    { teamId: 100, lane: 'BOTTOM', role: 'DUO', minions: 20 },
  ]), ['BOTTOM', 'UTILITY']);
});

test('fetchLcuGames lists, fetches details + timelines and tolerates failures', async () => {
  const calls: string[] = [];
  const fake = {
    async get<T>(path: string): Promise<T> {
      calls.push(path);
      if (path.startsWith('/lol-match-history/v1/products/lol/')) return { games: { games: [{ gameId: 1 }, { gameId: 2 }, { gameId: 3 }] } } as T;
      if (path === '/lol-match-history/v1/games/1') return { ...GAME, gameId: 1 } as T;
      if (path === '/lol-match-history/v1/games/2') throw new Error('500');
      if (path === '/lol-match-history/v1/games/3') return { ...GAME, gameId: 3 } as T;
      if (path === '/lol-match-history/v1/game-timelines/1') return TIMELINE as T;
      throw new Error('404');
    },
  };
  const games = await fetchLcuGames(fake, 'my-puuid', 3, nameOf);
  assert.equal(calls[0], '/lol-match-history/v1/products/lol/my-puuid/matches?begIndex=0&endIndex=3');
  assert.deepEqual(games.map((g) => g.id), ['NA1_1', 'NA1_3']);
  assert.ok(games[0].timeline);
  assert.equal(games[1].timeline, undefined);
});


test('inferRoles ignores the unreliable lane/role fields when positions, Smite and farm disagree', async () => {
  const { inferRoles, laneZone } = await import('./history.ts');
  assert.equal(laneZone(1500, 9000), 'TOP');
  assert.equal(laneZone(7400, 7400), 'MID');
  assert.equal(laneZone(11000, 1500), 'BOT');
  assert.equal(laneZone(600, 600), 'BASE');
  // Shape seen from a real client: the mid laner tagged TOP/DUO, the support tagged MIDDLE/SOLO.
  const players = [
    { participantId: 1, teamId: 100 as const, championId: 79, lane: 'TOP', role: 'DUO', laneCs: 164, jungleCs: 4, spells: [12, 4] },
    { participantId: 2, teamId: 100 as const, championId: 14, lane: 'JUNGLE', role: 'NONE', laneCs: 76, jungleCs: 156, spells: [11, 4] },
    { participantId: 3, teamId: 100 as const, championId: 55, lane: 'TOP', role: 'DUO', laneCs: 244, jungleCs: 18, spells: [3, 4] },
    { participantId: 4, teamId: 100 as const, championId: 145, lane: 'BOTTOM', role: 'SOLO', laneCs: 226, jungleCs: 20, spells: [4, 21] },
    { participantId: 5, teamId: 100 as const, championId: 117, lane: 'MIDDLE', role: 'SOLO', laneCs: 23, jungleCs: 0, spells: [7, 4] },
  ];
  const where: Record<number, [number, number]> = { 1: [1400, 10500], 2: [5200, 8000], 3: [7300, 7500], 4: [11500, 1700], 5: [11000, 2000] };
  const frames = Array.from({ length: 14 }, (_, i) => ({ t: i * 60_000, p: Object.fromEntries(Object.entries(where).map(([pid, [x, y]]) => [pid, { gold: 0, currentGold: 0, xp: 0, level: 1, cs: 0, jungleCs: 0, x, y }])) }));
  const roles = inferRoles(players, frames, 1949, () => null);
  assert.deepEqual([1, 2, 3, 4, 5].map((id) => roles.get(id)), ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY']);
  // Without a timeline, Smite, farm and champion play rates still separate the jungler and the support.
  const noFrames = inferRoles(players, undefined, 1949, (id) => ({ 79: { TOP: 0.5, JUNGLE: 0.4 }, 55: { MIDDLE: 0.95 }, 145: { BOTTOM: 0.97 }, 117: { UTILITY: 0.95 }, 14: { TOP: 0.6, JUNGLE: 0.2 } } as Record<number, Record<string, number>>)[id] ?? null);
  assert.deepEqual([1, 2, 3, 4, 5].map((id) => noFrames.get(id)), ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY']);
});
