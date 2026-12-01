import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RiotApiError, RiotClient, accountRegion, matchRegion } from './client.ts';

type Reply = { status: number; body?: unknown; headers?: Record<string, string> } | Error;

function setup(replies: Reply[], key = 'RGAPI-test-key', platform = 'euw1') {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  let t = 0;
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), headers: init?.headers as Record<string, string> });
    const r = replies.shift() ?? { status: 200, body: {} };
    if (r instanceof Error) throw r;
    return new Response(r.body === undefined ? '' : JSON.stringify(r.body), { status: r.status, headers: r.headers });
  }) as unknown as typeof fetch;
  const client = new RiotClient({
    apiKey: () => key,
    platform: () => platform,
    fetchImpl,
    now: () => t,
    sleep: async (ms: number) => { t += ms; },
  });
  return { client, calls };
}

test('regional routing', () => {
  assert.equal(matchRegion('na1'), 'americas');
  assert.equal(matchRegion('EUW1'), 'europe');
  assert.equal(matchRegion('kr'), 'asia');
  assert.equal(matchRegion('vn2'), 'sea');
  assert.equal(accountRegion('oc1'), 'asia');
  assert.equal(accountRegion('tr1'), 'europe');
});

test('builds URLs on the right hosts and sends the key only as a header', async () => {
  const { client, calls } = setup([
    { status: 200, body: { puuid: 'p', gameName: 'A B', tagLine: 'EUW' } },
    { status: 200, body: ['EUW1_1', 'EUW1_2'] },
    { status: 200, body: { metadata: {} } },
    { status: 200, body: [] },
  ]);
  await client.accountByRiotId('A B', 'EUW');
  const ids = await client.matchIds('p', { queue: 420, count: 5, startTime: 1_700_000_000_000 });
  await client.match('NA1_9');
  await client.championMasteries('p', 3);
  assert.deepEqual(ids, ['EUW1_1', 'EUW1_2']);
  assert.equal(calls[0].url, 'https://europe.api.riotgames.com/riot/account/v1/accounts/by-riot-id/A%20B/EUW');
  assert.equal(calls[1].url, 'https://europe.api.riotgames.com/lol/match/v5/matches/by-puuid/p/ids?queue=420&count=5&startTime=1700000000');
  assert.equal(calls[2].url, 'https://americas.api.riotgames.com/lol/match/v5/matches/NA1_9', 'match routed by id prefix');
  assert.equal(calls[3].url, 'https://euw1.api.riotgames.com/lol/champion-mastery/v4/champion-masteries/by-puuid/p/top?count=3');
  assert.equal(calls[0].headers['X-Riot-Token'], 'RGAPI-test-key');
  for (const c of calls) assert.ok(!c.url.includes('RGAPI'));
});

test('error kinds', async () => {
  const noKey = setup([], '');
  await assert.rejects(noKey.client.summonerByPuuid('p'), (e: any) => e instanceof RiotApiError && e.kind === 'NO_KEY');
  assert.equal(noKey.calls.length, 0);

  const { client } = setup([{ status: 403 }, { status: 401 }, { status: 404 }, { status: 400 }]);
  await assert.rejects(client.summonerByPuuid('p'), (e: any) => e.kind === 'KEY_INVALID' && e.status === 403 && !String(e.message).includes('RGAPI'));
  await assert.rejects(client.summonerByPuuid('p'), (e: any) => e.kind === 'KEY_INVALID' && e.status === 401);
  await assert.rejects(client.match('EUW1_1'), (e: any) => e.kind === 'NOT_FOUND');
  await assert.rejects(client.match('EUW1_1'), (e: any) => e.kind === 'SERVER' && e.status === 400);
});

test('retries 429 and 5xx a bounded number of times', async () => {
  const ok = setup([
    { status: 429, headers: { 'Retry-After': '2', 'X-Rate-Limit-Type': 'application' } },
    { status: 503 },
    { status: 200, body: { puuid: 'p', profileIconId: 1, summonerLevel: 30 } },
  ]);
  const s = await ok.client.summonerByPuuid('p');
  assert.equal(s.summonerLevel, 30);
  assert.equal(ok.calls.length, 3);

  const bad = setup(Array.from({ length: 10 }, () => ({ status: 500 })));
  await assert.rejects(bad.client.summonerByPuuid('p'), (e: any) => e.kind === 'SERVER' && e.status === 500);
  assert.equal(bad.calls.length, 4); // 1 + 3 retries

  const limited = setup(Array.from({ length: 10 }, () => ({ status: 429, headers: { 'Retry-After': '1' } })));
  await assert.rejects(limited.client.summonerByPuuid('p'), (e: any) => e.kind === 'RATE_LIMITED');

  const net = setup(Array.from({ length: 10 }, () => new TypeError('fetch failed')));
  await assert.rejects(net.client.summonerByPuuid('p'), (e: any) => e.kind === 'NETWORK');
});

test('keyStatus', async () => {
  assert.equal(await setup([], '').client.keyStatus(), 'missing');
  assert.equal(await setup([{ status: 200, body: { id: 'EUW1' } }]).client.keyStatus(), 'ok');
  assert.equal(await setup([{ status: 403 }]).client.keyStatus(), 'invalid');
  assert.equal(await setup([new TypeError('x'), new TypeError('x')]).client.keyStatus(), 'unreachable');
});
