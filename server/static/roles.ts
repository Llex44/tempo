import fs from 'node:fs';
import path from 'node:path';
import { CACHE_DIR } from '../paths.ts';
import { ROLES } from '../../shared/types.ts';
import type { MetaProvider, Role } from '../../shared/types.ts';
import { getProfile } from '../knowledge/index.ts';

/**
 * Where each champion is played. Sources, best first: our own meta sample (when big enough), the community
 * play-rate file from Meraki Analytics (refreshed daily), and finally the roles listed in the champion profile.
 */
const URL = 'https://cdn.merakianalytics.com/riot/lol/resources/latest/en-US/championrates.json';
const FILE = path.join(CACHE_DIR, 'championrates.json');
const TTL = 24 * 60 * 60 * 1000;

type Rates = Record<string, Record<Role, number>>;
let rates: Rates = {};
let loadedAt = 0;

function parse(raw: any): Rates {
  const out: Rates = {};
  for (const [key, byRole] of Object.entries<any>(raw?.data ?? {})) {
    const row = {} as Record<Role, number>;
    let total = 0;
    for (const r of ROLES) { row[r] = Number(byRole?.[r]?.playRate ?? 0); total += row[r]; }
    if (total > 0) { for (const r of ROLES) row[r] /= total; out[key] = row; }
  }
  return out;
}

function readFile(): void {
  try { rates = parse(JSON.parse(fs.readFileSync(FILE, 'utf8'))); } catch { rates = {}; }
  loadedAt = Date.now();
}

async function download(): Promise<void> {
  try {
    const res = await fetch(URL, { signal: AbortSignal.timeout(20_000) });
    if (res.ok) fs.writeFileSync(FILE, await res.text());
  } catch { /* offline: use whatever is cached */ }
}

/**
 * Load play rates, downloading them when the cached copy is a day old. With `refresh: 'background'`, a stale
 * copy is used straight away and replaced when the download finishes (start-up does not wait on the network).
 */
export async function loadRoleRates(opts: { refresh?: 'wait' | 'background' } = {}): Promise<void> {
  const exists = fs.existsSync(FILE);
  const fresh = exists && Date.now() - fs.statSync(FILE).mtimeMs < TTL;
  if (!fresh && exists && opts.refresh === 'background') {
    readFile();
    void download().then(readFile);
    return;
  }
  if (!fresh) await download();
  readFile();
}

export function roleRatesAgeMs(): number { return loadedAt ? Date.now() - loadedAt : Infinity; }

/** Probability that a champion is played in each role (sums to 1). */
export function rolePrior(championKey: number, championId: string, meta?: MetaProvider): Record<Role, number> {
  if (meta) {
    const counts = ROLES.map((r) => meta.championStat(championKey, r)?.games ?? 0);
    const total = counts.reduce((a, b) => a + b, 0);
    if (total >= 40) return Object.fromEntries(ROLES.map((r, i) => [r, counts[i] / total])) as Record<Role, number>;
  }
  const row = rates[String(championKey)];
  if (row) return row;
  const profile = getProfile(championId);
  const out = Object.fromEntries(ROLES.map((r) => [r, 0])) as Record<Role, number>;
  const roles = profile?.roles ?? [];
  roles.forEach((r, i) => { out[r] = 1 / (i + 1); });
  const total = Object.values(out).reduce((a, b) => a + b, 0) || 1;
  for (const r of ROLES) out[r] = total ? out[r] / total : 0.2;
  return out;
}

/** Roles a champion is realistically picked for (≥ threshold share), most common first. */
export function viableRoles(championKey: number, championId: string, meta?: MetaProvider, threshold = 0.08): Role[] {
  return viableFromPrior(rolePrior(championKey, championId, meta), championId, threshold);
}

/** The same answer from a prior already in hand: the draft engine looks every champion up once per update. */
export function viableFromPrior(prior: Record<Role, number>, championId: string, threshold = 0.08): Role[] {
  const fromData = ROLES.filter((r) => prior[r] >= threshold).sort((a, b) => prior[b] - prior[a]);
  const fromProfile = getProfile(championId)?.roles ?? [];
  return [...new Set([...fromData, ...fromProfile])];
}

/**
 * Assign distinct roles to a set of champions so the joint likelihood is highest.
 * `fixed` pins known roles (e.g. assigned positions in ranked).
 */
export function assignRoles(
  champs: Array<{ key: number; id: string; fixed?: Role | null }>,
  meta?: MetaProvider,
): Map<number, Role> {
  const out = new Map<number, Role>();
  const free = champs.filter((c) => !c.fixed);
  const taken = new Set<Role>();
  for (const c of champs) if (c.fixed) { out.set(c.key, c.fixed); taken.add(c.fixed); }
  const open = ROLES.filter((r) => !taken.has(r));
  if (!free.length) return out;
  const priors = free.map((c) => rolePrior(c.key, c.id, meta));
  let best: Role[] = [];
  let bestScore = -Infinity;
  const used = new Array(open.length).fill(false);
  const pick: Role[] = [];
  const walk = (i: number, score: number) => {
    if (i === free.length) { if (score > bestScore) { bestScore = score; best = [...pick]; } return; }
    for (let j = 0; j < open.length; j++) {
      if (used[j]) continue;
      used[j] = true; pick.push(open[j]);
      walk(i + 1, score + Math.log(priors[i][open[j]] + 0.01));
      pick.pop(); used[j] = false;
    }
  };
  walk(0, 0);
  free.forEach((c, i) => { if (best[i]) out.set(c.key, best[i]); });
  return out;
}
