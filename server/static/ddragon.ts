import fs from 'node:fs';
import path from 'node:path';
import { CACHE_DIR } from '../paths.ts';
import type { ChampionStatic } from '../../shared/types.ts';

/**
 * Static game data from Data Dragon (no API key needed). Everything is cached on disk per patch, and the
 * patch is re-checked every few hours, so a new patch is picked up without restarting.
 */
const BASE = 'https://ddragon.leagueoflegends.com';
const VERSION_TTL_MS = 3 * 60 * 60 * 1000;

export interface ItemStatic { id: number; name: string; plaintext: string; gold: number; icon: string; tags: string[]; completed: boolean; boots: boolean }
export interface RuneStatic { id: number; name: string; icon: string; tree: string; keystone: boolean; shortDesc: string }
export interface SpellStatic { id: number; name: string; icon: string; description: string }

export interface StaticData {
  /** Full Data Dragon version, e.g. "16.23.1". */
  version: string;
  /** Major.minor, e.g. "16.23". */
  patch: string;
  champions: ChampionStatic[];
  byKey: Map<number, ChampionStatic>;
  byId: Map<string, ChampionStatic>;
  items: Map<number, ItemStatic>;
  runes: Map<number, RuneStatic>;
  spells: Map<number, SpellStatic>;
}

let current: StaticData | null = null;
let checkedAt = 0;
let loading: Promise<StaticData> | null = null;

const FILES = { champions: 'championFull.json', items: 'item.json', runes: 'runes.json', spells: 'summoner.json' } as const;

async function fetchJson<T>(url: string, cacheFile?: string): Promise<T> {
  if (cacheFile && fs.existsSync(cacheFile)) return JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as T;
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`Data Dragon ${res.status} for ${url}`);
  const text = await res.text();
  if (cacheFile) fs.writeFileSync(cacheFile, text);
  return JSON.parse(text) as T;
}

const strip = (html: string) => html.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

async function load(version: string): Promise<StaticData> {
  const dir = path.join(CACHE_DIR, `ddragon-${version}`);
  fs.mkdirSync(dir, { recursive: true });
  const cdn = `${BASE}/cdn/${version}`;
  const [champs, items, runes, spells] = await Promise.all([
    fetchJson<any>(`${cdn}/data/en_US/championFull.json`, path.join(dir, FILES.champions)),
    fetchJson<any>(`${cdn}/data/en_US/item.json`, path.join(dir, FILES.items)),
    fetchJson<any[]>(`${cdn}/data/en_US/runesReforged.json`, path.join(dir, FILES.runes)),
    fetchJson<any>(`${cdn}/data/en_US/summoner.json`, path.join(dir, FILES.spells)),
  ]);
  return build(version, champs, items, runes, spells);
}

function build(version: string, champs: any, items: any, runes: any[], spells: any): StaticData {
  const cdn = `${BASE}/cdn/${version}`;

  const champions: ChampionStatic[] = Object.values<any>(champs.data).map((c) => ({
    id: c.id,
    key: Number(c.key),
    name: c.name,
    title: c.title,
    tags: c.tags ?? [],
    attackRange: c.stats?.attackrange ?? 0,
    resource: c.partype ?? '',
    icon: `${cdn}/img/champion/${c.image.full}`,
    splash: `${BASE}/cdn/img/champion/loading/${c.id}_0.jpg`,
    spells: (c.spells ?? []).map((s: any, i: number) => ({
      slot: (['Q', 'W', 'E', 'R'] as const)[i],
      name: s.name,
      description: strip(s.description ?? ''),
      cooldown: s.cooldown ?? [],
      icon: `${cdn}/img/spell/${s.image.full}`,
    })),
    passive: { name: c.passive?.name ?? '', description: strip(c.passive?.description ?? ''), icon: `${cdn}/img/passive/${c.passive?.image?.full ?? ''}` },
  })).sort((a, b) => a.name.localeCompare(b.name));

  const itemMap = new Map<number, ItemStatic>();
  for (const [id, it] of Object.entries<any>(items.data)) {
    if (it.maps && it.maps['11'] === false) continue;
    const tags: string[] = it.tags ?? [];
    const boots = tags.includes('Boots');
    itemMap.set(Number(id), {
      id: Number(id), name: it.name, plaintext: it.plaintext ?? '', gold: it.gold?.total ?? 0,
      icon: `${cdn}/img/item/${it.image.full}`, tags, boots,
      // "Completed" = a finished legendary-tier item: nothing builds out of it and it costs real gold.
      completed: !boots && !it.into?.length && (it.gold?.total ?? 0) >= 2000 && !tags.includes('Consumable') && !tags.includes('Trinket'),
    });
  }

  const runeMap = new Map<number, RuneStatic>();
  for (const tree of runes) {
    tree.slots.forEach((slot: any, slotIdx: number) => {
      for (const r of slot.runes) {
        runeMap.set(r.id, { id: r.id, name: r.name, icon: `${BASE}/cdn/img/${r.icon}`, tree: tree.name, keystone: slotIdx === 0, shortDesc: strip(r.shortDesc ?? '') });
      }
    });
  }

  const spellMap = new Map<number, SpellStatic>();
  for (const s of Object.values<any>(spells.data)) {
    spellMap.set(Number(s.key), { id: Number(s.key), name: s.name, icon: `${cdn}/img/spell/${s.image.full}`, description: strip(s.description ?? '') });
  }

  return {
    version,
    patch: version.split('.').slice(0, 2).join('.'),
    champions,
    byKey: new Map(champions.map((c) => [c.key, c])),
    byId: new Map(champions.map((c) => [c.id, c])),
    items: itemMap,
    runes: runeMap,
    spells: spellMap,
  };
}

