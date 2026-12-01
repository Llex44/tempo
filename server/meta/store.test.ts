import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.TEMPO_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tempo-meta-store-'));
const { MetaStore, shrink, tierFor, comparePatch } = await import('./store.ts');
const { normalizeMatch } = await import('../riot/normalize.ts');
const { rawMatch } = await import('../riot/testFixtures.ts');

let n = 0;
/** Blue: champs 1..5, red: 6..10 unless given. */
function game(opts: { bans?: { 100?: number[]; 200?: number[] }; patch?: string; blueWins?: boolean; champs?: number[]; queueId?: number; durationSec?: number; overrides?: Record<number, Record<string, unknown>> } = {}) {
  return normalizeMatch(rawMatch({
    id: `EUW1_${++n}`,
    gameVersion: `${opts.patch ?? '16.22'}.1.1`,
    blueWins: opts.blueWins ?? true,
    champs: opts.champs,
    queueId: opts.queueId,
    durationSec: opts.durationSec,
    overrides: opts.overrides,
    bans: opts.bans,
  }));
}

const newStore = () => {
  const s = new MetaStore({ isCompletedItem: (id) => id >= 3000 && id !== 3340, now: () => 1234 });
  s.reset();
  return s;
};

test('helpers', () => {
  assert.equal(shrink(0, 0, 30), 0.5);
  assert.ok(Math.abs(shrink(60, 100, 30) - 75 / 130) < 1e-12);
  assert.equal(comparePatch('16.3', '16.23') < 0, true);
  assert.equal(comparePatch('17.1', '16.24') > 0, true);
  assert.equal(tierFor(0.56, 1000), 'S');
  assert.equal(tierFor(0.56, 10), 'B');
  assert.equal(tierFor(0.40, 10), 'C');
  assert.equal(tierFor(0.40, 1000), 'D');
});

test('ingest validates and dedupes', () => {
  const s = newStore();
  const g = game();
  assert.equal(s.ingest(g), true);
  assert.equal(s.ingest(g), false, 'already ingested');
  assert.equal(s.has(g.id), true);
  assert.equal(s.ingest(game({ durationSec: 200 })), false, 'remake');
  assert.equal(s.ingest(game({ queueId: 400 })), false, 'not ranked solo');
  assert.equal(s.ingest(game({ queueId: 400 }), { anyQueue: true }), true, 'allowed when told');
  assert.equal(s.ingest(game({ overrides: { 3: { teamPosition: '', individualPosition: '' } } })), false, 'missing role');
  assert.equal(s.ingest(game({ overrides: { 3: { teamPosition: 'TOP' } } })), false, 'duplicate role');
  assert.deepEqual(s.snapshot(), { patch: '16.22', matches: 2, updatedAt: 1234, crawling: false, scope: s.snapshot().scope });
  s.setCrawling(true);
  assert.equal(s.snapshot().crawling, true);
});

test('champion stats, shrinkage, bans, matchups and builds', () => {
  const s = newStore();
  // 10 games, champ 1 (blue TOP) wins 7, vs champ 6 (red TOP).
  for (let i = 0; i < 10; i++) assert.ok(s.ingest(game({ blueWins: i < 7 })));
  const st = s.championStat(1, 'TOP')!;
  assert.equal(st.games, 10);
  assert.equal(st.wins, 7);
  assert.ok(Math.abs(st.winRate - (7 + 15) / (10 + 30)) < 1e-12);
  assert.equal(st.pickRate, 1);
  assert.equal(st.banRate, 0);
  assert.equal(st.tier, 'B', 'few games: clamped to B');
  assert.equal(s.championStat(1, 'MIDDLE'), null);

  const bans = s.championStat(1, 'TOP');
  assert.ok(bans);
  const top = s.championStats('TOP');
  assert.deepEqual(top.map((x) => x.championId), [1, 6]);
  const red = top[1];
  assert.equal(red.tier, 'C', 'losing side clamped to C');

  const mu = s.matchup(1, 6, 'TOP')!;
  assert.equal(mu.games, 10);
  assert.ok(Math.abs(mu.winRate - (7 + 10) / (10 + 20)) < 1e-12);
  assert.equal(s.matchup(6, 1, 'TOP')!.wins, 3);
  assert.equal(s.matchup(1, 7, 'TOP'), null);

  const b = s.build(1, 'TOP')!;
  assert.equal(b.games, 10);
  // Fixture items: 3031, 1055, 3006, 3072, 3340 → completed by the injected predicate: 3031, 3006, 3072.
  assert.deepEqual(b.items.map((i) => i.itemId).sort(), [3006, 3031, 3072]);
  assert.equal(b.items[0].pickRate, 1);
  assert.deepEqual(b.keystones.map((k) => k.perkId), [8005]);
  assert.deepEqual(b.summonerSpells, [{ spells: [4, 14], pickRate: 1 }]);

  // Bans: fixture bans 11 (blue) and 12 (red) every game.
  const s2 = newStore();
  s2.ingest(game({ champs: [11, 2, 3, 4, 5, 6, 7, 8, 9, 10], bans: { 100: [13], 200: [14] } }));
  s2.ingest(game({ bans: { 100: [11], 200: [11] } })); // banned by both teams counts once
  assert.equal(s2.championStat(11, 'TOP')!.games, 1);
  assert.equal(s2.championStat(11, 'TOP')!.banRate, 0.5);
});

