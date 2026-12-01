import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DraftState, MetaProvider, Role } from '../shared/types.ts';

process.env.TEMPO_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tempo-draft-'));
// Reuse the repo's cached static data so the test does not need the network.
const repoCache = path.resolve(import.meta.dirname, '..', 'data', 'cache');
if (fs.existsSync(repoCache)) fs.cpSync(repoCache, path.join(process.env.TEMPO_DATA_DIR, 'cache'), { recursive: true });

const { getStatic } = await import('../server/static/ddragon.ts');
const { loadRoleRates, assignRoles } = await import('../server/static/roles.ts');
const { loadProfiles, profileFor } = await import('../server/knowledge/index.ts');
const await_draft = await import('../server/engine/draft.ts');
const { adviseDraft, comfort } = await_draft;
const await_synergy = await import('../server/engine/synergy.ts');
const { laneEdge } = await import('../server/engine/matchup.ts');
const { analyzeComp } = await import('../server/engine/comp.ts');

const data = await getStatic();
loadProfiles();
await loadRoleRates();

const noMeta: MetaProvider = {
  snapshot: () => ({ patch: null, matches: 0, updatedAt: null, crawling: false, scope: 'test' }),
  championStats: () => [], championStat: () => null, matchup: () => null, matchups: () => [], duo: () => null, build: () => null, benchmarks: () => null,
};
const key = (id: string) => { const c = data.byId.get(id); assert.ok(c, `champion ${id}`); return c.key; };
const prof = (id: string) => profileFor(data.byId.get(id)!, data.patch);
const slot = (cellId: number, id: string | 0, role: Role | null, isMe = false) => ({ cellId, championId: id ? key(id) : 0, intentId: 0, role, isMe, locked: !isMe });
const state = (over: Partial<DraftState>): DraftState => ({
  source: 'manual', queueId: 420, ranked: true, myRole: 'MIDDLE', allies: [slot(0, 0, 'MIDDLE', true)], enemies: [],
  bans: { ally: [], enemy: [] }, myAction: 'PICKING', timer: null, ...over,
});
const ctx = (player: Array<{ id: string; games: number; wins: number }> = []) => ({
  data, meta: noMeta, nemesis: [],
  player: player.map((p) => ({ championId: key(p.id), games: p.games, wins: p.wins, masteryPoints: 0, avgScore: null })),
});

test('enemy roles are inferred as a distinct assignment', () => {
  const roles = assignRoles(['Zed', 'Malphite', 'Vi', 'Caitlyn', 'Lux'].map((id) => ({ key: key(id), id })));
  assert.equal(roles.get(key('Zed')), 'MIDDLE');
  assert.equal(roles.get(key('Malphite')), 'TOP');
  assert.equal(roles.get(key('Vi')), 'JUNGLE');
  assert.equal(roles.get(key('Caitlyn')), 'BOTTOM');
  assert.equal(roles.get(key('Lux')), 'UTILITY');
});

test('knowledge edges point the well-known way', () => {
  assert.ok(laneEdge(prof('Malphite'), prof('Tryndamere'), 'TOP') > 0, 'Malphite into Tryndamere');
  assert.ok(laneEdge(prof('Teemo'), prof('Garen'), 'TOP') > laneEdge(prof('Garen'), prof('Teemo'), 'TOP'), 'ranged bully into immobile melee');
  assert.ok(laneEdge(prof('Lissandra'), prof('Zed'), 'MIDDLE') > 0, 'point-and-click control into an assassin');
  // Antisymmetry within tolerance: if A is favoured, B is not.
  const ab = laneEdge(prof('Darius'), prof('Kayle'), 'TOP'); const ba = laneEdge(prof('Kayle'), prof('Darius'), 'TOP');
  assert.ok(ab > 0 && ba < 0);
});

