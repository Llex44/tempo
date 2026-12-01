import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.TEMPO_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tempo-meta-crawler-'));
const { MetaCrawler, patchIsRecent, samplerPace, SAMPLE_ENOUGH } = await import('./crawler.ts');
const { MetaStore, BLEND_UNTIL } = await import('./store.ts');
const { RiotApiError } = await import('../riot/client.ts');
const { rawMatch } = await import('../riot/testFixtures.ts');
const { kvGet } = await import('../db.ts');

/** A small world: each match has the seed's lobby mates; every player shares some matches. */
function world() {
  const matches: Record<string, any> = {};
  const byPlayer: Record<string, string[]> = {};
  const add = (id: string, puuids: string[], extra: Record<string, unknown> = {}) => {
    matches[id] = rawMatch({ id, puuids, ...extra });
    for (const p of puuids) (byPlayer[p] ??= []).push(id);
  };
  const lobby = (k: number) => Array.from({ length: 10 }, (_, i) => `u${(k * 7 + i) % 30}`);
  for (let k = 0; k < 12; k++) add(`EUW1_${100 + k}`, lobby(k));
  add('EUW1_old', lobby(1), { gameVersion: '16.18.1' });
  add('EUW1_flex', lobby(2), { queueId: 440 });
  return { matches, byPlayer };
}

function fakeClient(w: ReturnType<typeof world>, fail?: (call: number) => Error | null) {
  const fetched: string[] = [];
  const priorities = new Set<string>();
  let call = 0;
  return {
    fetched,
    priorities,
    client: {
      matchIds: async (puuid: string, q: any, priority?: string) => {
        priorities.add(priority ?? 'interactive');
        assert.equal(q.queue, 420);
        const err = fail?.(++call);
        if (err) throw err;
        return w.byPlayer[puuid] ?? [];
      },
      match: async (id: string, priority?: string) => {
        priorities.add(priority ?? 'interactive');
        fetched.push(id);
        return w.matches[id];
      },
    } as any,
  };
}

test('patchIsRecent', () => {
  assert.equal(patchIsRecent('16.22', null), true);
  assert.equal(patchIsRecent('16.22', '16.23'), true);
  assert.equal(patchIsRecent('16.21', '16.23'), false);
  assert.equal(patchIsRecent('16.24', '17.1'), true);
  assert.equal(patchIsRecent('16.10', '17.1'), false);
});

test('crawls from the seed, dedupes, skips other queues and old patches, persists a frontier without names', async () => {
  const store = new MetaStore({ isCompletedItem: () => true });
  store.reset();
  const w = world();
  // EUW1_old (16.18) is listed after 16.22 matches, so it is older than newest − 1 when reached.
  const { client, fetched, priorities } = fakeClient(w);
  const crawler = new MetaCrawler(client, store, { random: () => 0.5 });
  crawler.start('u0');
  assert.equal(crawler.status().running, true);
  assert.equal(store.snapshot().crawling, true);
  await crawler.whenIdle();

  const st = crawler.status();
  assert.equal(st.running, false);
  assert.equal(st.lastError, null);
  assert.equal(st.ingestedThisSession, 12);
  assert.equal(store.snapshot().matches, 12);
  assert.equal(store.snapshot().crawling, false);
  assert.equal(new Set(fetched).size, fetched.length, 'each match fetched once');
  assert.ok(!store.has('EUW1_flex'));
  assert.ok(!store.has('EUW1_old'));
  assert.deepEqual([...priorities], ['background']);

  const frontier = kvGet<string[]>('meta.crawlFrontier');
  assert.ok(Array.isArray(frontier));
  for (const p of frontier!) assert.match(p, /^u\d+$/);

  // A second session finds nothing new and fetches nothing.
  fetched.length = 0;
  crawler.start('u0');
  await crawler.whenIdle();
  assert.equal(crawler.status().ingestedThisSession, 0);
  assert.deepEqual(fetched, []);
});

test('stops at the session budget', async () => {
  const store = new MetaStore({ isCompletedItem: () => true });
  store.reset();
  const { client } = fakeClient(world());
  const crawler = new MetaCrawler(client, store, { budget: 3 });
  crawler.start('u5');
  await crawler.whenIdle();
  assert.equal(crawler.status().ingestedThisSession, 3);
  assert.equal(store.snapshot().matches, 3);
});

