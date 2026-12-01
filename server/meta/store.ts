import type { StatementSync } from 'node:sqlite';
import { BENCHMARK_METRICS, ROLES } from '../../shared/types.ts';
import type {
  BenchmarkMetric, BuildStat, ChampionRoleStat, DuoStat, GameRecord, Grade, MatchupStat, MetaProvider, MetaSnapshot, Role, RoleBenchmarks,
} from '../../shared/types.ts';
import { getDb, tx } from '../db.ts';
import { staticNow } from '../static/ddragon.ts';

/**
 * Aggregated meta statistics from sampled matches. Only counts are stored (no names, no per-player rows),
 * keyed by patch. Reads use the newest patch with data and, while it is young (< BLEND_UNTIL matches),
 * blend in the previous patch's counts at PREV_WEIGHT.
 */

export const CHAMP_K = 30;
export const MATCHUP_K = 20;
export const BLEND_UNTIL = 1500;
export const PREV_WEIGHT = 0.4;
export const MIN_TIER_GAMES = 100;
export const MIN_BENCH_SAMPLE = 50;

/** (wins + 0.5k) / (games + k). */
export const shrink = (wins: number, games: number, k: number): number => (wins + 0.5 * k) / (games + k);

/** Tier from a shrunk win rate; small samples are clamped to B..C. */
export function tierFor(winRate: number, games: number): Grade {
  let t: Grade = winRate >= 0.53 ? 'S' : winRate >= 0.515 ? 'A' : winRate >= 0.5 ? 'B' : winRate >= 0.485 ? 'C' : 'D';
  if (games < MIN_TIER_GAMES) {
    if (t === 'S' || t === 'A') t = 'B';
    if (t === 'D') t = 'C';
  }
  return t;
}

/** "16.3" < "16.23" < "17.1". */
export function comparePatch(a: string, b: string): number {
  const [am, an] = a.split('.').map(Number);
  const [bm, bn] = b.split('.').map(Number);
  return (am || 0) - (bm || 0) || (an || 0) - (bn || 0);
}

export interface MetaStoreOptions {
  /** True for finished (legendary) items. Defaults to Data Dragon's `completed` flag (false before static data loads). */
  isCompletedItem?: (itemId: number) => boolean;
  /** Queues accepted by ingest (default: ranked solo/duo only). */
  queues?: number[];
  scope?: string;
  now?: () => number;
}

interface Ctx {
  patch: string | null;
  prev: string | null;
  /** Weight of the previous patch's counts (0 when not blending). */
  w: number;
  matches: number;
  /** current + w × previous. */
  blendedMatches: number;
  updatedAt: number | null;
}

type Stmts = Record<string, StatementSync>;

const defaultCompleted = (id: number): boolean => {
  try {
    return staticNow().items.get(id)?.completed === true;
  } catch {
    return false;
  }
};

