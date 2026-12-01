import { getDb } from '../db.ts';
import type { GameRecord } from '../../shared/types.ts';

/**
 * A stored game without its timeline. The timeline is about nine tenths of a record, and only a debrief (or a
 * trends rebuild) needs it, so lists, counts and draft history read this lighter copy instead.
 */
export type GameHead = Omit<GameRecord, 'timeline'>;
export interface GameRow { game: GameHead; hasTimeline: boolean }

let ready = false;
function db() {
  const d = getDb();
  if (!ready) {
    d.exec(`CREATE TABLE IF NOT EXISTS games (
      id TEXT PRIMARY KEY,
      puuid TEXT NOT NULL,
      source TEXT NOT NULL,
      queue_id INTEGER NOT NULL,
      started_at INTEGER NOT NULL,
      has_timeline INTEGER NOT NULL,
      json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS games_by_player ON games (puuid, started_at DESC);`);
    const columns = d.prepare('PRAGMA table_info(games)').all() as Array<{ name: string }>;
    if (!columns.some((c) => c.name === 'head')) d.exec('ALTER TABLE games ADD COLUMN head TEXT');
    // Databases written before the head column existed: fill it in once, one record at a time.
    const missing = d.prepare('SELECT id FROM games WHERE head IS NULL').all() as Array<{ id: string }>;
    if (missing.length) {
      const read = d.prepare('SELECT json FROM games WHERE id = ?');
      const write = d.prepare('UPDATE games SET head = ? WHERE id = ?');
      for (const { id } of missing) {
        const row = read.get(id) as { json: string };
        write.run(headJson(JSON.parse(row.json) as GameRecord), id);
      }
    }
    ready = true;
  }
  return d;
}

function headJson(game: GameRecord): string {
  const { timeline: _timeline, ...head } = game;
  return JSON.stringify(head);
}

const RANK: Record<GameRecord['source'], number> = { demo: 0, lcu: 1, riot: 2 };

/**
 * Store a game for the player it was fetched for. The same game can arrive from the League client and from the
 * Riot API (same id); the richer source wins, and a record with a timeline is never replaced by one without.
 */
export function saveGame(puuid: string, game: GameRecord): void {
  const existing = db().prepare('SELECT has_timeline, source FROM games WHERE id = ?').get(game.id) as { has_timeline: number; source: GameRecord['source'] } | undefined;
  if (existing) {
    if (RANK[existing.source] > RANK[game.source]) return;
    if (existing.has_timeline && !game.timeline) return;
  }
  db().prepare(`INSERT INTO games (id, puuid, source, queue_id, started_at, has_timeline, json, head) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET puuid = excluded.puuid, source = excluded.source, has_timeline = excluded.has_timeline, json = excluded.json, head = excluded.head`)
    .run(game.id, puuid, game.source, game.queueId, game.startedAt, game.timeline ? 1 : 0, JSON.stringify(game), headJson(game));
}

export function getGame(id: string): GameRecord | null {
  const row = db().prepare('SELECT json FROM games WHERE id = ?').get(id) as { json: string } | undefined;
  return row ? (JSON.parse(row.json) as GameRecord) : null;
}

/** Is the game stored? Optionally only counts a record with a timeline, and/or one from a given source. */
export function hasGame(id: string, needTimeline = false, source?: GameRecord['source']): boolean {
  const row = db().prepare('SELECT has_timeline, source FROM games WHERE id = ?').get(id) as { has_timeline: number; source: string } | undefined;
  return !!row && (!needTimeline || row.has_timeline === 1) && (!source || row.source === source);
}

/**
 * Move a player's games to a new id (the same person seen through a different source: the League client and
 * the Riot API use different ids for one account). Rewrites the id inside the stored records too.
 */
export function rekeyGames(oldPuuid: string, newPuuid: string): void {
  if (!oldPuuid || !newPuuid || oldPuuid === newPuuid) return;
  const from = JSON.stringify(oldPuuid); const to = JSON.stringify(newPuuid);
  db().prepare('UPDATE games SET puuid = ?, json = REPLACE(json, ?, ?), head = REPLACE(head, ?, ?) WHERE puuid = ?').run(newPuuid, from, to, from, to, oldPuuid);
}

/** Most recent first. Full records, timelines included: only for code that needs the timeline. */
export function listGames(puuid: string, limit = 30, offset = 0): GameRecord[] {
  const rows = db().prepare('SELECT json FROM games WHERE puuid = ? ORDER BY started_at DESC LIMIT ? OFFSET ?').all(puuid, limit, offset) as Array<{ json: string }>;
  return rows.map((r) => JSON.parse(r.json) as GameRecord);
}

/** Most recent first, without timelines. */
export function listGameHeads(puuid: string, limit = 30, offset = 0): GameRow[] {
  const rows = db().prepare('SELECT head, has_timeline FROM games WHERE puuid = ? ORDER BY started_at DESC LIMIT ? OFFSET ?').all(puuid, limit, offset) as Array<{ head: string; has_timeline: number }>;
  return rows.map((r) => ({ game: JSON.parse(r.head) as GameHead, hasTimeline: r.has_timeline === 1 }));
}

/** Ids only, most recent first. */
export function listGameIds(puuid: string, limit = 30): string[] {
  const rows = db().prepare('SELECT id FROM games WHERE puuid = ? ORDER BY started_at DESC LIMIT ?').all(puuid, limit) as Array<{ id: string }>;
  return rows.map((r) => r.id);
}

export function countGames(puuid: string): number {
  return (db().prepare('SELECT COUNT(*) AS n FROM games WHERE puuid = ?').get(puuid) as { n: number }).n;
}

/** Start time of the player's most recent game (0 when there is none). */
export function newestGameStart(puuid: string): number {
  const row = db().prepare('SELECT MAX(started_at) AS t FROM games WHERE puuid = ?').get(puuid) as { t: number | null };
  return row.t ?? 0;
}

export function deleteGamesBySource(source: GameRecord['source']): void {
  db().prepare('DELETE FROM games WHERE source = ?').run(source);
}
