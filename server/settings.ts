import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './paths.ts';

export interface Settings {
  /** Riot ID, "Name#TAG". Filled automatically from the League client when it is running. */
  riotId: string;
  /** Platform id, lower case ("na1", "euw1", …). */
  platform: string;
  /** Riot API key (development, personal or production). Optional. */
  riotApiKey: string;
  /** Sample matches in the background to build win rates. */
  metaCrawl: boolean;
  /** Show demo games when no real games are available. */
  demoMode: boolean;
}

const FILE = path.join(DATA_DIR, 'settings.json');
const DEFAULTS: Settings = { riotId: '', platform: '', riotApiKey: '', metaCrawl: true, demoMode: true };

let cache: Settings | null = null;

export function getSettings(): Settings {
  if (!cache) {
    let stored: Partial<Settings> = {};
    try { stored = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { /* first run */ }
    cache = { ...DEFAULTS, ...stored };
    // Environment variables win, so keys never have to be written to disk.
    if (process.env.RIOT_API_KEY) cache.riotApiKey = process.env.RIOT_API_KEY;
  }
  return cache;
}

export function updateSettings(patch: Partial<Settings>): Settings {
  const next = { ...getSettings(), ...patch };
  cache = next;
  fs.writeFileSync(FILE, JSON.stringify(next, null, 2), { mode: 0o600 });
  return next;
}