test('stops quietly on an invalid key and backs off on other errors', async () => {
  const store = new MetaStore({ isCompletedItem: () => true });
  store.reset();
  const bad = fakeClient(world(), () => new RiotApiError('KEY_INVALID', 403, 'Riot API key rejected (403)'));
  const c1 = new MetaCrawler(bad.client, store);
  c1.start('u0');
  await c1.whenIdle();
  assert.equal(c1.status().running, false);
  assert.match(c1.status().lastError!, /rejected/);

  const slept: number[] = [];
  const flaky = fakeClient(world(), (n) => (n <= 2 ? new RiotApiError('SERVER', 503, 'Riot API error 503') : null));
  const c2 = new MetaCrawler(flaky.client, store, { sleep: async (ms) => { slept.push(ms); } });
  c2.start('u0');
  await c2.whenIdle();
  assert.deepEqual(slept, [5000, 10000]);
  assert.equal(c2.status().ingestedThisSession, 12);
});

test('stop() ends a running session', async () => {
  const store = new MetaStore({ isCompletedItem: () => true });
  store.reset();
  const w = world();
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const client = {
    matchIds: async () => { await gate; return w.byPlayer.u0; },
    match: async (id: string) => w.matches[id],
  } as any;
  const crawler = new MetaCrawler(client, store);
  crawler.start('u0');
  crawler.stop();
  release();
  await crawler.whenIdle();
  assert.equal(crawler.status().running, false);
  assert.equal(crawler.status().ingestedThisSession, 0);
});

test('pauses between requests (champion select, a game in progress) and carries on where it stopped', async () => {
  const store = new MetaStore({ isCompletedItem: () => true });
  store.reset();
  const fake = fakeClient(world());
  const fetched = fake.fetched;
  // Requests take a moment, as real ones do, so the pause lands mid-session.
  const slow = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const client = { matchIds: async (...a: any[]) => { await slow(5); return fake.client.matchIds(...a); }, match: async (...a: any[]) => { await slow(5); return fake.client.match(...a); } } as any;
  const crawler = new MetaCrawler(client, store, { random: () => 0.5 });
  crawler.start('u0');
  // Wait for the first request rather than a fixed time: timers stretch when the whole suite runs in parallel.
  while (fetched.length === 0) await slow(1);
  assert.ok(fetched.length < 12);
  crawler.setPaused(true);
  assert.equal(crawler.status().paused, true);
  assert.equal(store.snapshot().crawling, false);
  const sentBefore = fetched.length;
  await new Promise((r) => setTimeout(r, 30));
  // At most the request that was already on its way when the pause came.
  assert.ok(fetched.length <= sentBefore + 1, `sent ${fetched.length - sentBefore} requests while paused`);
  assert.equal(crawler.status().running, true);

  crawler.setPaused(false);
  assert.equal(store.snapshot().crawling, true);
  await crawler.whenIdle();
  assert.equal(crawler.status().ingestedThisSession, 12);
  assert.equal(new Set(fetched).size, fetched.length, 'nothing fetched twice across the pause');
});

test('a pause that starts before the session holds it, and stop() ends a paused session', async () => {
  const store = new MetaStore({ isCompletedItem: () => true });
  store.reset();
  const { client, fetched } = fakeClient(world());
  const crawler = new MetaCrawler(client, store);
  crawler.setPaused(true);
  crawler.start('u0');
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(fetched, []);
  crawler.stop();
  await crawler.whenIdle();
  assert.equal(crawler.status().running, false);
});

test('slows down as the sample for the newest patch grows', async () => {
  assert.equal(samplerPace(0), 0);
  assert.equal(samplerPace(BLEND_UNTIL - 1), 0);
  assert.ok(samplerPace(BLEND_UNTIL) > 0);
  assert.ok(samplerPace(SAMPLE_ENOUGH) > samplerPace(BLEND_UNTIL));

  const store = new MetaStore({ isCompletedItem: () => true });
  store.reset();
  const slept: number[] = [];
  const sizes: number[] = [];
  const { client } = fakeClient(world());
  const crawler = new MetaCrawler(client, store, {
    budget: 4,
    pace: (n) => { sizes.push(n); return n >= 2 ? 1000 : 0; },
    sleep: async (ms) => { slept.push(ms); },
  });
  crawler.start('u0');
  await crawler.whenIdle();
  assert.equal(crawler.status().ingestedThisSession, 4);
  assert.equal(sizes[0], 0, 'the pace reads the live sample size');
  assert.ok(slept.length >= 2 && slept.every((ms) => ms === 1000));
});
