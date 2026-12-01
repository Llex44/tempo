import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeChampSelect } from './normalize-draft.ts';

const ally = (cellId: number, assignedPosition: string, championId = 0, championPickIntent = 0) => ({
  cellId, assignedPosition, championId, championPickIntent, selectedSkinId: 0, spell1Id: 4, spell2Id: 14, team: 1, wardSkinId: -1,
  summonerId: 1000 + cellId, puuid: `puuid-ally-${cellId}`, obfuscatedPuuid: `obf-ally-${cellId}`, obfuscatedSummonerId: 5000 + cellId,
  gameName: `AllyName${cellId}`, tagLine: 'NA1', internalName: `ally${cellId}`, playerAlias: `Alias${cellId}`,
  nameVisibilityType: 'HIDDEN', playerType: 'PLAYER', entitledFeatureType: 'NONE',
});
const enemy = (cellId: number, championId = 0) => ({
  cellId, assignedPosition: '', championId, championPickIntent: 0, selectedSkinId: 0, spell1Id: 0, spell2Id: 0, team: 2, wardSkinId: -1,
  summonerId: 0, puuid: `puuid-enemy-${cellId}`, obfuscatedPuuid: `obf-enemy-${cellId}`, obfuscatedSummonerId: 9000 + cellId,
  gameName: `EnemyName${cellId}`, tagLine: 'EUW', internalName: '', playerAlias: '', nameVisibilityType: 'HIDDEN',
});
const act = (id: number, actorCellId: number, type: 'pick' | 'ban', championId: number, completed: boolean, isInProgress: boolean, isAllyAction: boolean) =>
  ({ id, actorCellId, championId, completed, isAllyAction, isInProgress, pickTurn: 0, type });

/** Ranked solo, mid-draft: bans done, ally 0 locked, enemy 5 locked, I (cell 2) am picking, ally 1 hovering. */
const SESSION = {
  gameId: 0,
  isSpectating: false,
  allowRerolling: false,
  localPlayerCellId: 2,
  myTeam: [ally(0, 'top', 86), ally(1, 'jungle', 0, 64), ally(2, 'middle', 103, 103), ally(3, 'bottom'), ally(4, 'utility', 0, 412)],
  theirTeam: [enemy(5, 61), enemy(6), enemy(7), enemy(8), enemy(9)],
  actions: [
    [
      act(1, 0, 'ban', 157, true, false, true), act(2, 1, 'ban', 238, true, false, true), act(3, 2, 'ban', 555, true, false, true),
      act(4, 3, 'ban', 0, true, false, true), act(5, 4, 'ban', 91, true, false, true),
      act(6, 5, 'ban', 117, true, false, false), act(7, 6, 'ban', 350, true, false, false), act(8, 7, 'ban', 64, true, false, false),
      act(9, 8, 'ban', 121, true, false, false), act(10, 9, 'ban', 0, true, false, false),
    ],
    [{ id: 99, actorCellId: -1, championId: 0, completed: true, isAllyAction: false, isInProgress: false, type: 'ten_bans_reveal' }],
    [act(11, 0, 'pick', 86, true, false, true)],
    [act(12, 5, 'pick', 61, true, false, false), act(13, 6, 'pick', 0, false, false, false)],
    [act(14, 1, 'pick', 0, false, true, true), act(15, 2, 'pick', 103, false, true, true)],
  ],
  bans: { myTeamBans: [], theirTeamBans: [], numBans: 10 },
  chatDetails: { mucJwtDto: { channelClaim: 'secret-claim', jwt: 'secret-jwt' }, multiUserChatId: 'muc-id', multiUserChatPassword: 'muc-pw' },
  timer: { adjustedTimeLeftInPhase: 27450.6, internalNowInEpochMs: 1763500000000, isInfinite: false, phase: 'BAN_PICK', totalTimeInPhase: 30000 },
  trades: [], pickOrderSwaps: [], benchChampions: [],
};

