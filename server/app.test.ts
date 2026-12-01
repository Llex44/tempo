import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.TEMPO_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tempo-app-'));
const repoCache = path.resolve(import.meta.dirname, '..', 'data', 'cache');
if (fs.existsSync(repoCache)) fs.cpSync(repoCache, path.join(process.env.TEMPO_DATA_DIR, 'cache'), { recursive: true });

const { App, DEMO_PUUID } = await import('./app.ts');
const { listGames } = await import('./store/games.ts');
const { buildTrends } = await import('./engine/trends.ts');
import type { ClientStatus, Debrief, GameRecord } from '../shared/types.ts';

// The demo history (20 generated games with timelines) stands in for a player's games; init() only reads local files.
const app = new App();
await app.init();

/** Counts JSON.parse calls on full game records (they are the only strings that carry a timeline). */
function fullRecordParses(fn: () => void): number {
  const parse = JSON.parse;
  let n = 0;
  JSON.parse = ((text: string, reviver?: any) => { if (typeof text === 'string' && text.includes('"timeline":')) n++; return parse(text, reviver); }) as typeof JSON.parse;
  try { fn(); } finally { JSON.parse = parse; }
  return n;
}

test('status() counts games without reading them', () => {
  assert.equal(app.puuid, DEMO_PUUID);
  let status: ReturnType<typeof app.status> | undefined;
  assert.equal(fullRecordParses(() => { status = app.status(); }), 0);
  assert.equal(status!.games, 20);
});

test('game list, trends and goal history match a computation from the full records', () => {
  // Reference: a fresh App (empty caches), everything computed straight from the full records, as before.
  const ref = new App();
  const full = listGames(DEMO_PUUID, 40);
  const debriefs = full.map((g) => (g.remake ? null : ref.debrief(g)));
  const expectedSummaries = full.map((g, i) => ref.summary(g, debriefs[i])).filter(Boolean);
  const entries = full.map((game, i) => ({ game, debrief: debriefs[i] })).filter((e): e is { game: GameRecord; debrief: Debrief } => !!e.debrief);
  const expectedTrends = buildTrends(entries, DEMO_PUUID);

  assert.deepEqual(app.summaries(), expectedSummaries);
  assert.deepEqual(app.trends(), expectedTrends);
  const history = app.goalHistory();
  for (const [goalId, rows] of Object.entries(history)) {
    assert.deepEqual(rows.map((r) => r.gameId), [...entries].reverse().filter((e) => e.debrief.goalResults.some((g) => g.goalId === goalId)).map((e) => e.game.id));
  }
});

test('once debriefed, lists, trends and draft history do not read full records again', () => {
  app.trends(); app.summaries(); app.goalHistory();
  const state = { source: 'manual' as const, queueId: null, ranked: false, myRole: 'MIDDLE' as const, allies: [{ cellId: 0, championId: 0, intentId: 0, role: 'MIDDLE' as const, isMe: true, locked: false }], enemies: [], bans: { ally: [], enemy: [] }, myAction: 'PICKING' as const, timer: null };
  app.advise(state);
  assert.equal(fullRecordParses(() => { app.summaries(); app.trends(); app.goalHistory(); app.advise(state); app.advise(state); app.status(); }), 0);
});

test('a new goal is reflected in trends (derived results are not kept past a change)', () => {
  const before = app.trends();
  app.saveGoals([{ id: 'g1', metric: 'deaths', comparator: 'lte', target: 4, label: 'Die 4 times or fewer', createdAt: 1, active: true }]);
  const after = app.trends();
  assert.notEqual(after, before);
  assert.ok(Object.keys(app.goalHistory()).includes('g1'));
  app.saveGoals([]);
});

test('the sampler is held from champion select until the game is over', () => {
  const crawler = app.crawler as unknown as { paused: boolean };
  const enter = (phase: ClientStatus['phase']) => app.lcu.emit('status', { connected: true, phase, player: null } satisfies ClientStatus);
  for (const [p, paused] of [['LOBBY', false], ['CHAMP_SELECT', true], ['GAME_START', true], ['IN_PROGRESS', true], ['WAITING_FOR_STATS', true], ['END_OF_GAME', false], ['NONE', false]] as const) {
    enter(p);
    assert.equal(crawler.paused, paused, p);
  }
});