let tablesReady = false;
function ensureTables(): void {
  if (tablesReady) return;
  getDb().exec(`
    CREATE TABLE IF NOT EXISTS meta_matches (id TEXT PRIMARY KEY, patch TEXT NOT NULL, ingested_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS meta_patch (patch TEXT PRIMARY KEY, matches INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS meta_champ (patch TEXT NOT NULL, champion_id INTEGER NOT NULL, role TEXT NOT NULL, games INTEGER NOT NULL, wins INTEGER NOT NULL,
      PRIMARY KEY (patch, role, champion_id));
    CREATE TABLE IF NOT EXISTS meta_matchup (patch TEXT NOT NULL, champion_id INTEGER NOT NULL, opponent_id INTEGER NOT NULL, role TEXT NOT NULL,
      games INTEGER NOT NULL, wins INTEGER NOT NULL, PRIMARY KEY (patch, champion_id, opponent_id, role));
    CREATE TABLE IF NOT EXISTS meta_duo (patch TEXT NOT NULL, champion_id INTEGER NOT NULL, role TEXT NOT NULL, partner_id INTEGER NOT NULL, partner_role TEXT NOT NULL,
      games INTEGER NOT NULL, wins INTEGER NOT NULL, PRIMARY KEY (patch, champion_id, role, partner_id, partner_role));
    CREATE TABLE IF NOT EXISTS meta_ban (patch TEXT NOT NULL, champion_id INTEGER NOT NULL, bans INTEGER NOT NULL, PRIMARY KEY (patch, champion_id));
    CREATE TABLE IF NOT EXISTS meta_item (patch TEXT NOT NULL, champion_id INTEGER NOT NULL, role TEXT NOT NULL, item_id INTEGER NOT NULL,
      games INTEGER NOT NULL, wins INTEGER NOT NULL, PRIMARY KEY (patch, champion_id, role, item_id));
    CREATE TABLE IF NOT EXISTS meta_keystone (patch TEXT NOT NULL, champion_id INTEGER NOT NULL, role TEXT NOT NULL, perk_id INTEGER NOT NULL,
      games INTEGER NOT NULL, wins INTEGER NOT NULL, PRIMARY KEY (patch, champion_id, role, perk_id));
    CREATE TABLE IF NOT EXISTS meta_spells (patch TEXT NOT NULL, champion_id INTEGER NOT NULL, role TEXT NOT NULL, spells TEXT NOT NULL,
      games INTEGER NOT NULL, wins INTEGER NOT NULL, PRIMARY KEY (patch, champion_id, role, spells));
    CREATE TABLE IF NOT EXISTS meta_bench (patch TEXT NOT NULL, role TEXT NOT NULL, metric TEXT NOT NULL, n REAL NOT NULL, sum REAL NOT NULL, sumsq REAL NOT NULL,
      PRIMARY KEY (patch, role, metric));
  `);
  tablesReady = true;
}

/**
 * Pairings whose results are kept: the bot lane, and the jungler with each lane. Other pairs of teammates barely
 * interact in lane and would need far more games than a personal key can sample.
 */
export function isDuo(a: Role, b: Role): boolean {
  if (a === b) return false;
  return a === 'JUNGLE' || b === 'JUNGLE' || (a === 'BOTTOM' && b === 'UTILITY') || (a === 'UTILITY' && b === 'BOTTOM');
}

/** Blended aggregate: rows of the current patch count fully, rows of the previous patch at the bound weight. */
const BLEND = (col: string) => `SUM(CASE WHEN patch = ? THEN ${col} ELSE ${col} * ? END)`;

export class MetaStore implements MetaProvider {
  private readonly isCompletedItem: (id: number) => boolean;
  private readonly queues: Set<number>;
  private readonly now: () => number;
  private scopeText: string;
  private crawlingFlag = false;
  private ctxCache: Ctx | null = null;
  /** Champion select asks for every candidate's matchups on each update; the sample does not change meanwhile. */
  private readonly matchupsCache = new Map<string, MatchupStat[]>();
  private readonly s: Stmts;

