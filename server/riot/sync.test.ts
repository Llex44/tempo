import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.TEMPO_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tempo-sync-'));
const { syncPlayerGames, fetchGame } = await import('./sync.ts');
const { RiotApiError } = await import('./client.ts');
const { rawMatch } = await import('./testFixtures.ts');
const { getGame, hasGame } = await import('../store/games.ts');

const tl = { info: { frames: [{ timestamp: 0, participantFrames: {}, events: [] }] } };

function fakeClient(matches: Record<string, any>, opts: { notFoundTimes?: number } = {}) {
  const calls: string[] = [];
  let notFound = opts.notFoundTimes ?? 0;
  const client = {
    matchIds: async () => Object.keys(matches),
    match: async (id: string) => {
      calls.push(`match ${id}`);
      if (notFound > 0) { notFound--; throw new RiotApiError('NOT_FOUND', 404, 'nf'); }
      if (!matches[id]) throw new RiotApiError('NOT_FOUND', 404, 'nf');
      return matches[id];
    },
    timeline: async (id: string) => { calls.push(`timeline ${id}`); return tl; },
  };
  return { client: client as any, calls };
}

test('syncPlayerGames stores new SR games with timelines and skips the rest', async () => {
  const matches = {
    'EUW1_10': rawMatch({ id: 'EUW1_10' }),
    'EUW1_11': rawMatch({ id: 'EUW1_11', queueId: 450 }), // ARAM
    'EUW1_12': rawMatch({ id: 'EUW1_12', queueId: 400 }),
  };
  const { client, calls } = fakeClient(matches);
  const progress: Array<[number, number]> = [];
  const r = await syncPlayerGames(client, 'me', { onProgress: (d, t) => progress.push([d, t]) });
  assert.deepEqual(r, { added: 2, checked: 3 });
  assert.ok(hasGame('EUW1_10', true));
  assert.ok(!hasGame('EUW1_11'));
  assert.ok(!calls.includes('timeline EUW1_11'), 'no timeline for non-SR');
  assert.deepEqual(progress.at(-1), [3, 3]);

  // Second run: nothing new is fetched (the ARAM id is remembered as skipped).
  calls.length = 0;
  const again = await syncPlayerGames(client, 'me');
  assert.deepEqual(again, { added: 0, checked: 3 });
  assert.deepEqual(calls, []);
});

test('fetchGame retries a just-finished match that still 404s', async () => {
  const { client, calls } = fakeClient({ 'EUW1_20': rawMatch({ id: 'EUW1_20' }) }, { notFoundTimes: 2 });
  const slept: number[] = [];
  const g = await fetchGame(client, 'me', 'EUW1_20', { delaysMs: [1, 2, 3], sleep: async (ms) => { slept.push(ms); } });
  assert.equal(g.id, 'EUW1_20');
  assert.ok(g.timeline);
  assert.deepEqual(slept, [1, 2]);
  assert.equal(calls.filter((c) => c.startsWith('match')).length, 3);
  assert.ok(getGame('EUW1_20'));

  const missing = fakeClient({});
  await assert.rejects(fetchGame(missing.client, 'me', 'EUW1_404', { delaysMs: [1], sleep: async () => {} }), (e: any) => e.kind === 'NOT_FOUND');
});
