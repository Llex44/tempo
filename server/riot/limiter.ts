/**
 * Client-side rate limiter for the Riot API. One instance per routing host (Riot counts limits per
 * platform / regional host).
 *
 * - Starts with development-key limits (20 / 1 s, 100 / 120 s) and learns the real ones from
 *   `X-App-Rate-Limit`, `X-App-Rate-Limit-Count`, `X-Method-Rate-Limit` and `X-Method-Rate-Limit-Count`.
 * - Honours `Retry-After` on 429 (application- or method-scoped depending on `X-Rate-Limit-Type`).
 * - Two priorities: queued 'interactive' requests are always granted before any 'background' one, and
 *   background work may only use ~70 % of every window, so a user click never waits behind the crawler.
 * - Sliding-window logs (conservative compared with Riot's fixed windows).
 */

export type Priority = 'interactive' | 'background';

export interface RateLimit {
  limit: number;
  windowMs: number;
}

export interface LimiterOptions {
  now?: () => number;
  /** Must resolve after `ms`; should resolve early (or never) when `signal` aborts. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  appLimits?: RateLimit[];
  /** Share of each window background requests may use (default 0.7). */
  backgroundShare?: number;
}

export const DEV_KEY_LIMITS: RateLimit[] = [
  { limit: 20, windowMs: 1_000 },
  { limit: 100, windowMs: 120_000 },
];

interface Bucket {
  limits: RateLimit[];
  /** Ascending grant timestamps. */
  log: number[];
  blockedUntil: number;
}

interface Waiter {
  method: string;
  priority: Priority;
  resolve: () => void;
}

export function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** "20:1,100:120" → [{limit: 20, windowMs: 1000}, {limit: 100, windowMs: 120000}]. */
export function parseLimitHeader(value: string | null | undefined): RateLimit[] {
  if (!value) return [];
  const out: RateLimit[] = [];
  for (const part of value.split(',')) {
    const [a, b] = part.trim().split(':');
    const limit = Number(a);
    const sec = Number(b);
    if (Number.isFinite(limit) && Number.isFinite(sec) && limit > 0 && sec > 0) out.push({ limit, windowMs: sec * 1000 });
  }
  return out;
}

type HeaderBag = { get(name: string): string | null } | Record<string, string | undefined>;
function header(h: HeaderBag | undefined, name: string): string | null {
  if (!h) return null;
  if (typeof (h as any).get === 'function') return (h as any).get(name);
  const rec = h as Record<string, string | undefined>;
  const lower = name.toLowerCase();
  for (const k of Object.keys(rec)) if (k.toLowerCase() === lower) return rec[k] ?? null;
  return null;
}

export class RateLimiter {
  private readonly now: () => number;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly share: number;
  private readonly app: Bucket;
  private readonly methods = new Map<string, Bucket>();
  private readonly queue: Waiter[] = [];
  private pumping = false;
  private wakeCtl: AbortController | null = null;

  constructor(opts: LimiterOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? defaultSleep;
    this.share = opts.backgroundShare ?? 0.7;
    this.app = { limits: (opts.appLimits ?? DEV_KEY_LIMITS).map((l) => ({ ...l })), log: [], blockedUntil: 0 };
  }

  /** Resolves when a request for `method` may be sent. The grant is recorded immediately. */
  acquire(method: string, priority: Priority = 'interactive'): Promise<void> {
    return new Promise<void>((resolve) => {
      this.queue.push({ method, priority, resolve });
      this.kick();
    });
  }

  /** Feed response headers back so limits / counts / Retry-After are learned. */
  update(method: string, headers: HeaderBag | undefined, status: number): void {
    const now = this.now();
    const appLimits = parseLimitHeader(header(headers, 'X-App-Rate-Limit'));
    if (appLimits.length) this.app.limits = appLimits;
    this.syncCounts(this.app, parseLimitHeader(header(headers, 'X-App-Rate-Limit-Count')), now);

    const methodLimits = parseLimitHeader(header(headers, 'X-Method-Rate-Limit'));
    if (methodLimits.length) this.bucket(method).limits = methodLimits;
    const m = this.methods.get(method);
    if (m) this.syncCounts(m, parseLimitHeader(header(headers, 'X-Method-Rate-Limit-Count')), now);

    if (status === 429) {
      const ra = Number(header(headers, 'Retry-After'));
      const waitMs = Number.isFinite(ra) && ra > 0 ? ra * 1000 : 1000;
      const type = (header(headers, 'X-Rate-Limit-Type') ?? '').toLowerCase();
      const target = type === 'application' ? this.app : this.bucket(method);
      target.blockedUntil = Math.max(target.blockedUntil, now + waitMs);
    }
    this.kick();
  }