  constructor(opts: MetaStoreOptions = {}) {
    ensureTables();
    this.isCompletedItem = opts.isCompletedItem ?? defaultCompleted;
    this.queues = new Set(opts.queues ?? [420]);
    this.now = opts.now ?? Date.now;
    this.scopeText = opts.scope ?? 'Ranked Solo/Duo games sampled from players around your rank';
    const d = getDb();
    const p = (sql: string) => d.prepare(sql);
    this.s = {
      hasMatch: p('SELECT 1 FROM meta_matches WHERE id = ?'),
      addMatch: p('INSERT INTO meta_matches (id, patch, ingested_at) VALUES (?, ?, ?)'),
      addPatch: p(`INSERT INTO meta_patch (patch, matches, updated_at) VALUES (?, 1, ?)
        ON CONFLICT(patch) DO UPDATE SET matches = matches + 1, updated_at = excluded.updated_at`),
      patches: p('SELECT patch, matches, updated_at FROM meta_patch WHERE matches > 0'),
      addChamp: p(`INSERT INTO meta_champ VALUES (?, ?, ?, 1, ?) ON CONFLICT DO UPDATE SET games = games + 1, wins = wins + excluded.wins`),
      addMatchup: p(`INSERT INTO meta_matchup VALUES (?, ?, ?, ?, 1, ?) ON CONFLICT DO UPDATE SET games = games + 1, wins = wins + excluded.wins`),
      addDuo: p(`INSERT INTO meta_duo VALUES (?, ?, ?, ?, ?, 1, ?) ON CONFLICT DO UPDATE SET games = games + 1, wins = wins + excluded.wins`),
      addBan: p(`INSERT INTO meta_ban VALUES (?, ?, 1) ON CONFLICT DO UPDATE SET bans = bans + 1`),
      addItem: p(`INSERT INTO meta_item VALUES (?, ?, ?, ?, 1, ?) ON CONFLICT DO UPDATE SET games = games + 1, wins = wins + excluded.wins`),
      addKeystone: p(`INSERT INTO meta_keystone VALUES (?, ?, ?, ?, 1, ?) ON CONFLICT DO UPDATE SET games = games + 1, wins = wins + excluded.wins`),
      addSpells: p(`INSERT INTO meta_spells VALUES (?, ?, ?, ?, 1, ?) ON CONFLICT DO UPDATE SET games = games + 1, wins = wins + excluded.wins`),
      addBench: p(`INSERT INTO meta_bench VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT DO UPDATE SET n = n + excluded.n, sum = sum + excluded.sum, sumsq = sumsq + excluded.sumsq`),

      champRole: p(`SELECT champion_id AS id, ${BLEND('games')} AS games, ${BLEND('wins')} AS wins
        FROM meta_champ WHERE patch IN (?, ?) AND role = ? GROUP BY champion_id`),
      champOne: p(`SELECT ${BLEND('games')} AS games, ${BLEND('wins')} AS wins
        FROM meta_champ WHERE patch IN (?, ?) AND role = ? AND champion_id = ?`),
      bans: p(`SELECT champion_id AS id, ${BLEND('bans')} AS bans FROM meta_ban WHERE patch IN (?, ?) GROUP BY champion_id`),
      banOne: p(`SELECT ${BLEND('bans')} AS bans FROM meta_ban WHERE patch IN (?, ?) AND champion_id = ?`),
      matchup: p(`SELECT ${BLEND('games')} AS games, ${BLEND('wins')} AS wins
        FROM meta_matchup WHERE patch IN (?, ?) AND champion_id = ? AND opponent_id = ? AND role = ?`),
      matchupsOf: p(`SELECT opponent_id AS id, ${BLEND('games')} AS games, ${BLEND('wins')} AS wins
        FROM meta_matchup WHERE patch IN (?, ?) AND champion_id = ? AND role = ? GROUP BY opponent_id`),
      duo: p(`SELECT ${BLEND('games')} AS games, ${BLEND('wins')} AS wins
        FROM meta_duo WHERE patch IN (?, ?) AND champion_id = ? AND role = ? AND partner_id = ? AND partner_role = ?`),
      items: p(`SELECT item_id AS id, ${BLEND('games')} AS games, ${BLEND('wins')} AS wins
        FROM meta_item WHERE patch IN (?, ?) AND champion_id = ? AND role = ? GROUP BY item_id ORDER BY games DESC LIMIT 12`),
      keystones: p(`SELECT perk_id AS id, ${BLEND('games')} AS games, ${BLEND('wins')} AS wins
        FROM meta_keystone WHERE patch IN (?, ?) AND champion_id = ? AND role = ? GROUP BY perk_id ORDER BY games DESC LIMIT 6`),
      spells: p(`SELECT spells, ${BLEND('games')} AS games FROM meta_spells WHERE patch IN (?, ?) AND champion_id = ? AND role = ?
        GROUP BY spells ORDER BY games DESC LIMIT 4`),
      bench: p(`SELECT metric, ${BLEND('n')} AS n, ${BLEND('sum')} AS sum, ${BLEND('sumsq')} AS sumsq
        FROM meta_bench WHERE patch IN (?, ?) AND role = ? GROUP BY metric`),
    };
  }

  // ───────────── write side ─────────────

  has(matchId: string): boolean {
    return !!this.s.hasMatch.get(matchId);
  }

