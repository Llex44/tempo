import { RateLimiter, defaultSleep } from './limiter.ts';
import type { Priority } from './limiter.ts';

/**
 * Thin Riot API client (account-v1, summoner-v4, league-v4, champion-mastery-v4, match-v5, lol-status-v4).
 * Every request goes through a per-host rate limiter. The API key is sent only in the X-Riot-Token header
 * and never appears in errors or logs.
 */

export type RiotErrorKind = 'NO_KEY' | 'KEY_INVALID' | 'NOT_FOUND' | 'RATE_LIMITED' | 'SERVER' | 'NETWORK';

export class RiotApiError extends Error {
  readonly status: number;
  readonly kind: RiotErrorKind;
  constructor(kind: RiotErrorKind, status: number, message: string) {
    super(message);
    this.name = 'RiotApiError';
    this.kind = kind;
    this.status = status;
  }
}

export const isRiotError = (err: unknown, ...kinds: RiotErrorKind[]): err is RiotApiError =>
  err instanceof RiotApiError && (kinds.length === 0 || kinds.includes(err.kind));

export type Region = 'americas' | 'europe' | 'asia' | 'sea';

const MATCH_REGION: Record<string, Region> = {
  na1: 'americas', br1: 'americas', la1: 'americas', la2: 'americas',
  euw1: 'europe', eun1: 'europe', tr1: 'europe', ru: 'europe', me1: 'europe',
  kr: 'asia', jp1: 'asia',
  oc1: 'sea', ph2: 'sea', sg2: 'sea', th2: 'sea', tw2: 'sea', vn2: 'sea',
};

/** Regional routing value for match-v5 from a platform id ("euw1" → "europe"). Unknown → americas. */
export function matchRegion(platform: string): Region {
  return MATCH_REGION[platform.trim().toLowerCase()] ?? 'americas';
}

/** Regional routing value for account-v1 (served only by americas / europe / asia; accounts are global). */
export function accountRegion(platform: string): Exclude<Region, 'sea'> {
  const r = matchRegion(platform);
  return r === 'sea' ? 'asia' : r;
}

export interface RiotAccount { puuid: string; gameName?: string; tagLine?: string }
export interface Summoner { puuid: string; profileIconId: number; summonerLevel: number; revisionDate?: number; id?: string; accountId?: string }
export interface LeagueEntry {
  queueType: string; tier: string; rank: string; leaguePoints: number; wins: number; losses: number;
  puuid?: string; leagueId?: string; hotStreak?: boolean; veteran?: boolean; freshBlood?: boolean; inactive?: boolean;
}
export interface ChampionMastery { puuid?: string; championId: number; championLevel: number; championPoints: number; lastPlayTime: number }
export interface MatchIdQuery {
  queue?: number;
  start?: number;
  count?: number;
  /** Epoch seconds (Riot's convention). Millisecond values are detected and converted. */
  startTime?: number;
}

export interface RiotClientOptions {
  apiKey: () => string;
  /** Platform id, e.g. "euw1". */
  platform: () => string;
  fetchImpl?: typeof fetch;
  /** Retries for 429 / 5xx / network errors (default 3). */
  maxRetries?: number;
  /** Injected for tests. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
  timeoutMs?: number;
}

export class RiotClient {
  private readonly opts: RiotClientOptions;
  private readonly fetchImpl: typeof fetch;
  private readonly limiters = new Map<string, RateLimiter>();

  constructor(opts: RiotClientOptions) {
    this.opts = opts;
    this.fetchImpl = opts.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  }

  /** Limiter for a host (exposed for status displays and tests). */
  limiter(host: string): RateLimiter {
    let l = this.limiters.get(host);
    if (!l) {
      l = new RateLimiter({ now: this.opts.now, sleep: this.opts.sleep });
      this.limiters.set(host, l);
    }
    return l;
  }

  private platform(): string {
    return (this.opts.platform() || 'na1').trim().toLowerCase();
  }

  private platformHost(): string { return `${this.platform()}.api.riotgames.com`; }
  private accountHost(): string { return `${accountRegion(this.platform())}.api.riotgames.com`; }
  /** Match ids carry their platform ("EUW1_123"); route by that so old ids keep working after a platform change. */
  private matchHost(matchId?: string): string {
    const prefix = matchId?.includes('_') ? matchId.split('_')[0].toLowerCase() : '';
    const platform = prefix && MATCH_REGION[prefix] ? prefix : this.platform();
    return `${matchRegion(platform)}.api.riotgames.com`;
  }

  accountByRiotId(gameName: string, tagLine: string, priority: Priority = 'interactive'): Promise<RiotAccount> {
    return this.get(this.accountHost(), `/riot/account/v1/accounts/by-riot-id/${enc(gameName)}/${enc(tagLine)}`, 'account-v1.byRiotId', priority);
  }

  accountByPuuid(puuid: string, priority: Priority = 'interactive'): Promise<RiotAccount> {
    return this.get(this.accountHost(), `/riot/account/v1/accounts/by-puuid/${enc(puuid)}`, 'account-v1.byPuuid', priority);
  }

  summonerByPuuid(puuid: string, priority: Priority = 'interactive'): Promise<Summoner> {
    return this.get(this.platformHost(), `/lol/summoner/v4/summoners/by-puuid/${enc(puuid)}`, 'summoner-v4.byPuuid', priority);
  }

  async leagueEntriesByPuuid(puuid: string, priority: Priority = 'interactive'): Promise<LeagueEntry[]> {
    const out = await this.get<LeagueEntry[]>(this.platformHost(), `/lol/league/v4/entries/by-puuid/${enc(puuid)}`, 'league-v4.byPuuid', priority);
    return Array.isArray(out) ? out : [];
  }