  /** Number of queued requests by priority (for status displays and tests). */
  pending(): { interactive: number; background: number } {
    let interactive = 0;
    for (const w of this.queue) if (w.priority === 'interactive') interactive++;
    return { interactive, background: this.queue.length - interactive };
  }

  /** Current application limits (learned or default). */
  appLimits(): RateLimit[] {
    return this.app.limits.map((l) => ({ ...l }));
  }

  /** Milliseconds until a request for `method` at `priority` could be granted (0 = now). */
  waitTime(method: string, priority: Priority = 'interactive'): number {
    const now = this.now();
    return Math.max(this.bucketWait(this.app, priority, now), this.bucketWait(this.methods.get(method), priority, now));
  }

  // ───────────── internals ─────────────

  private bucket(method: string): Bucket {
    let b = this.methods.get(method);
    if (!b) {
      b = { limits: [], log: [], blockedUntil: 0 };
      this.methods.set(method, b);
    }
    return b;
  }

  private cap(limit: number, priority: Priority): number {
    return priority === 'interactive' ? limit : Math.max(1, Math.floor(limit * this.share));
  }

  private bucketWait(b: Bucket | undefined, priority: Priority, now: number): number {
    if (!b) return 0;
    let wait = Math.max(0, b.blockedUntil - now);
    for (const { limit, windowMs } of b.limits) {
      const cap = this.cap(limit, priority);
      const inWindow = this.countSince(b.log, now - windowMs);
      if (inWindow < cap) continue;
      // Wait until enough of the oldest grants in the window have aged out to leave room for one more.
      const start = b.log.length - inWindow;
      const oldestToExpire = b.log[start + (inWindow - cap)];
      wait = Math.max(wait, oldestToExpire + windowMs - now);
    }
    return wait;
  }

  /** Count entries with timestamp > since (log is ascending). */
  private countSince(log: number[], since: number): number {
    let lo = 0;
    let hi = log.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (log[mid] > since) hi = mid;
      else lo = mid + 1;
    }
    return log.length - lo;
  }

  private prune(b: Bucket, now: number): void {
    const maxWindow = b.limits.reduce((m, l) => Math.max(m, l.windowMs), 0);
    const keep = this.countSince(b.log, now - maxWindow);
    if (keep < b.log.length) b.log.splice(0, b.log.length - keep);
  }

  /** If Riot counted more requests than we did (e.g. another process shares the key), catch up. */
  private syncCounts(b: Bucket, counts: RateLimit[], now: number): void {
    for (const c of counts) {
      const local = this.countSince(b.log, now - c.windowMs);
      for (let i = local; i < c.limit; i++) b.log.push(now);
    }
  }

  private grant(w: Waiter, now: number): void {
    this.prune(this.app, now);
    this.app.log.push(now);
    const m = this.methods.get(w.method);
    if (m) {
      this.prune(m, now);
      m.log.push(now);
    } else {
      // Track the method even before its limits are known, so counts are right once they are learned.
      this.bucket(w.method).log.push(now);
    }
    w.resolve();
  }

  private kick(): void {
    if (this.wakeCtl) {
      this.wakeCtl.abort();
      this.wakeCtl = null;
    }
    if (!this.pumping) void this.pump();
  }

  private async pump(): Promise<void> {
    this.pumping = true;
    try {
      while (this.queue.length) {
        const now = this.now();
        const hasInteractive = this.queue.some((w) => w.priority === 'interactive');
        let minWait = Infinity;
        let grantedIdx = -1;
        for (let i = 0; i < this.queue.length; i++) {
          const w = this.queue[i];
          // Background never goes while an interactive request is waiting.
          if (hasInteractive && w.priority !== 'interactive') continue;
          const wait = this.waitTime(w.method, w.priority);
          if (wait <= 0) {
            grantedIdx = i;
            break;
          }
          minWait = Math.min(minWait, wait);
        }
        if (grantedIdx >= 0) {
          const [w] = this.queue.splice(grantedIdx, 1);
          this.grant(w, now);
          continue;
        }
        const ctl = new AbortController();
        this.wakeCtl = ctl;
        await this.sleep(Number.isFinite(minWait) ? minWait : 1000, ctl.signal);
        if (this.wakeCtl === ctl) this.wakeCtl = null;
      }
    } finally {
      this.pumping = false;
    }
  }
}