  /**
   * Add one game's aggregates. Returns false when already ingested or unusable (remake, queue not accepted,
   * no patch, or a team without exactly one player per role).
   */
  ingest(game: GameRecord, opts: { anyQueue?: boolean } = {}): boolean {
    if (!game || game.remake || !game.patch || !(game.durationSec > 0)) return false;
    if (!opts.anyQueue && !this.queues.has(game.queueId)) return false;
    if (game.participants.length !== 10) return false;
    for (const teamId of [100, 200] as const) {
      const roles = new Set(game.participants.filter((p) => p.teamId === teamId).map((p) => p.role));
      if (roles.size !== 5 || roles.has(null)) return false;
    }
    if (this.has(game.id)) return false;

    const patch = game.patch;
    const now = this.now();
    const s = this.s;
    tx(() => {
      s.addMatch.run(game.id, patch, now);
      s.addPatch.run(patch, now);

      const banned = new Set<number>();
      for (const t of game.teams) for (const b of t.bans) if (b > 0) banned.add(b);
      for (const b of banned) s.addBan.run(patch, b);

      const bench = new Map<string, { role: Role; metric: BenchmarkMetric; n: number; sum: number; sumsq: number }>();
      const addBench = (role: Role, metric: BenchmarkMetric, v: number) => {
        if (!Number.isFinite(v)) return;
        const k = `${role}|${metric}`;
        const e = bench.get(k) ?? { role, metric, n: 0, sum: 0, sumsq: 0 };
        e.n += 1;
        e.sum += v;
        e.sumsq += v * v;
        bench.set(k, e);
      };

      const minutes = game.durationSec / 60;
      const teamTotals = new Map<number, { kills: number; damage: number }>();
      for (const p of game.participants) {
        const t = teamTotals.get(p.teamId) ?? { kills: 0, damage: 0 };
        t.kills += p.kills;
        t.damage += p.damageToChampions;
        teamTotals.set(p.teamId, t);
      }

      for (const p of game.participants) {
        const role = p.role as Role;
        const win = p.win ? 1 : 0;
        s.addChamp.run(patch, p.championId, role, win);

        const opp = game.participants.find((o) => o.teamId !== p.teamId && o.role === role);
        if (opp) s.addMatchup.run(patch, p.championId, opp.championId, role, win);
        for (const mate of game.participants) {
          if (mate.teamId === p.teamId && mate !== p && isDuo(role, mate.role as Role)) s.addDuo.run(patch, p.championId, role, mate.championId, mate.role as Role, win);
        }

        for (const item of new Set(p.items)) if (item > 0 && this.isCompletedItem(item)) s.addItem.run(patch, p.championId, role, item, win);
        if (p.keystone) s.addKeystone.run(patch, p.championId, role, p.keystone, win);
        if (p.summonerSpells.length) s.addSpells.run(patch, p.championId, role, [...p.summonerSpells].sort((a, b) => a - b).join(','), win);

        const team = teamTotals.get(p.teamId)!;
        if (p.csAt10 != null) addBench(role, 'csAt10', p.csAt10);
        addBench(role, 'csPerMin', p.cs / minutes);
        addBench(role, 'goldPerMin', p.gold / minutes);
        addBench(role, 'damagePerMin', p.damageToChampions / minutes);
        if (team.damage > 0) addBench(role, 'damageShare', p.damageToChampions / team.damage);
        if (team.kills > 0) addBench(role, 'killParticipation', (p.kills + p.assists) / team.kills);
        addBench(role, 'deaths', p.deaths);
        addBench(role, 'visionPerMin', p.visionScore / minutes);
        addBench(role, 'controlWards', p.controlWardsBought);
        addBench(role, 'wardsKilled', p.wardsKilled);
      }
      for (const e of bench.values()) s.addBench.run(patch, e.role, e.metric, e.n, e.sum, e.sumsq);
    });
    this.ctxCache = null;
    this.matchupsCache.clear();
    return true;
  }

  setCrawling(on: boolean): void {
    this.crawlingFlag = on;
  }

