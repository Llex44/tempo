import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.TEMPO_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tempo-normalize-'));
const { normalizeMatch } = await import('./normalize.ts');
const { rawMatch } = await import('./testFixtures.ts');

function pf(id: number, extra: Record<string, unknown> = {}) {
  return { participantId: id, totalGold: 500 + id, currentGold: 100 + id, xp: 280 + id, level: 1, minionsKilled: id, jungleMinionsKilled: 0, position: { x: 100 * id, y: 50 * id }, ...extra };
}
const frame = (t: number, events: unknown[], overrides: Record<number, Record<string, unknown>> = {}) => ({
  timestamp: t,
  participantFrames: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [String(i + 1), pf(i + 1, overrides[i + 1])])),
  events,
});

const timeline = {
  metadata: { matchId: 'EUW1_1' },
  info: {
    frameInterval: 60000,
    frames: [
      frame(0, [{ type: 'PAUSE_END', timestamp: 0 }]),
      frame(60000, [
        // Deliberately out of order: normalize must sort by t.
        { type: 'LEVEL_UP', timestamp: 70000, participantId: 2, level: 2, levelUpType: 'NORMAL' },
        { type: 'ITEM_PURCHASED', timestamp: 65000, participantId: 1, itemId: 1055 },
        { type: 'ITEM_SOLD', timestamp: 66000, participantId: 1, itemId: 2003 },
        { type: 'ITEM_UNDO', timestamp: 67000, participantId: 1, beforeId: 1055, afterId: 0, goldGain: 450 },
        { type: 'ITEM_DESTROYED', timestamp: 68000, participantId: 1, itemId: 2010 },
        { type: 'SKILL_LEVEL_UP', timestamp: 69000, participantId: 1, skillSlot: 1 },
        { type: 'WARD_PLACED', timestamp: 90000, creatorId: 5, wardType: 'YELLOW_TRINKET' },
        { type: 'WARD_PLACED', timestamp: 91000, creatorId: 5, wardType: 'UNDEFINED' },
        { type: 'WARD_KILL', timestamp: 95000, killerId: 7, wardType: 'CONTROL_WARD' },
      ]),
      frame(600000, [
        { type: 'CHAMPION_KILL', timestamp: 400000, killerId: 3, victimId: 8, assistingParticipantIds: [2], position: { x: 7000, y: 7100 }, bounty: 300, shutdownBounty: 150, killStreakLength: 2 },
        { type: 'CHAMPION_KILL', timestamp: 410000, killerId: 0, victimId: 1, position: { x: 1, y: 2 }, bounty: 300 },
        { type: 'ELITE_MONSTER_KILL', timestamp: 420000, killerId: 2, killerTeamId: 100, monsterType: 'DRAGON', monsterSubType: 'FIRE_DRAGON', assistingParticipantIds: [3] },
        { type: 'ELITE_MONSTER_KILL', timestamp: 430000, killerId: 7, killerTeamId: 200, monsterType: 'HORDE' },
        { type: 'ELITE_MONSTER_KILL', timestamp: 440000, killerId: 7, killerTeamId: 200, monsterType: 'RIFTHERALD' },
        { type: 'TURRET_PLATE_DESTROYED', timestamp: 450000, killerId: 1, laneType: 'TOP_LANE', teamId: 200, position: { x: 1, y: 1 } },
        { type: 'BUILDING_KILL', timestamp: 500000, killerId: 4, teamId: 200, buildingType: 'TOWER_BUILDING', laneType: 'BOT_LANE', towerType: 'OUTER_TURRET', assistingParticipantIds: [5] },
        { type: 'DRAGON_SOUL_GIVEN', timestamp: 510000, teamId: 100, name: 'Infernal' },
      ], { 3: { minionsKilled: 80, jungleMinionsKilled: 4 } }),
      frame(1200000, [
        { type: 'ELITE_MONSTER_KILL', timestamp: 1500000, killerId: 9, killerTeamId: 200, monsterType: 'BARON_NASHOR' },
        { type: 'ELITE_MONSTER_KILL', timestamp: 1510000, killerId: 2, monsterType: 'ATAKHAN' },
        { type: 'ELITE_MONSTER_KILL', timestamp: 1600000, killerId: 2, killerTeamId: 100, monsterType: 'DRAGON', monsterSubType: 'ELDER_DRAGON' },
        { type: 'BUILDING_KILL', timestamp: 1650000, killerId: 3, teamId: 200, buildingType: 'INHIBITOR_BUILDING', laneType: 'MID_LANE' },
        { type: 'BUILDING_KILL', timestamp: 1700000, killerId: 3, teamId: 200, buildingType: 'TOWER_BUILDING', laneType: 'MID_LANE', towerType: 'NEXUS_TURRET' },
        { type: 'GAME_END', timestamp: 1800000, winningTeam: 100 },
      ]),
    ],
  },
};

