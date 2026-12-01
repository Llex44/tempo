import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

/** Where the app's own files live (profiles, built UI). TEMPO_ROOT overrides it for the bundled desktop app. */
export const ROOT = process.env.TEMPO_ROOT ? path.resolve(process.env.TEMPO_ROOT) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** Runtime data (settings, sqlite, caches). Override with TEMPO_DATA_DIR (tests do). */
export const DATA_DIR = process.env.TEMPO_DATA_DIR ? path.resolve(process.env.TEMPO_DATA_DIR) : path.join(ROOT, 'data');
export const CACHE_DIR = path.join(DATA_DIR, 'cache');
export const PROFILES_DIR = path.join(ROOT, 'server', 'knowledge', 'profiles');
export const WEB_DIST = path.join(ROOT, 'web', 'dist');

fs.mkdirSync(CACHE_DIR, { recursive: true });