  setScope(scope: string): void {
    this.scopeText = scope;
  }

  /** Newest patch with data (null when empty). */
  newestPatch(): string | null {
    return this.ctx().patch;
  }

  /** Delete all meta data. */
  reset(): void {
    getDb().exec('DELETE FROM meta_matches; DELETE FROM meta_patch; DELETE FROM meta_champ; DELETE FROM meta_matchup; DELETE FROM meta_duo; DELETE FROM meta_ban; DELETE FROM meta_item; DELETE FROM meta_keystone; DELETE FROM meta_spells; DELETE FROM meta_bench;');
    this.ctxCache = null;
    this.matchupsCache.clear();
  }

  // ───────────── read side ─────────────

  private ctx(): Ctx {
    if (this.ctxCache) return this.ctxCache;
    const rows = (this.s.patches.all() as Array<{ patch: string; matches: number; updated_at: number }>).sort((a, b) => comparePatch(b.patch, a.patch));
    const cur = rows[0];
    const prev = rows[1];
    let ctx: Ctx;
    if (!cur) {
      ctx = { patch: null, prev: null, w: 0, matches: 0, blendedMatches: 0, updatedAt: null };
    } else {
      const w = prev && cur.matches < BLEND_UNTIL ? PREV_WEIGHT : 0;
      ctx = {
        patch: cur.patch,
        prev: w > 0 ? prev.patch : null,
        w,
        matches: cur.matches,
        blendedMatches: cur.matches + (w > 0 ? w * prev.matches : 0),
        updatedAt: rows.reduce((m, r) => Math.max(m, r.updated_at), 0),
      };
    }
    this.ctxCache = ctx;
    return ctx;
  }

  /** Bind parameters for one BLEND() column followed by the patch IN (?, ?) pair. */
  private blendArgs(c: Ctx, columns: number): Array<string | number> {
    const out: Array<string | number> = [];
    for (let i = 0; i < columns; i++) out.push(c.patch!, c.w);
    out.push(c.patch!, c.prev ?? c.patch!);
    return out;
  }

  snapshot(): MetaSnapshot {
    const c = this.ctx();
    return { patch: c.patch, matches: c.matches, updatedAt: c.updatedAt, crawling: this.crawlingFlag, scope: this.scopeText };
  }

  private champStat(c: Ctx, championId: number, role: Role, games: number, wins: number, bans: number): ChampionRoleStat {
    const winRate = shrink(wins, games, CHAMP_K);
    const m = c.blendedMatches || 1;
    return {
      championId, role,
      games: Math.round(games), wins: Math.round(wins),
      pickRate: games / m,
      banRate: bans / m,
      winRate,
      tier: tierFor(winRate, games),
    };
  }

  /** All champions seen in `role`, best shrunk win rate first. */
  championStats(role: Role): ChampionRoleStat[] {
    const c = this.ctx();
    if (!c.patch) return [];
    const rows = this.s.champRole.all(...this.blendArgs(c, 2), role) as Array<{ id: number; games: number; wins: number }>;
    const bans = new Map((this.s.bans.all(...this.blendArgs(c, 1)) as Array<{ id: number; bans: number }>).map((r) => [r.id, r.bans]));
    return rows
      .filter((r) => r.games > 0)
      .map((r) => this.champStat(c, r.id, role, r.games, r.wins, bans.get(r.id) ?? 0))
      .sort((a, b) => b.winRate - a.winRate || b.games - a.games);
  }

  championStat(championId: number, role: Role): ChampionRoleStat | null {
    const c = this.ctx();
    if (!c.patch) return null;
    const r = this.s.champOne.get(...this.blendArgs(c, 2), role, championId) as { games: number | null; wins: number | null } | undefined;
    if (!r?.games) return null;
    const b = this.s.banOne.get(...this.blendArgs(c, 1), championId) as { bans: number | null } | undefined;
    return this.champStat(c, championId, role, r.games, r.wins ?? 0, b?.bans ?? 0);
  }