test('normalizeMatch maps the match DTO', () => {
  const m = rawMatch({
    id: 'EUW1_1',
    gameVersion: '16.22.734.1234',
    durationSec: 1800,
    overrides: {
      1: { teamPosition: '', individualPosition: 'JUNGLE', firstBloodAssist: true },
      2: { teamPosition: '', individualPosition: 'Invalid', challenges: undefined, riotIdGameName: undefined, summonerName: 'Legacy' },
    },
  });
  const g = normalizeMatch(m, timeline);
  assert.equal(g.id, 'EUW1_1');
  assert.equal(g.source, 'riot');
  assert.equal(g.patch, '16.22');
  assert.equal(g.queueId, 420);
  assert.equal(g.durationSec, 1800);
  assert.equal(g.remake, false);
  assert.equal(g.startedAt, 1_760_000_000_000);
  assert.equal(g.participants.length, 10);

  const p1 = g.participants[0];
  assert.equal(p1.name, 'Player1');
  assert.equal(p1.role, 'TOP');
  assert.equal(p1.cs, 200);
  assert.equal(p1.laneCs, 180);
  assert.equal(p1.jungleCs, 20);
  assert.equal(p1.keystone, 8005);
  assert.deepEqual(p1.items, [3031, 1055, 3006, 3072, 3340]);
  assert.deepEqual(p1.summonerSpells, [14, 4]);
  assert.equal(p1.controlWardsBought, 2);
  assert.equal(p1.timeDeadSec, 60);
  assert.equal(p1.ccTimeSec, 12);
  assert.equal(p1.healShieldOnAllies, 150);
  assert.equal(p1.firstBlood, false);
  assert.equal(p1.soloKills, 1);
  assert.equal(p1.turretPlates, 2);
  assert.equal(p1.csAt10, 70);
  assert.equal(p1.enemyJungleCs, 4);

  const p2 = g.participants[1];
  assert.equal(p2.role, 'JUNGLE', 'falls back to individualPosition');
  assert.equal(p2.firstBlood, true);
  assert.equal(p2.csAt10, 78, 'junglers add jungleCsBefore10Minutes');

  const p3 = g.participants[2];
  assert.equal(p3.role, null);
  assert.equal(p3.name, 'Legacy');
  assert.equal(p3.soloKills, null);
  assert.equal(p3.turretPlates, null);
  assert.equal(p3.csAt10, null, 'timeline has no minute-10 frame here');

  const blue = g.teams.find((t) => t.teamId === 100)!;
  assert.deepEqual(blue, { teamId: 100, win: true, kills: 10, towers: 7, inhibitors: 1, dragons: 3, barons: 1, heralds: 1, grubs: 4, bans: [11] });
  assert.deepEqual(g.teams.find((t) => t.teamId === 200)!.bans, [12]);
});

