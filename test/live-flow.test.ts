import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MetaProvider } from '../shared/types.ts';

process.env.TEMPO_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tempo-live-'));
const repoCache = path.resolve(import.meta.dirname, '..', 'data', 'cache');
if (fs.existsSync(repoCache)) fs.cpSync(repoCache, path.join(process.env.TEMPO_DATA_DIR, 'cache'), { recursive: true });

const { getStatic } = await import('../server/static/ddragon.ts');
const { loadRoleRates } = await import('../server/static/roles.ts');
const { loadProfiles } = await import('../server/knowledge/index.ts');
const { normalizeChampSelect } = await import('../server/lcu/normalize-draft.ts');
const { adviseDraft } = await import('../server/engine/draft.ts');

const data = await getStatic(); loadProfiles(); await loadRoleRates();
const noMeta: MetaProvider = { snapshot: () => ({ patch: null, matches: 0, updatedAt: null, crawling: false, scope: 'test' }), championStats: () => [], championStat: () => null, matchup: () => null, matchups: () => [], duo: () => null, build: () => null, benchmarks: () => null };
const ctx = { data, meta: noMeta, player: [], nemesis: [] };

/** A ranked session as the League client reports it, including the identity fields Tempo must never pass on. */
function session(myPick: number, myHover: number, inProgress: boolean) {
  const member = (cellId: number, championId: number, pos: string, intent = 0) => ({ cellId, championId, championPickIntent: intent, assignedPosition: pos, summonerId: 9000 + cellId, puuid: `secret-puuid-${cellId}`, gameName: `SecretName${cellId}`, tagLine: 'EUW', obfuscatedSummonerId: 77 });
  return {
    localPlayerCellId: 2,
    myTeam: [member(0, 122, 'top'), member(1, 64, 'jungle'), member(2, myPick, 'middle', myHover), member(3, 0, 'bottom', 222), member(4, 0, 'utility')],
    theirTeam: [member(5, 54, ''), member(6, 238, ''), member(7, 0, ''), member(8, 0, ''), member(9, 0, '')],
    actions: [
      [{ id: 1, actorCellId: 0, championId: 157, completed: true, isAllyAction: true, isInProgress: false, type: 'ban' }, { id: 2, actorCellId: 5, championId: 777, completed: true, isAllyAction: false, isInProgress: false, type: 'ban' }],
      [{ id: 3, actorCellId: 2, championId: myPick || myHover, completed: !!myPick, isAllyAction: true, isInProgress: inProgress, type: 'pick' }],
    ],
    bans: { myTeamBans: [157], theirTeamBans: [777] },
    timer: { phase: 'BAN_PICK', adjustedTimeLeftInPhase: 21000 },
  };
}

test('live champion select: hover gives suggestions and a briefing, lock freezes the plan', () => {
  const hovering = adviseDraft(normalizeChampSelect(session(0, 103, true), 420), ctx);
  assert.equal(hovering.stage, 'PICK');
  assert.equal(hovering.role, 'MIDDLE');
  assert.equal(hovering.state.ranked, true);
  assert.equal(hovering.enemyLanerId, 238, 'Zed is read as the mid laner');
  assert.ok(hovering.picks.length >= 5);
  assert.equal(hovering.brief?.championId, 103);
  assert.equal(hovering.brief?.opponentId, 238);
  assert.ok(!hovering.picks.some((p) => [157, 777, 122, 64, 54, 238, 222].includes(p.championId)), 'banned, picked and teammate-hovered champions are not suggested');

  const locked = adviseDraft(normalizeChampSelect(session(127, 127, false), 420), ctx);
  assert.equal(locked.stage, 'LOCKED');
  assert.equal(locked.picks.length, 0);
  assert.equal(locked.brief?.championId, 127);
});

test('ranked anonymity: nothing identifying leaves the client module', () => {
  const state = normalizeChampSelect(session(0, 103, true), 420);
  const out = JSON.stringify({ state, advice: adviseDraft(state, ctx) });
  for (const leak of ['secret-puuid', 'SecretName', 'summonerId', 'puuid', 'gameName', 'obfuscated', '9002']) assert.ok(!out.includes(leak), `leaked ${leak}`);
});