  matchup(championId: number, opponentId: number, role: Role): MatchupStat | null {
    const c = this.ctx();
    if (!c.patch) return null;
    const r = this.s.matchup.get(...this.blendArgs(c, 2), championId, opponentId, role) as { games: number | null; wins: number | null } | undefined;
    if (!r?.games) return null;
    const wins = r.wins ?? 0;
    return { championId, opponentId, role, games: Math.round(r.games), wins: Math.round(wins), winRate: shrink(wins, r.games, MATCHUP_K) };
  }

  matchups(championId: number, role: Role): MatchupStat[] {
    const c = this.ctx();
    if (!c.patch) return [];
    const key = `${championId}|${role}`;
    const hit = this.matchupsCache.get(key);
    if (hit) return hit;
    const rows = this.s.matchupsOf.all(...this.blendArgs(c, 2), championId, role) as Array<{ id: number; games: number; wins: number }>;
    const out = rows.filter((r) => r.games > 0).map((r) => ({
      championId, opponentId: r.id, role, games: Math.round(r.games), wins: Math.round(r.wins), winRate: shrink(r.wins, r.games, MATCHUP_K),
    }));
    this.matchupsCache.set(key, out);
    return out;
  }

  duo(championId: number, role: Role, partnerId: number, partnerRole: Role): DuoStat | null {
    const c = this.ctx();
    if (!c.patch) return null;
    const r = this.s.duo.get(...this.blendArgs(c, 2), championId, role, partnerId, partnerRole) as { games: number | null; wins: number | null } | undefined;
    if (!r?.games) return null;
    const wins = r.wins ?? 0;
    return { championId, role, partnerId, partnerRole, games: Math.round(r.games), wins: Math.round(wins), winRate: shrink(wins, r.games, MATCHUP_K) };
  }

  build(championId: number, role: Role): BuildStat | null {
    const c = this.ctx();
    if (!c.patch) return null;
    const champ = this.s.champOne.get(...this.blendArgs(c, 2), role, championId) as { games: number | null } | undefined;
    const games = champ?.games ?? 0;
    if (!games) return null;
    const items = this.s.items.all(...this.blendArgs(c, 2), championId, role) as Array<{ id: number; games: number; wins: number }>;
    const keystones = this.s.keystones.all(...this.blendArgs(c, 2), championId, role) as Array<{ id: number; games: number; wins: number }>;
    const spells = this.s.spells.all(...this.blendArgs(c, 1), championId, role) as Array<{ spells: string; games: number }>;
    return {
      championId, role, games: Math.round(games),
      items: items.map((r) => ({ itemId: r.id, pickRate: r.games / games, winRate: shrink(r.wins, r.games, MATCHUP_K) })),
      keystones: keystones.map((r) => ({ perkId: r.id, pickRate: r.games / games, winRate: shrink(r.wins, r.games, MATCHUP_K) })),
      summonerSpells: spells.map((r) => ({ spells: r.spells.split(',').map(Number), pickRate: r.games / games })),
    };
  }

  /** Per-role means / SDs. Null below MIN_BENCH_SAMPLE player-games. Metrics without data read {mean: 0, sd: 0}. */
  benchmarks(role: Role): RoleBenchmarks | null {
    const c = this.ctx();
    if (!c.patch || !(ROLES as readonly string[]).includes(role)) return null;
    const rows = this.s.bench.all(...this.blendArgs(c, 3), role) as Array<{ metric: string; n: number; sum: number; sumsq: number }>;
    const byMetric = new Map(rows.map((r) => [r.metric, r]));
    const sample = byMetric.get('csPerMin')?.n ?? 0;
    if (sample < MIN_BENCH_SAMPLE) return null;
    const metrics = {} as RoleBenchmarks['metrics'];
    for (const m of BENCHMARK_METRICS) {
      const r = byMetric.get(m);
      if (!r || r.n <= 0) {
        metrics[m] = { mean: 0, sd: 0 };
        continue;
      }
      const mean = r.sum / r.n;
      metrics[m] = { mean, sd: Math.sqrt(Math.max(0, r.sumsq / r.n - mean * mean)) };
    }
    return { role, sample: Math.round(sample), metrics };
  }
}