test('normalizeChampSelect maps a ranked mid-draft session', () => {
  const d = normalizeChampSelect(SESSION, 420);
  assert.equal(d.source, 'lcu');
  assert.equal(d.queueId, 420);
  assert.equal(d.ranked, true);
  assert.equal(d.myRole, 'MIDDLE');
  assert.equal(d.myAction, 'PICKING');
  assert.deepEqual(d.timer, { phase: 'BAN_PICK', remainingMs: 27451 });
  assert.deepEqual(d.bans, { ally: [157, 238, 555, 91], enemy: [117, 350, 64, 121] });

  assert.deepEqual(d.allies, [
    { cellId: 0, championId: 86, intentId: 0, role: 'TOP', isMe: false, locked: true },
    { cellId: 1, championId: 0, intentId: 64, role: 'JUNGLE', isMe: false, locked: false },
    { cellId: 2, championId: 103, intentId: 103, role: 'MIDDLE', isMe: true, locked: false },
    { cellId: 3, championId: 0, intentId: 0, role: 'BOTTOM', isMe: false, locked: false },
    { cellId: 4, championId: 0, intentId: 412, role: 'UTILITY', isMe: false, locked: false },
  ]);
  // Enemy 5 locked in; enemy 6 has not picked (enemy hovers are never visible).
  assert.equal(d.enemies.length, 5);
  assert.deepEqual(d.enemies[0], { cellId: 5, championId: 61, intentId: 0, role: null, isMe: false, locked: true });
  assert.deepEqual(d.enemies[1], { cellId: 6, championId: 0, intentId: 0, role: null, isMe: false, locked: false });
});

test('normalizeChampSelect output carries no identity fields', () => {
  const d = normalizeChampSelect(SESSION, 420);
  const json = JSON.stringify(d);
  for (const needle of ['puuid', 'obf', 'Name', 'summonerId', 'Alias', 'tagLine', 'NA1', 'EUW', 'secret', 'muc', '1002', '9005', 'HIDDEN']) {
    assert.ok(!json.includes(needle), `output leaks "${needle}"`);
  }
  const allowedSlotKeys = ['cellId', 'championId', 'intentId', 'role', 'isMe', 'locked'];
  for (const s of [...d.allies, ...d.enemies]) assert.deepEqual(Object.keys(s).sort(), [...allowedSlotKeys].sort());
  assert.deepEqual(Object.keys(d).sort(), ['allies', 'bans', 'enemies', 'myAction', 'myRole', 'queueId', 'ranked', 'source', 'timer']);
});

test('normalizeChampSelect: champion from locked pick when entry is empty, DONE once my pick completes', () => {
  const s = structuredClone(SESSION) as any;
  s.theirTeam[1].championId = 0;
  s.actions[3][1] = act(13, 6, 'pick', 22, true, false, false);
  s.actions[4][1] = act(15, 2, 'pick', 103, true, false, true);
  const d = normalizeChampSelect(s, 400);
  assert.equal(d.ranked, false);
  assert.equal(d.myAction, 'DONE');
  assert.deepEqual(d.enemies[1], { cellId: 6, championId: 22, intentId: 0, role: null, isMe: false, locked: true });
  assert.equal(d.allies[2].locked, true);
});

test('normalizeChampSelect: banning state, bans fallback, timer missing, garbage input', () => {
  const s = {
    localPlayerCellId: 7,
    myTeam: [ally(5, ''), ally(7, 'support')],
    theirTeam: [],
    actions: [[act(1, 7, 'ban', 0, false, true, true)]],
    timer: null,
  };
  const d = normalizeChampSelect(s, null);
  assert.equal(d.myAction, 'BANNING');
  assert.equal(d.myRole, 'UTILITY');
  assert.equal(d.allies[0].role, null);
  assert.equal(d.timer, null);
  assert.equal(d.queueId, null);

  const fb = normalizeChampSelect({ localPlayerCellId: 0, myTeam: [ally(0, 'top')], bans: { myTeamBans: [1, 2], theirTeamBans: [3] } }, 440);
  assert.deepEqual(fb.bans, { ally: [1, 2], enemy: [3] });
  assert.equal(fb.myAction, 'WAITING');
  assert.equal(fb.ranked, true);

  for (const junk of [null, undefined, 42, 'x', { myTeam: 'nope', actions: [null, [null, 3]] }]) {
    const j = normalizeChampSelect(junk, null);
    assert.deepEqual(j.allies, []);
    assert.equal(j.myAction, 'WAITING');
  }
});