  async championMasteries(puuid: string, count = 10, priority: Priority = 'interactive'): Promise<ChampionMastery[]> {
    const out = await this.get<ChampionMastery[]>(
      this.platformHost(),
      `/lol/champion-mastery/v4/champion-masteries/by-puuid/${enc(puuid)}/top?count=${Math.max(1, Math.floor(count))}`,
      'champion-mastery-v4.top',
      priority,
    );
    return Array.isArray(out) ? out : [];
  }

  async matchIds(puuid: string, q: MatchIdQuery = {}, priority: Priority = 'interactive'): Promise<string[]> {
    const params = new URLSearchParams();
    if (q.queue != null) params.set('queue', String(q.queue));
    if (q.start != null) params.set('start', String(Math.max(0, Math.floor(q.start))));
    params.set('count', String(Math.min(100, Math.max(1, Math.floor(q.count ?? 20)))));
    if (q.startTime != null) {
      const sec = q.startTime > 1e11 ? Math.floor(q.startTime / 1000) : Math.floor(q.startTime);
      params.set('startTime', String(sec));
    }
    const out = await this.get<string[]>(this.matchHost(), `/lol/match/v5/matches/by-puuid/${enc(puuid)}/ids?${params}`, 'match-v5.ids', priority);
    return Array.isArray(out) ? out.filter((x) => typeof x === 'string') : [];
  }

  /** Raw match-v5 MatchDto. */
  match(id: string, priority: Priority = 'interactive'): Promise<any> {
    return this.get(this.matchHost(id), `/lol/match/v5/matches/${enc(id)}`, 'match-v5.match', priority);
  }

  /** Raw match-v5 TimelineDto. */
  timeline(id: string, priority: Priority = 'interactive'): Promise<any> {
    return this.get(this.matchHost(id), `/lol/match/v5/matches/${enc(id)}/timeline`, 'match-v5.timeline', priority);
  }

  /** Cheap validity check against lol-status-v4. Development keys expire every 24 h, so 'invalid' is common. */
  async keyStatus(): Promise<'ok' | 'missing' | 'invalid' | 'unreachable'> {
    if (!this.opts.apiKey()?.trim()) return 'missing';
    try {
      await this.get(this.platformHost(), '/lol/status/v4/platform-data', 'lol-status-v4.platformData', 'interactive', 1);
      return 'ok';
    } catch (err) {
      if (!(err instanceof RiotApiError)) return 'unreachable';
      switch (err.kind) {
        case 'NO_KEY': return 'missing';
        case 'KEY_INVALID': return 'invalid';
        case 'RATE_LIMITED': return 'ok'; // the key was accepted; we are just busy
        case 'NOT_FOUND': return 'ok';
        default: return 'unreachable';
      }
    }
  }

  // ───────────── transport ─────────────

  private async get<T = any>(host: string, path: string, method: string, priority: Priority, retries = this.opts.maxRetries ?? 3): Promise<T> {
    const key = this.opts.apiKey()?.trim();
    if (!key) throw new RiotApiError('NO_KEY', 0, 'No Riot API key configured');
    const limiter = this.limiter(host);
    const sleep = this.opts.sleep ?? defaultSleep;
    const url = `https://${host}${path}`;
    const label = `${method} ${path.split('?')[0]}`;

    for (let attempt = 0; ; attempt++) {
      await limiter.acquire(method, priority);
      let res: Response;
      try {
        res = await this.fetchImpl(url, {
          headers: { 'X-Riot-Token': key, Accept: 'application/json' },
          signal: AbortSignal.timeout(this.opts.timeoutMs ?? 20_000),
        });
      } catch (err) {
        if (attempt < retries) {
          await sleep(backoff(attempt));
          continue;
        }
        throw new RiotApiError('NETWORK', 0, `Riot API unreachable (${label}): ${errorName(err)}`);
      }

      limiter.update(method, res.headers, res.status);
      if (res.ok) {
        try {
          return (await res.json()) as T;
        } catch {
          throw new RiotApiError('SERVER', res.status, `Riot API returned invalid JSON (${label})`);
        }
      }
      // Drain the body so the connection can be reused; content is not logged (it never contains the key, but keep it short).
      await res.text().catch(() => '');
      const s = res.status;
      if (s === 401 || s === 403) throw new RiotApiError('KEY_INVALID', s, `Riot API key rejected (${s}). Development keys expire every 24 hours — paste a fresh one in Settings.`);
      if (s === 404) throw new RiotApiError('NOT_FOUND', s, `Not found (${label})`);
      if (s === 429) {
        if (attempt < retries) continue; // the limiter now holds requests back for Retry-After
        throw new RiotApiError('RATE_LIMITED', s, `Rate limited by the Riot API (${label})`);
      }
      if (s >= 500) {
        if (attempt < retries) {
          await sleep(backoff(attempt));
          continue;
        }
        throw new RiotApiError('SERVER', s, `Riot API error ${s} (${label})`);
      }
      // Other 4xx (e.g. 400 bad request): not retryable. The kind union has no better fit than SERVER.
      throw new RiotApiError('SERVER', s, `Riot API rejected the request with ${s} (${label})`);
    }
  }
}

const enc = (s: string) => encodeURIComponent(s);
const backoff = (attempt: number) => Math.min(8_000, 500 * 2 ** attempt) + Math.floor(Math.random() * 250);
const errorName = (err: unknown) => (err instanceof Error ? err.name === 'TimeoutError' ? 'timed out' : err.message : String(err));
