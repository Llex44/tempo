import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LcuService, mapPhase, regionToPlatform, toIdentity } from './service.ts';
import type { LcuClient, LcuEvent, SubscribeOptions } from './client.ts';
import type { ClientStatus, DraftState } from '../../shared/types.ts';

const tick = () => new Promise((r) => setTimeout(r, 5));

function fakeClient(responses: Record<string, unknown>) {
  const state = {
    onEvent: null as ((e: LcuEvent) => void) | null,
    opts: null as SubscribeOptions | null,
    closed: false,
    subscribed: [] as string[],
  };
  const client = {
    async get<T>(path: string): Promise<T> {
      if (path in responses) return structuredClone(responses[path]) as T;
      throw new Error(`404 ${path}`);
    },
    subscribe(names: string[], onEvent: (e: LcuEvent) => void, opts: SubscribeOptions = {}) {
      state.subscribed = names;
      state.onEvent = onEvent;
      state.opts = opts;
      return { close() { queueMicrotask(() => opts.onClose?.()); } };
    },
    close() { state.closed = true; },
  };
  return { client: client as unknown as LcuClient, state };
}

test('mapPhase / regionToPlatform / toIdentity', () => {
  assert.equal(mapPhase('ChampSelect'), 'CHAMP_SELECT');
  assert.equal(mapPhase('WaitingForStats'), 'WAITING_FOR_STATS');
  assert.equal(mapPhase('Whatever'), 'OTHER');
  assert.equal(regionToPlatform('EUNE'), 'eun1');
  assert.equal(regionToPlatform('las'), 'la2');
  assert.deepEqual(toIdentity({ puuid: 'me', gameName: 'Me', tagLine: 'EUW', profileIconId: 7, summonerLevel: 300 }, { region: 'EUW' }),
    { puuid: 'me', gameName: 'Me', tagLine: 'EUW', platform: 'euw1', profileIconId: 7, level: 300 });
  assert.equal(toIdentity({}, null), null);
});

test('LcuService lifecycle: connect, draft, gameEnd, disconnect', async () => {
  const { client, state } = fakeClient({
    '/lol-gameflow/v1/gameflow-phase': 'Lobby',
    '/lol-summoner/v1/current-summoner': { puuid: 'me', gameName: 'Me', tagLine: 'NA1', profileIconId: 1, summonerLevel: 30 },
    '/riotclient/region-locale': { region: 'NA', locale: 'en_US' },
    '/lol-gameflow/v1/session': { gameData: { gameId: 777, queue: { id: 420 } } },
    '/lol-champ-select/v1/session': { localPlayerCellId: 0, myTeam: [{ cellId: 0, assignedPosition: 'top', championId: 0, gameName: 'Me' }], theirTeam: [], actions: [] },
    '/lol-champion-mastery/v1/local-player/champion-mastery': [{ championId: 86, championLevel: 7, championPoints: 123456, puuid: 'me' }],
    '/lol-ranked/v1/current-ranked-stats': { queueMap: { RANKED_SOLO_5x5: { tier: 'GOLD', division: 'II', leaguePoints: 45, wins: 20, losses: 18 } } },
  });
  let discovered = 0;
  const svc = new LcuService({ pollMs: 10, discover: async () => (++discovered, { port: 1, password: 'x', protocol: 'https' }), createClient: () => client });
  const statuses: ClientStatus[] = [];
  const drafts: Array<DraftState | null> = [];
  const ends: Array<{ gameId: number | null }> = [];
  svc.on('status', (s) => statuses.push(s));
  svc.on('draft', (d) => drafts.push(d));
  svc.on('gameEnd', (e) => ends.push(e));

  svc.start();
  await tick(); await tick();
  assert.equal(svc.status().connected, true);
  assert.equal(svc.status().phase, 'LOBBY');
  assert.equal(svc.status().player?.platform, 'na1');
  assert.ok(state.subscribed.includes('OnJsonApiEvent_lol-gameflow_v1_gameflow-phase'));
  assert.ok(state.subscribed.includes('OnJsonApiEvent_lol-champ-select_v1_session'));

  state.onEvent!({ name: 'OnJsonApiEvent_lol-gameflow_v1_gameflow-phase', uri: '/lol-gameflow/v1/gameflow-phase', eventType: 'Update', data: 'ChampSelect' });
  await tick();
  assert.equal(svc.draft()?.queueId, 420);
  assert.equal(svc.draft()?.myRole, 'TOP');
  assert.ok(!JSON.stringify(svc.draft()).includes('"Me"'));

  state.onEvent!({ name: 'OnJsonApiEvent_lol-champ-select_v1_session', uri: '/lol-champ-select/v1/session', eventType: 'Update',
    data: { localPlayerCellId: 0, myTeam: [{ cellId: 0, assignedPosition: 'top', championId: 86 }], actions: [[{ actorCellId: 0, type: 'pick', championId: 86, completed: true }]] } });
  await tick();
  assert.equal(svc.draft()?.myAction, 'DONE');

  for (const p of ['GameStart', 'InProgress', 'WaitingForStats', 'PreEndOfGame', 'EndOfGame']) {
    state.onEvent!({ name: 'OnJsonApiEvent_lol-gameflow_v1_gameflow-phase', uri: '', eventType: 'Update', data: p });
    await tick();
  }
  assert.equal(svc.draft(), null);
  assert.deepEqual(ends, [{ gameId: 777 }]);

  assert.deepEqual(await svc.masteries(), [{ championId: 86, level: 7, points: 123456 }]);
  assert.deepEqual(await svc.rankedStats(), { tier: 'GOLD', division: 'II', lp: 45, wins: 20, losses: 18 });

  // Client exits: socket closes → DISCONNECTED → polling resumes.
  const before = discovered;
  state.opts!.onClose!();
  assert.equal(svc.status().phase, 'DISCONNECTED');
  assert.equal(state.closed, true);
  await tick(); await tick(); await tick();
  assert.ok(discovered > before);

  svc.stop();
  assert.equal(svc.status().connected, false);
  assert.ok(drafts.at(-1) === null);
  assert.ok(statuses.some((s) => s.phase === 'CHAMP_SELECT'));
});

