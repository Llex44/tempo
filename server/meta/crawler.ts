import { kvGet, kvSet } from '../db.ts';
import { RiotApiError } from '../riot/client.ts';
import type { RiotClient } from '../riot/client.ts';
import { defaultSleep } from '../riot/limiter.ts';
import { normalizeMatch } from '../riot/normalize.ts';
import { BLEND_UNTIL, comparePatch } from './store.ts';
import type { MetaStore } from './store.ts';

/**
 * Snowball sampler that builds the meta sample around the player's own skill bracket: start from the
 * player, read their recent ranked solo games, then hop to random co-players (who are matched at a similar
 * MMR), and so on. All requests are 'background' priority so interactive calls always go first.
 *
 * Privacy: only puuids are kept in the frontier (no names), and only aggregates reach the MetaStore.
 */

const FRONTIER_KEY = 'meta.crawlFrontier';
const RANKED_SOLO = 420;
const DAY_MS = 86_400_000;

/** The subset of RiotClient the crawler uses (lets tests pass a fake). */
export type CrawlerClient = Pick<RiotClient, 'matchIds' | 'match'>;

export interface CrawlerOptions {
  /** Max matches ingested per session (default 2500). */
  budget?: number;
  /** Max puuids held in memory (default 400). */
  frontierSize?: number;
  /** Puuids persisted to kv for the next run (default 40). */
  persistSize?: number;
  /** Look-back window for match ids (default 14 days). */
  days?: number;
  /** Match ids requested per player (default 20). */
  idsPerPlayer?: number;
  /** Pause before each request, given the size of the newest patch's sample (default: samplerPace). */
  pace?: (sampleSize: number) => number;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
}

/** Sample size at which win rates and tiers are about as good as this sampler can make them. */
export const SAMPLE_ENOUGH = 5000;

/**
 * How long to wait before the next request. A young sample is filled as fast as the rate limit allows; past
 * the point where the previous patch stops being blended in, a slower pace; once it is large, a trickle that
 * only keeps it fresh and notices a new patch (whose sample then starts small, and fast, again).
 */
export function samplerPace(sampleSize: number): number {
  if (sampleSize < BLEND_UNTIL) return 0;
  if (sampleSize < SAMPLE_ENOUGH) return 5_000;
  return 60_000;
}

/** True when `patch` is no older than the patch before `newest` ("16.23" allows 16.22 and 16.23). */
export function patchIsRecent(patch: string, newest: string | null): boolean {
  if (!newest) return true;
  const [pm, pn] = patch.split('.').map(Number);
  const [nm, nn] = newest.split('.').map(Number);
  if (!Number.isFinite(pm) || !Number.isFinite(pn)) return false;
  if (pm > nm || (pm === nm && pn >= nn - 1)) return true;
  // Season rollover: on X.1 the previous patch is the last one of the previous major.
  return pm === nm - 1 && nn === 1 && pn >= 20;
}

export class MetaCrawler {
  private readonly client: CrawlerClient;
  private readonly store: MetaStore;
  private readonly budget: number;
  private readonly frontierSize: number;
  private readonly persistSize: number;
  private readonly days: number;
  private readonly idsPerPlayer: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly random: () => number;
  private readonly pace: (sampleSize: number) => number;

  private running = false;
  private paused = false;
  private resume: Array<() => void> = [];
  private ingested = 0;
  private lastError: string | null = null;
  private loop: Promise<void> | null = null;
  private abort: AbortController | null = null;

  constructor(client: CrawlerClient, store: MetaStore, opts: CrawlerOptions = {}) {
    this.client = client;
    this.store = store;
    this.budget = opts.budget ?? 2500;
    this.frontierSize = opts.frontierSize ?? 400;
    this.persistSize = opts.persistSize ?? 40;
    this.days = opts.days ?? 14;
    this.idsPerPlayer = opts.idsPerPlayer ?? 20;
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? defaultSleep;
    this.random = opts.random ?? Math.random;
    this.pace = opts.pace ?? samplerPace;
  }

  /** Start a session from `seedPuuid` (no-op if already running). */
  start(seedPuuid: string): void {
    if (this.running) return;
    this.running = true;
    this.ingested = 0;
    this.lastError = null;
    this.abort = new AbortController();
    this.store.setCrawling(!this.paused);
    this.loop = this.run(seedPuuid).finally(() => {
      this.running = false;
      this.store.setCrawling(false);
    });
  }

  stop(): void {
    this.running = false;
    this.abort?.abort();
    this.release();
  }

  /**
   * Hold the sampler between requests (champion select and games in progress), without losing its place.
   * A request already on the wire finishes; nothing new is sent until it is resumed.
   */
  setPaused(on: boolean): void {
    if (this.paused === on) return;
    this.paused = on;
    if (on) this.abort?.abort(); else this.release();
    this.store.setCrawling(this.running && !on);
  }

  private release(): void {
    for (const r of this.resume.splice(0)) r();
  }