test('normalizeMatch maps the timeline', () => {
  const g = normalizeMatch(rawMatch({ id: 'EUW1_1' }), timeline);
  const tl = g.timeline!;
  assert.equal(tl.frames.length, 4);
  assert.equal(tl.frames[1].t, 60000);
  assert.deepEqual(tl.frames[2].p[3], { gold: 503, currentGold: 103, xp: 283, level: 1, cs: 80, jungleCs: 4, x: 300, y: 150 });

  const ts = tl.events.map((e) => e.t);
  assert.deepEqual(ts, [...ts].sort((a, b) => a - b), 'sorted by t');

  assert.deepEqual(tl.events.filter((e) => e.type === 'ITEM'), [
    { type: 'ITEM', t: 65000, participantId: 1, itemId: 1055, action: 'BUY' },
    { type: 'ITEM', t: 66000, participantId: 1, itemId: 2003, action: 'SELL' },
    { type: 'ITEM', t: 67000, participantId: 1, itemId: 1055, action: 'UNDO' },
  ]);
  assert.deepEqual(tl.events.filter((e) => e.type === 'LEVEL'), [{ type: 'LEVEL', t: 70000, participantId: 2, level: 2 }]);
  assert.deepEqual(tl.events.filter((e) => e.type === 'WARD_PLACED'), [{ type: 'WARD_PLACED', t: 90000, creatorId: 5, wardType: 'YELLOW_TRINKET' }]);
  assert.deepEqual(tl.events.filter((e) => e.type === 'WARD_KILL'), [{ type: 'WARD_KILL', t: 95000, killerId: 7, wardType: 'CONTROL_WARD' }]);
  assert.deepEqual(tl.events.filter((e) => e.type === 'KILL'), [
    { type: 'KILL', t: 400000, killerId: 3, victimId: 8, assistIds: [2], x: 7000, y: 7100, bounty: 300, shutdown: 150 },
    { type: 'KILL', t: 410000, killerId: 0, victimId: 1, assistIds: [], x: 1, y: 2, bounty: 300, shutdown: 0 },
  ]);
  const objectives = tl.events.filter((e) => e.type === 'OBJECTIVE');
  assert.deepEqual(objectives.map((e) => [e.kind, e.teamId]), [
    ['DRAGON', 100], ['GRUBS', 200], ['HERALD', 200], ['BARON', 200], ['ATAKHAN', 100], ['ELDER', 100],
  ]);
  assert.deepEqual(objectives[0], { type: 'OBJECTIVE', t: 420000, teamId: 100, killerId: 2, assistIds: [3], kind: 'DRAGON', subType: 'FIRE_DRAGON' });
  assert.deepEqual(tl.events.filter((e) => e.type === 'PLATE'), [{ type: 'PLATE', t: 450000, teamId: 200, killerId: 1, lane: 'TOP' }]);
  assert.deepEqual(tl.events.filter((e) => e.type === 'BUILDING'), [
    { type: 'BUILDING', t: 500000, teamId: 200, killerId: 4, assistIds: [5], lane: 'BOT', kind: 'TOWER', tier: 'OUTER' },
    { type: 'BUILDING', t: 1650000, teamId: 200, killerId: 3, assistIds: [], lane: 'MID', kind: 'INHIBITOR' },
    { type: 'BUILDING', t: 1700000, teamId: 200, killerId: 3, assistIds: [], lane: 'MID', kind: 'TOWER', tier: 'NEXUS' },
  ]);
  assert.equal(tl.events.length, 3 + 1 + 1 + 1 + 2 + 6 + 1 + 3, 'everything else is ignored');
});

test('remakes, legacy ms durations and missing fields', () => {
  const remake = normalizeMatch(rawMatch({ id: 'NA1_2', durationSec: 200 }));
  assert.equal(remake.remake, true);
  assert.equal(remake.timeline, undefined);

  const ff = rawMatch({ id: 'NA1_3', durationSec: 900, overrides: { 0: { gameEndedInEarlySurrender: true } } });
  assert.equal(normalizeMatch(ff).remake, true);

  const legacy = rawMatch({ id: 'NA1_4' });
  delete legacy.info.gameEndTimestamp;
  legacy.info.gameDuration = 1_800_000;
  assert.equal(normalizeMatch(legacy).durationSec, 1800);

  const empty = normalizeMatch({ metadata: { matchId: 'X_1' }, info: {} });
  assert.equal(empty.id, 'X_1');
  assert.deepEqual(empty.participants, []);
  assert.equal(empty.remake, true);
});

test('csAt10 falls back to the timeline when challenges are missing', () => {
  const m = rawMatch({ id: 'EUW1_5', overrides: { 0: { challenges: undefined } } });
  const frames = Array.from({ length: 12 }, (_, i) => frame(i * 60000, [], { 1: { minionsKilled: i * 8, jungleMinionsKilled: 2 } }));
  const g = normalizeMatch(m, { info: { frames } });
  assert.equal(g.participants[0].csAt10, 82);
});