test('suggestions offer several options, exclude taken champions and respect the role', () => {
  const s = state({ enemies: [slot(5, 'Zed', null)], bans: { ally: [key('Ahri')], enemy: [key('Lissandra')] }, allies: [slot(0, 0, 'MIDDLE', true), slot(1, 'Darius', 'TOP')] });
  const a = adviseDraft(s, ctx());
  assert.ok(a.picks.length >= 5, 'multiple choices');
  const ids = new Set(a.picks.map((p) => p.championId));
  for (const taken of ['Ahri', 'Lissandra', 'Zed', 'Darius']) assert.ok(!ids.has(key(taken)), `${taken} must not be suggested`);
  assert.equal(a.enemyLanerId, key('Zed'));
  assert.ok(a.picks.every((p) => p.score >= 0 && p.score <= 100 && p.reasons.length > 0));
  assert.ok(a.picks.some((p) => p.tags.includes('COUNTER')));
  assert.ok(a.notes.some((n) => /Win rates are not synced/.test(n)));
});

test('comfort outranks a marginal counter, and practiced champions are tagged', () => {
  assert.ok(comfort({ championId: 1, games: 12, wins: 7, masteryPoints: 150000, avgScore: null }) > 0.8);
  assert.equal(comfort(undefined), 0);
  const a = adviseDraft(state({ enemies: [slot(5, 'Orianna', null)] }), ctx([{ id: 'Viktor', games: 15, wins: 9 }]));
  const viktor = a.picks.find((p) => p.championId === key('Viktor'));
  assert.ok(viktor, 'main is on the list');
  assert.ok(viktor.tags.includes('COMFORT'));
  assert.ok(a.picks.indexOf(viktor) <= 2, 'main ranks near the top');
});

test('team needs shape suggestions: an all-AD team gets magic damage flagged', () => {
  const s = state({ allies: [slot(0, 0, 'MIDDLE', true), slot(1, 'Darius', 'TOP'), slot(2, 'LeeSin', 'JUNGLE'), slot(3, 'Jinx', 'BOTTOM'), slot(4, 'Pyke', 'UTILITY')] });
  const a = adviseDraft(s, ctx());
  assert.ok(a.comp.notes.some((n) => /physical damage/.test(n.text)));
  const top = a.picks.slice(0, 5).map((p) => prof(data.byKey.get(p.championId)!.id).damageType);
  assert.ok(top.filter((d) => d === 'AP').length >= 4, `top picks should be mostly AP, got ${top.join(',')}`);
});

test('bans never include a teammate hover and follow the champion you hover', () => {
  const s = state({ myAction: 'BANNING', allies: [{ ...slot(0, 0, 'TOP', true), intentId: key('Kayle') }, { ...slot(1, 0, 'MIDDLE'), intentId: key('Irelia') }], myRole: 'TOP' });
  const a = adviseDraft(s, ctx());
  assert.equal(a.stage, 'BAN');
  assert.ok(a.bans.length > 0);
  assert.ok(!a.bans.some((b) => b.championId === key('Irelia') || b.championId === key('Kayle')));
  assert.ok(a.bans.some((b) => /Kayle/.test(b.reason)), 'bans explain the threat to the hovered champion');
});

test('a briefing is produced for hover and lock, with and without an opponent', () => {
  const noOpp = adviseDraft(state({ allies: [{ ...slot(0, 0, 'MIDDLE', true), intentId: key('Ahri') }] }), ctx());
  assert.ok(noOpp.brief && noOpp.brief.opponentId === null && noOpp.brief.verdict.label === 'Unknown');
  const locked = adviseDraft(state({ myAction: 'DONE', allies: [{ ...slot(0, 'Ahri', 'MIDDLE', true), locked: true }], enemies: [slot(5, 'Zed', null), slot(6, 'Vi', null)] }), ctx());
  assert.equal(locked.stage, 'LOCKED');
  assert.equal(locked.picks.length, 0);
  const b = locked.brief!;
  assert.equal(b.opponentId, key('Zed'));
  assert.equal(b.phases.length, 3);
  assert.ok(b.respect.length >= 1 && b.respect.every((r) => r.name && r.text));
  assert.ok(b.doThis.length >= 2 && b.asYou.length >= 2 && b.remember.length === 3);
  assert.ok(b.threats.some((t) => t.championId === key('Vi') && t.role === 'JUNGLE'));
});