  /** Waits while paused, then (unless stopped) the pace for the current sample size. */
  private async gate(): Promise<void> {
    for (;;) {
      while (this.paused && this.running) await new Promise<void>((r) => this.resume.push(r));
      if (!this.running) return;
      const ms = this.pace(this.store.snapshot().matches);
      if (ms <= 0) return;
      await this.sleep(ms, this.signal());
      // Paused during the wait: wait for the resume, then pace again.
      if (!this.paused) return;
    }
  }

  /** The abort signal for sleeps; renewed after a pause, which aborts the current one to stop waiting early. */
  private signal(): AbortSignal | undefined {
    if (this.abort?.signal.aborted && this.running) this.abort = new AbortController();
    return this.abort?.signal;
  }

  /**
   * Players to branch out from. Needed because the player's own games are usually counted before the sampler
   * starts: it then finds nothing new under the seed and would have nowhere to go.
   */
  addSeeds(puuids: string[]): void {
    for (const p of puuids) if (p && this.pendingSeeds.length < this.frontierSize) this.pendingSeeds.push(p);
  }

  status(): { running: boolean; paused: boolean; ingestedThisSession: number; lastError: string | null } {
    return { running: this.running, paused: this.running && this.paused, ingestedThisSession: this.ingested, lastError: this.lastError };
  }

  /** Resolves when the current session ends (for tests and shutdown). */
  async whenIdle(): Promise<void> {
    await this.loop;
  }

  private pendingSeeds: string[] = [];

  private async run(seed: string): Promise<void> {
    const frontier: string[] = [];
    const inFrontier = new Set<string>();
    const visited = new Set<string>();
    const seen = new Set<string>();
    let newest = this.store.newestPatch();
    let errors = 0;

    const add = (puuid: string) => {
      if (!puuid || puuid === 'BOT' || visited.has(puuid) || inFrontier.has(puuid)) return;
      if (frontier.length < this.frontierSize) {
        frontier.push(puuid);
      } else {
        // Full: replace a random entry, so the frontier keeps mixing in new players.
        const i = Math.floor(this.random() * frontier.length);
        inFrontier.delete(frontier[i]);
        frontier[i] = puuid;
      }
      inFrontier.add(puuid);
    };
    const persist = () => {
      const copy = [...frontier];
      const out: string[] = [];
      while (copy.length && out.length < this.persistSize) out.push(copy.splice(Math.floor(this.random() * copy.length), 1)[0]);
      try { kvSet(FRONTIER_KEY, out); } catch { /* best effort */ }
    };

    const saved = kvGet<string[]>(FRONTIER_KEY);
    if (Array.isArray(saved)) for (const p of saved) if (typeof p === 'string' && p !== seed) add(p);

    let next: string | null = seed;
    while (this.running && this.ingested < this.budget) {
      for (const p of this.pendingSeeds.splice(0)) if (p !== seed) add(p);
      let puuid: string;
      if (next) {
        puuid = next;
        next = null;
      } else {
        if (!frontier.length) break; // nothing left to explore
        const i = Math.floor(this.random() * frontier.length);
        puuid = frontier[i];
        frontier[i] = frontier[frontier.length - 1];
        frontier.pop();
        inFrontier.delete(puuid);
      }
      visited.add(puuid);

      try {
        await this.gate();
        if (!this.running) break;
        const ids = await this.client.matchIds(
          puuid,
          { queue: RANKED_SOLO, count: this.idsPerPlayer, startTime: Math.floor((this.now() - this.days * DAY_MS) / 1000) },
          'background',
        );
        for (const id of ids) {
          if (!this.running || this.ingested >= this.budget) break;
          if (seen.has(id) || this.store.has(id)) continue;
          await this.gate();
          if (!this.running) break;
          seen.add(id);
          let raw: any;
          try {
            raw = await this.client.match(id, 'background');
          } catch (err) {
            if (err instanceof RiotApiError && err.kind === 'NOT_FOUND') continue;
            throw err;
          }
          if (Number(raw?.info?.queueId) !== RANKED_SOLO) continue;
          const game = normalizeMatch(raw);
          if (!patchIsRecent(game.patch, newest)) continue;
          if (!newest || comparePatch(game.patch, newest) > 0) newest = game.patch;
          if (this.store.ingest(game)) this.ingested++;
          for (const p of game.participants) if (p.puuid !== puuid) add(p.puuid);
        }
        errors = 0;
        persist();
      } catch (err) {
        if (err instanceof RiotApiError && (err.kind === 'KEY_INVALID' || err.kind === 'NO_KEY')) {
          this.lastError = err.message;
          break; // stop quietly; the UI surfaces the key problem
        }
        this.lastError = err instanceof Error ? err.message : String(err);
        errors++;
        // Put the player back so the work is retried later, then back off.
        visited.delete(puuid);
        add(puuid);
        if (errors >= 8) break;
        await this.sleep(Math.min(300_000, 5_000 * 2 ** (errors - 1)), this.signal());
      }
    }
    persist();
  }
}