async function latestVersion(): Promise<string> {
  const versions = await fetchJson<string[]>(`${BASE}/api/versions.json`);
  return versions[0];
}

/** Current static data. Loads on first call; refreshes when a new patch ships. Falls back to the last cached patch offline. */
export async function getStatic(): Promise<StaticData> {
  if (current && Date.now() - checkedAt < VERSION_TTL_MS) return current;
  if (loading) return loading;
  loading = (async () => {
    try {
      const version = await latestVersion();
      if (!current || current.version !== version) current = await load(version);
      fs.writeFileSync(path.join(CACHE_DIR, 'ddragon-latest.txt'), version);
    } catch (err) {
      if (!current) {
        const last = path.join(CACHE_DIR, 'ddragon-latest.txt');
        if (!fs.existsSync(last)) throw err;
        current = await load(fs.readFileSync(last, 'utf8').trim());
      }
    } finally {
      checkedAt = Date.now();
      loading = null;
    }
    return current!;
  })();
  return loading;
}

/**
 * Load the patch used last time straight from the disk cache, without asking Data Dragon whether a newer one
 * exists (getStatic() does that, and swaps in a new patch when there is one). False when nothing is cached.
 */
export function loadCachedStatic(): boolean {
  if (current) return true;
  try {
    const version = fs.readFileSync(path.join(CACHE_DIR, 'ddragon-latest.txt'), 'utf8').trim();
    const dir = path.join(CACHE_DIR, `ddragon-${version}`);
    const read = (f: string) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    current = build(version, read(FILES.champions), read(FILES.items), read(FILES.runes), read(FILES.spells));
    // Leave checkedAt at 0 so the next getStatic() still checks for a new patch.
    return true;
  } catch {
    return false;
  }
}

/** Synchronous access for code that runs after startup. Throws if getStatic() has never resolved. */
export function staticNow(): StaticData {
  if (!current) throw new Error('Static data not loaded yet — await getStatic() first');
  return current;
}

/** "16.23.1.4567" or "16.23.1" → "16.23". */
export function toPatch(gameVersion: string): string {
  return gameVersion.split('.').slice(0, 2).join('.');
}

export const QUEUE_NAMES: Record<number, string> = {
  400: 'Normal Draft', 420: 'Ranked Solo/Duo', 430: 'Normal Blind', 440: 'Ranked Flex', 450: 'ARAM', 480: 'Swiftplay', 490: 'Quickplay', 700: 'Clash', 1700: 'Arena', 1900: 'URF',
};
export const queueName = (id: number) => QUEUE_NAMES[id] ?? `Queue ${id}`;
/** Summoner's Rift 5v5 queues that debriefs and meta sampling understand. */
export const SR_QUEUES = new Set([400, 420, 430, 440, 480, 490, 700]);
export const RANKED_QUEUES = new Set([420, 440]);
