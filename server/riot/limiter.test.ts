import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RateLimiter, parseLimitHeader } from './limiter.ts';
import type { Priority } from './limiter.ts';

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
};

function fakeClock() {
  let t = 0;
  const timers: Array<{ at: number; resolve: () => void; done: boolean }> = [];
  return {
    now: () => t,
    sleep: (ms: number, signal?: AbortSignal) =>
      new Promise<void>((resolve) => {
        const timer = { at: t + ms, resolve, done: false };
        timers.push(timer);
        signal?.addEventListener('abort', () => { if (!timer.done) { timer.done = true; resolve(); } }, { once: true });
      }),
    async advance(ms: number) {
      const target = t + ms;
      for (;;) {
        await flush();
        const due = timers.filter((x) => !x.done && x.at <= target).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        t = Math.max(t, due.at);
        due.done = true;
        due.resolve();
      }
      t = target;
      await flush();
    },
  };
}

function track(l: RateLimiter, method: string, priority: Priority, log: string[], label: string) {
  void l.acquire(method, priority).then(() => log.push(label));
}

test('parseLimitHeader', () => {
  assert.deepEqual(parseLimitHeader('20:1,100:120'), [{ limit: 20, windowMs: 1000 }, { limit: 100, windowMs: 120000 }]);
  assert.deepEqual(parseLimitHeader(''), []);
  assert.deepEqual(parseLimitHeader('garbage'), []);
});

test('dev defaults: 20 per second, 21st waits for the window', async () => {
  const c = fakeClock();
  const l = new RateLimiter({ now: c.now, sleep: c.sleep });
  const log: string[] = [];
  for (let i = 0; i < 21; i++) track(l, 'm', 'interactive', log, `r${i}`);
  await c.advance(0);
  assert.equal(log.length, 20);
  await c.advance(999);
  assert.equal(log.length, 20);
  await c.advance(1);
  assert.equal(log.length, 21);
});

test('120 s window: 100 requests then wait until the oldest ages out', async () => {
  const c = fakeClock();
  const l = new RateLimiter({ now: c.now, sleep: c.sleep });
  const log: string[] = [];
  for (let i = 0; i < 101; i++) track(l, 'm', 'interactive', log, `r${i}`);
  await c.advance(5_000); // 5 seconds × 20 = 100
  assert.equal(log.length, 100);
  await c.advance(110_000);
  assert.equal(log.length, 100);
  await c.advance(5_000); // first grant at t=0 ages out at t=120 000
  assert.equal(log.length, 101);
});

test('background may use only ~70% of a window', async () => {
  const c = fakeClock();
  const l = new RateLimiter({ now: c.now, sleep: c.sleep });
  const log: string[] = [];
  for (let i = 0; i < 20; i++) track(l, 'm', 'background', log, `b${i}`);
  await c.advance(0);
  assert.equal(log.length, 14);
  // Interactive still has headroom in the same second.
  track(l, 'm', 'interactive', log, 'i0');
  await c.advance(0);
  assert.equal(log.at(-1), 'i0');
  assert.equal(l.waitTime('m', 'background'), 1000);
});

test('interactive always goes before queued background', async () => {
  const c = fakeClock();
  const l = new RateLimiter({ now: c.now, sleep: c.sleep, appLimits: [{ limit: 2, windowMs: 1000 }] });
  const log: string[] = [];
  track(l, 'm', 'interactive', log, 'fill1');
  track(l, 'm', 'interactive', log, 'fill2');
  await c.advance(0);
  for (let i = 0; i < 3; i++) track(l, 'm', 'background', log, `b${i}`);
  track(l, 'm', 'interactive', log, 'i0');
  track(l, 'm', 'interactive', log, 'i1');
  await c.advance(1000);
  assert.deepEqual(log.slice(2), ['i0', 'i1']);
  await c.advance(1000);
  // Background cap is floor(2 × 0.7) = 1 per window.
  assert.deepEqual(log.slice(4), ['b0']);
  await c.advance(1000);
  assert.deepEqual(log.slice(4), ['b0', 'b1']);
});

test('learns limits and counts from headers', async () => {
  const c = fakeClock();
  const l = new RateLimiter({ now: c.now, sleep: c.sleep });
  await l.acquire('m');
  l.update('m', new Headers({ 'X-App-Rate-Limit': '5:1,50:10', 'X-App-Rate-Limit-Count': '3:1,3:10', 'X-Method-Rate-Limit': '2:10' }), 200);
  assert.deepEqual(l.appLimits(), [{ limit: 5, windowMs: 1000 }, { limit: 50, windowMs: 10000 }]);
  // App window: 3 used (server count) → 2 left. Method window: 1 used of 2 → 1 left.
  assert.equal(l.waitTime('other'), 0);
  assert.equal(l.waitTime('m'), 0);
  await l.acquire('m');
  assert.equal(l.waitTime('m'), 10_000);
  await l.acquire('other');
  assert.equal(l.waitTime('other'), 1000);
});

test('Retry-After on 429 blocks the app or just the method', async () => {
  const c = fakeClock();
  const l = new RateLimiter({ now: c.now, sleep: c.sleep });
  l.update('m', { 'Retry-After': '3', 'X-Rate-Limit-Type': 'method' }, 429);
  assert.equal(l.waitTime('m'), 3000);
  assert.equal(l.waitTime('x'), 0);
  l.update('m', { 'Retry-After': '5', 'X-Rate-Limit-Type': 'application' }, 429);
  assert.equal(l.waitTime('x'), 5000);
  const log: string[] = [];
  track(l, 'x', 'interactive', log, 'x');
  await c.advance(4999);
  assert.equal(log.length, 0);
  await c.advance(1);
  assert.deepEqual(log, ['x']);
});