test('patch blending and newest patch selection', () => {
  const s = newStore();
  // Previous patch: champ 1 wins all 20.
  for (let i = 0; i < 20; i++) s.ingest(game({ patch: '16.9', blueWins: true }));
  // New patch (numerically larger minor): champ 1 loses all 10.
  for (let i = 0; i < 10; i++) s.ingest(game({ patch: '16.10', blueWins: false }));
  assert.equal(s.snapshot().patch, '16.10');
  assert.equal(s.snapshot().matches, 10);
  const st = s.championStat(1, 'TOP')!;
  // games = 10 + 0.4 × 20 = 18, wins = 0 + 0.4 × 20 = 8
  assert.equal(st.games, 18);
  assert.equal(st.wins, 8);
  assert.ok(Math.abs(st.winRate - (8 + 15) / (18 + 30)) < 1e-12);
  assert.ok(Math.abs(st.pickRate - 1) < 1e-12);
  const mu = s.matchup(1, 6, 'TOP')!;
  assert.equal(mu.games, 18);
});

test('benchmarks need 50 samples and compute mean / sd', () => {
  const s = newStore();
  for (let i = 0; i < 24; i++) s.ingest(game({ patch: '16.20', durationSec: 1200 }));
  assert.equal(s.benchmarks('MIDDLE'), null, '48 player-games');
  s.ingest(game({ patch: '16.20', durationSec: 1200, overrides: { 2: { deaths: 12 }, 7: { deaths: 12 } } }));
  const b = s.benchmarks('MIDDLE')!;
  assert.equal(b.sample, 50); // 25 games × 2 mid laners
  // cs 200 over 20 minutes → 10 / min for everyone.
  assert.ok(Math.abs(b.metrics.csPerMin.mean - 10) < 1e-9);
  assert.ok(b.metrics.csPerMin.sd < 1e-6);
  assert.ok(Math.abs(b.metrics.goldPerMin.mean - 550) < 1e-9);
  assert.ok(Math.abs(b.metrics.csAt10.mean - 70) < 1e-9);
  // Team damage = 5 × 15000 → share 0.2; team kills 10 → KP (2+4)/10 = 0.6.
  assert.ok(Math.abs(b.metrics.damageShare.mean - 0.2) < 1e-9);
  assert.ok(Math.abs(b.metrics.killParticipation.mean - 0.6) < 1e-9);
  // deaths: 48 × 2, 2 × 12, sd = sqrt(E[x²] − mean²)
  const mean = (48 * 2 + 2 * 12) / 50;
  const sd = Math.sqrt((48 * 4 + 2 * 144) / 50 - mean * mean);
  assert.ok(Math.abs(b.metrics.deaths.mean - mean) < 1e-9);
  assert.ok(Math.abs(b.metrics.deaths.sd - sd) < 1e-9);
  assert.equal(b.metrics.controlWards.mean, 2);
  assert.equal(b.metrics.wardsKilled.mean, 3);
  assert.ok(Math.abs(b.metrics.visionPerMin.mean - 1.25) < 1e-9);
  assert.ok(Math.abs(b.metrics.damagePerMin.mean - 750) < 1e-9);
});

test('lane pairings and the full list of a champion\'s matchups', () => {
  const s = newStore();
  // Blue: 1 top, 2 jungle, 3 mid, 4 bot, 5 support. Three games, blue wins two.
  for (const blueWins of [true, true, false]) s.ingest(game({ blueWins }));
  const duo = s.duo(5, 'UTILITY', 4, 'BOTTOM');
  assert.deepEqual([duo?.games, duo?.wins], [3, 2]);
  assert.ok(Math.abs(duo!.winRate - shrink(2, 3, 20)) < 1e-12);
  assert.deepEqual([s.duo(4, 'BOTTOM', 5, 'UTILITY')?.games, s.duo(2, 'JUNGLE', 3, 'MIDDLE')?.wins, s.duo(3, 'MIDDLE', 2, 'JUNGLE')?.games], [3, 2, 3]);
  assert.equal(s.duo(1, 'TOP', 3, 'MIDDLE'), null, 'top and mid do not share a lane');
  assert.equal(s.duo(5, 'UTILITY', 9, 'BOTTOM'), null, 'the enemy carry is not a partner');

  s.ingest(game({ champs: [1, 2, 3, 4, 5, 6, 7, 8, 9, 11] }));
  const list = s.matchups(5, 'UTILITY').sort((a, b) => a.opponentId - b.opponentId);
  assert.deepEqual(list.map((m) => [m.opponentId, m.games, m.wins]), [[10, 3, 2], [11, 1, 1]]);
  assert.deepEqual(s.matchups(99, 'UTILITY'), []);
  s.reset();
  assert.deepEqual(s.matchups(5, 'UTILITY'), [], 'the cache is cleared with the data');
  assert.equal(s.duo(5, 'UTILITY', 4, 'BOTTOM'), null);
});
