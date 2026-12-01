import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { DATA_DIR } from './paths.ts';

let db: DatabaseSync | null = null;

/**
 * Shared SQLite handle (node:sqlite, synchronous). Each module owns its tables and creates them
 * with CREATE TABLE IF NOT EXISTS the first time it runs — there is no central migration list.
 */
export function getDb(): DatabaseSync {
  if (!db) {
    db = new DatabaseSync(path.join(DATA_DIR, 'tempo.db'));
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
    db.exec('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
  }
  return db;
}

export function kvGet<T>(key: string): T | null {
  const row = getDb().prepare('SELECT v FROM kv WHERE k = ?').get(key) as { v: string } | undefined;
  return row ? (JSON.parse(row.v) as T) : null;
}

export function kvSet(key: string, value: unknown): void {
  getDb().prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(key, JSON.stringify(value));
}

/** Run fn inside a transaction. */
export function tx<T>(fn: () => T): T {
  const d = getDb();
  d.exec('BEGIN');
  try {
    const out = fn();
    d.exec('COMMIT');
    return out;
  } catch (err) {
    d.exec('ROLLBACK');
    throw err;
  }
}