test('LcuService keeps polling quietly while the client is not running, and stop() ends it', async () => {
  let calls = 0;
  const svc = new LcuService({ pollMs: 5, discover: async () => { calls++; return null; } });
  const statuses: ClientStatus[] = [];
  svc.on('status', (s) => statuses.push(s));
  svc.start();
  await new Promise((r) => setTimeout(r, 40));
  svc.stop();
  const after = calls;
  assert.ok(after >= 2);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(calls, after);
  assert.equal(statuses.length, 0);
  assert.deepEqual(svc.status(), { connected: false, phase: 'DISCONNECTED', player: null });
});

test('LcuService lists processes far less often than it checks for the lockfile', async () => {
  const scans: boolean[] = [];
  const svc = new LcuService({ pollMs: 2, processScanMs: 1000, discover: async ({ scanProcesses }) => { scans.push(scanProcesses); return null; } });
  svc.start();
  await new Promise((r) => setTimeout(r, 40));
  svc.stop();
  assert.ok(scans.length >= 5);
  assert.equal(scans[0], true, 'the first look includes the process list');
  assert.equal(scans.filter(Boolean).length, 1);
});

test('LcuService stops polling once connected and logged in (the socket reports changes)', async () => {
  const { client } = fakeClient({
    '/lol-gameflow/v1/gameflow-phase': 'None',
    '/lol-summoner/v1/current-summoner': { puuid: 'me', gameName: 'Me', tagLine: 'NA1' },
    '/riotclient/region-locale': { region: 'NA' },
  });
  let summonerReads = 0;
  const get = client.get.bind(client);
  (client as any).get = (p: string) => { if (p === '/lol-summoner/v1/current-summoner') summonerReads++; return get(p); };
  let discovered = 0;
  const svc = new LcuService({ pollMs: 2, discover: async () => (++discovered, { port: 1, password: 'x', protocol: 'https' }), createClient: () => client });
  svc.start();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(svc.status().player?.puuid, 'me');
  assert.equal(discovered, 1);
  assert.equal(summonerReads, 1);
  svc.stop();
});