test('every lane matchup among common picks produces clean text', () => {
  const bad = /undefined|null|NaN|\[object|\.\.|\s,|  /;
  let n = 0;
  for (const role of ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'] as Role[]) {
    const pool = data.champions.filter((c) => profileFor(c, data.patch).roles[0] === role);
    for (const me of pool) {
      for (const opp of pool.slice(0, 12)) {
        if (me === opp) continue;
        const a = adviseDraft(state({ myRole: role, myAction: 'DONE', allies: [{ cellId: 0, championId: me.key, intentId: 0, role, isMe: true, locked: true }], enemies: [{ cellId: 5, championId: opp.key, intentId: 0, role, isMe: false, locked: true }] }), ctx());
        const b = a.brief!;
        const text = [b.gist, ...b.phases.map((p) => p.text), b.yourTrade, b.theirTrade, ...b.doThis, ...b.asYou, ...b.avoid, ...b.remember, ...b.respect.map((r) => r.text)].join(' | ');
        assert.ok(!bad.test(text), `${me.id} vs ${opp.id} (${role}): ${text.match(bad)?.[0]} in "${text.slice(Math.max(0, text.search(bad) - 60), text.search(bad) + 40)}"`);
        n++;
      }
    }
  }
  assert.ok(n > 1000);
});

test('composition read: win condition appears once both teams have three picks', () => {
  const ally = ['Kayle', 'Jinx', 'Lulu'].map(prof); const enemy = ['Renekton', 'LeeSin', 'Draven'].map(prof);
  const c = analyzeComp(ally, enemy, false);
  assert.match(c.winCondition, /outscale/i);
  assert.equal(analyzeComp(ally.slice(0, 2), enemy, false).winCondition, '');
});

test('comfort is role-aware: support games on a champion do not make it a mid pick', async () => {
  const { comfortIn } = await import('../server/engine/draft.ts');
  const lulu = { championId: key('Lulu'), games: 12, wins: 8, masteryPoints: 90000, avgScore: 60, roleGames: { UTILITY: 12 } as const };
  assert.ok(comfortIn(lulu, 'UTILITY') > 0.8);
  assert.ok(comfortIn(lulu, 'MIDDLE') < 0.5, 'mostly-support history counts only partly for mid');
  const player = [lulu, { championId: key('Ahri'), games: 5, wins: 2, masteryPoints: 120000, avgScore: 50, roleGames: { MIDDLE: 5 } as const }];
  const mid = adviseDraft(state({ enemies: [slot(5, 'Malzahar', null)] }), { data, meta: noMeta, nemesis: [], player });
  const ahri = mid.picks.find((p) => p.championId === key('Ahri'));
  assert.ok(ahri?.tags.includes('COMFORT'));
  assert.ok(!mid.picks.find((p) => p.championId === key('Lulu'))?.tags.includes('COMFORT'), 'Lulu is not a comfort pick for mid');
  const supp = adviseDraft(state({ myRole: 'UTILITY', allies: [slot(0, 0, 'UTILITY', true)] }), { data, meta: noMeta, nemesis: [], player });
  assert.ok(supp.picks.find((p) => p.championId === key('Lulu'))?.tags.includes('COMFORT'));
});

test('picking blind: the guide offers hard-to-punish picks and no counters', () => {
  const a = adviseDraft(state({ myRole: 'UTILITY', allies: [slot(0, 0, 'UTILITY', true)] }), ctx([{ id: 'Thresh', games: 12, wins: 7 }]));
  const g = a.guide!;
  assert.equal(g.situation, 'BLIND');
  assert.match(g.headline, /lane opponent has not picked/);
  assert.ok(g.blind.length >= 3 && g.blind.length <= 4, `${g.blind.length} blind picks`);
  assert.equal(g.counters.length, 0);
  // A support is safe blind for its peel and crowd control, not for waveclear: Thresh is one, and it is marked as yours.
  const thresh = g.blind.find((i) => i.championId === key('Thresh'));
  assert.ok(thresh?.yours, 'Thresh is offered as a blind pick you play');
  assert.match(thresh!.reason, /peel|crowd control/);
  assert.ok(!g.blind.some((i) => /waveclear/.test(i.reason)), 'supports are not judged on waveclear');
  for (const i of [...g.blind, ...g.risky]) assert.ok(i.reason.length > 20 && !/undefined|NaN/.test(i.reason), i.reason);
  // Every idea is a regular pick for the role.
  for (const i of g.blind) assert.equal(prof(data.byKey.get(i.championId)!.id).roles.includes('UTILITY'), true, data.byKey.get(i.championId)!.name);
});

test('a counterable comfort pick is flagged as better saved for later', () => {
  const top = { myRole: 'TOP' as Role, allies: [slot(0, 0, 'TOP', true)] };
  const mine = ctx([{ id: 'Malphite', games: 15, wins: 9 }]);
  const a = adviseDraft(state(top), mine);
  const risky = a.guide!.risky.find((i) => i.championId === key('Malphite'));
  assert.ok(risky?.yours, 'Malphite is a risky blind pick');
  assert.match(risky!.reason, /still open/);
  assert.ok(!a.guide!.blind.some((i) => i.championId === key('Malphite')));
  const hover = adviseDraft(state({ ...top, allies: [{ ...slot(0, 0, 'TOP', true), intentId: key('Malphite') }] }), mine);
  assert.ok(hover.guide!.fit.some((f) => f.tone === 'warn' && /easy to answer when picked blind/.test(f.text)));
  // A jungler has no lane to be countered in, so nothing is listed or flagged.
  const jungle = adviseDraft(state({ myRole: 'JUNGLE', allies: [slot(0, 0, 'JUNGLE', true)] }), ctx([{ id: 'Vi', games: 15, wins: 9 }])).guide!;
  assert.deepEqual([jungle.situation, jungle.blind.length, jungle.risky.length], ['BLIND', 0, 0]);
  assert.match(jungle.text, /Junglers do not share a lane/);
});

test('counter-picking: answers to the shown opponent, your own champions first', () => {
  const a = adviseDraft(state({ enemies: [slot(5, 'Zed', null)] }), ctx([{ id: 'Lissandra', games: 10, wins: 6 }]));
  const g = a.guide!;
  assert.equal(g.situation, 'COUNTER');
  assert.match(g.headline, /Zed is showing as your lane opponent/);
  assert.equal(g.blind.length, 0);
  assert.ok(g.counters.length >= 2);
  for (const i of g.counters) assert.deepEqual(i.with, [key('Zed')]);
  assert.equal(g.counters[0].championId, key('Lissandra'), 'the counter you play is listed first');
  assert.ok(g.counters[0].yours);
  // No more than two ideas share one reason, so the list teaches more than one way to win the lane.
  const byReason = new Map<string, number>();
  for (const i of g.counters) byReason.set(i.reason, (byReason.get(i.reason) ?? 0) + 1);
  assert.ok([...byReason.values()].every((n) => n <= 2));

  const jungle = adviseDraft(state({ myRole: 'JUNGLE', allies: [slot(0, 0, 'JUNGLE', true)], enemies: [slot(5, 'Graves', null)] }), ctx());
  assert.match(jungle.guide!.headline, /Graves is showing as the enemy jungler/);
  const full = adviseDraft(state({ enemies: [slot(5, 'Zed', null), slot(6, 'Garen', null), slot(7, 'LeeSin', null), slot(8, 'Jinx', null), slot(9, 'Thresh', null)] }), ctx());
  assert.equal(full.guide!.situation, 'LAST_PICK');
});

test('bot lane is read as a 2v2: the other enemy in the lane counts', () => {
  const a = adviseDraft(state({ myRole: 'UTILITY', allies: [slot(0, 0, 'UTILITY', true)], enemies: [slot(5, 'Caitlyn', null)] }), ctx());
  const g = a.guide!;
  assert.equal(g.situation, 'BLIND', 'the enemy support has not shown');
  assert.match(g.text, /Caitlyn is already showing in your lane/);
  assert.ok(g.counters.length > 0 && g.counters.every((i) => i.with.includes(key('Caitlyn'))));
  assert.ok(a.picks.every((p) => p.parts.matchup !== null), 'the visible enemy carry informs every pick');
});

test('synergy: lane partner, jungler and team shape the suggestions', () => {
  const sup = (adc: string) => adviseDraft(state({ myRole: 'UTILITY', allies: [slot(0, 0, 'UTILITY', true), slot(1, adc, 'BOTTOM')] }), ctx());
  const idea = (g: NonNullable<ReturnType<typeof sup>['guide']>, id: string) => g.synergies.find((i) => i.championId === key(id));
  const draven = sup('Draven').guide!;
  assert.ok(draven.synergies.some((i) => i.label === 'Kill lane' && i.with.includes(key('Draven'))));
  const jinx = sup('Jinx').guide!;
  assert.ok(jinx.synergies.some((i) => i.label === 'Protect the carry'));
  assert.ok(!jinx.synergies.some((i) => i.label === 'Kill lane'), 'an engage support does not suit a carry that wants to scale');
  assert.equal(idea(jinx, 'Leona'), undefined);

  const { pairSynergy, teamSynergy } = await_synergy;
  const member = (id: string, role: Role) => ({ champ: data.byId.get(id)!, profile: prof(id), role });
  const kill = pairSynergy(member('Leona', 'UTILITY'), member('Draven', 'BOTTOM'));
  assert.equal(kill.kind, 'LANE');
  assert.ok(kill.score >= 0.5 && /Leona starts the fight and Draven/.test(kill.text));
  // The read is the same from either seat.
  assert.equal(pairSynergy(member('Draven', 'BOTTOM'), member('Leona', 'UTILITY')).text, kill.text);
  const mixed = pairSynergy(member('Leona', 'UTILITY'), member('Jinx', 'BOTTOM'));
  assert.ok(mixed.score < 0 && mixed.label === 'Mixed plans');
  const gank = pairSynergy(member('Lissandra', 'MIDDLE'), member('JarvanIV', 'JUNGLE'));
  assert.equal(gank.kind, 'JUNGLE');
  assert.ok(gank.score > 0);
  assert.equal(teamSynergy(member('Leona', 'UTILITY'), []).score, null, 'nothing to pair with yet');

  // Sampled results for the pair are blended in and quoted.
  const withData: MetaProvider = { ...noMeta, duo: (c, r, p, pr) => ({ championId: c, role: r, partnerId: p, partnerRole: pr, games: 60, wins: 39, winRate: 0.62 }) };
  const sampled = pairSynergy(member('Leona', 'UTILITY'), member('Jinx', 'BOTTOM'), withData);
  assert.ok(sampled.score > mixed.score);
  assert.match(sampled.text, /62% together over 60 sampled games/);

  // Locked in: the guide keeps only how your pick fits.
  const locked = adviseDraft(state({ myRole: 'UTILITY', myAction: 'DONE', allies: [{ ...slot(0, 'Lulu', 'UTILITY', true), locked: true }, slot(1, 'Jinx', 'BOTTOM')] }), ctx());
  assert.equal(locked.guide!.situation, 'LOCKED');
  assert.ok(locked.guide!.fit.some((f) => f.tone === 'good' && /Lulu keeps Jinx alive/.test(f.text)));
  assert.deepEqual([locked.guide!.blind, locked.guide!.counters, locked.guide!.synergies], [[], [], []]);
});

test('sampled matchups decide how risky a blind pick is once there are enough of them', () => {
  const { blindSpread } = await_draft;
  const row = (opponentId: number, games: number, winRate: number) => ({ championId: 1, opponentId, role: 'MIDDLE' as Role, games, wins: Math.round(games * winRate), winRate });
  assert.equal(blindSpread([row(2, 20, 0.5), row(3, 5, 0.3)]), null, 'too few sampled lanes');
  const safe = blindSpread([row(2, 40, 0.52), row(3, 40, 0.49), row(4, 7, 0.2)])!;
  assert.deepEqual([safe.score, safe.badShare, safe.worst.length], [1, 0, 0]);
  const risky = blindSpread([row(2, 40, 0.52), row(3, 30, 0.42), row(4, 30, 0.44)])!;
  assert.ok(risky.score < -0.9 && risky.badShare === 0.6);
  assert.deepEqual(risky.worst.map((m) => m.opponentId), [3, 4]);
});
