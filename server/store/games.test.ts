import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.TEMPO_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tempo-games-'));
const { getDb } = await import('../db.ts');
const store = await import('./games.ts');
import type { GameRecord } from '../../shared/types.ts';

const game = (id: string, startedAt: number, puuid = 'me'): GameRecord => ({
  id, source: 'riot', patch: '16.23', queueId: 420, startedAt, durationSec: 1800, remake: false,
  participants: [{ participantId: 1, puuid, name: '', teamId: 100, championId: 1, championName: 'Annie', role: 'MIDDLE', win: true } as any],
  teams: [],
  timeline: { frames: [], events: [] } as any,
});

test('a database from before the head column is upgraded in place', () => {
  // The old schema, with one record written by an older version.
  getDb().exec(`CREATE TABLE games (id TEXT PRIMARY KEY, puuid TEXT NOT NULL, source TEXT NOT NULL, queue_id INTEGER NOT NULL,
    started_at INTEGER NOT NULL, has_timeline INTEGER NOT NULL, json TEXT NOT NULL)`);
  const old = game('EUW1_1', 1000);
  getDb().prepare('INSERT INTO games VALUES (?, ?, ?, ?, ?, ?, ?)').run(old.id, 'me', old.source, old.queueId, old.startedAt, 1, JSON.stringify(old));

  const [row] = store.listGameHeads('me', 5);
  assert.equal(row.hasTimeline, true);
  assert.equal('timeline' in row.game, false);
  const { timeline: _timeline, ...head } = old;
  assert.deepEqual(row.game, head);
  assert.deepEqual(store.getGame('EUW1_1'), old);
});

test('heads, ids, counts and the newest start time come without timelines', () => {
  store.saveGame('me', game('EUW1_2', 3000));
  store.saveGame('me', game('EUW1_3', 2000));
  store.saveGame('other', game('EUW1_4', 4000, 'other'));
  assert.equal(store.countGames('me'), 3);
  assert.deepEqual(store.listGameIds('me', 10), ['EUW1_2', 'EUW1_3', 'EUW1_1']);
  assert.deepEqual(store.listGameHeads('me', 2).map((r) => r.game.id), ['EUW1_2', 'EUW1_3']);
  assert.equal(store.newestGameStart('me'), 3000);
  assert.equal(store.newestGameStart('nobody'), 0);
});

test('rekeying moves the light copy too', () => {
  store.rekeyGames('other', 'renamed');
  const [row] = store.listGameHeads('renamed', 1);
  assert.equal(row.game.participants[0].puuid, 'renamed');
  assert.equal(store.getGame('EUW1_4')!.participants[0].puuid, 'renamed');
});
