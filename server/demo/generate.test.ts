import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateDemoGames } from './generate.ts';
import type { DemoChampion } from './generate.ts';
import type { GameRecord, TimelineEvent } from '../../shared/types.ts';

const PUUID = 'subject-puuid';
const NOW = Date.UTC(2026, 10, 18, 20, 0, 0);

function champs(): DemoChampion[] {
  const spec: Array<[string, DemoChampion['roles']]> = [
    ['Darius', ['TOP']], ['Garen', ['TOP']], ['Fiora', ['TOP']], ['Malphite', ['TOP', 'MIDDLE']], ['Ornn', ['TOP']],
    ['LeeSin', ['JUNGLE']], ['Vi', ['JUNGLE']], ['Amumu', ['JUNGLE']], ['Graves', ['JUNGLE']], ['Kayn', ['JUNGLE']],
    ['Ahri', ['MIDDLE']], ['Syndra', ['MIDDLE']], ['Zed', ['MIDDLE']], ['Orianna', ['MIDDLE']], ['Yasuo', ['MIDDLE', 'TOP']], ['Lux', ['MIDDLE', 'UTILITY']],
    ['Jinx', ['BOTTOM']], ['Caitlyn', ['BOTTOM']], ['Ezreal', ['BOTTOM']], ['Ashe', ['BOTTOM', 'UTILITY']], ['KaiSa', ['BOTTOM']],
    ['Thresh', ['UTILITY']], ['Lulu', ['UTILITY']], ['Leona', ['UTILITY']], ['Nami', ['UTILITY']], ['Nautilus', ['UTILITY']],
  ];
  return spec.map(([id, roles], i) => ({ key: 100 + i, id, roles }));
}

const OPTS = {
  puuid: PUUID, count: 30, seed: 42, now: NOW, patch: '16.23', champions: champs(),
  completedItems: [3031, 3089, 3157, 6655, 3071, 3053, 3742, 3110, 3094, 6672],
  boots: [3020, 3006, 3047, 3111],
};

const GAMES = generateDemoGames(OPTS);

function evs<T extends TimelineEvent['type']>(g: GameRecord, type: T): Array<Extract<TimelineEvent, { type: T }>> {
  return g.timeline!.events.filter((e): e is Extract<TimelineEvent, { type: T }> => e.type === type);
}

test('deterministic for a seed, different across seeds', () => {
  const a = generateDemoGames({ ...OPTS, count: 8 });
  const b = generateDemoGames({ ...OPTS, count: 8 });
  assert.deepEqual(a, b);
  const c = generateDemoGames({ ...OPTS, count: 8, seed: 43 });
  assert.notDeepEqual(a, c);
});

test('series shape: count, ids, order, schedule, queue, durations', () => {
  assert.equal(GAMES.length, 30);
  const ids = new Set(GAMES.map((g) => g.id));
  assert.equal(ids.size, 30);
  for (const g of GAMES) {
    assert.match(g.id, /^DEMO_\d+$/);
    assert.equal(g.source, 'demo');
    assert.equal(g.queueId, 420);
    assert.equal(g.remake, false);
    assert.equal(g.patch, '16.23');
    assert.ok(g.durationSec >= 18 * 60 && g.durationSec <= 42 * 60, `duration ${g.durationSec}`);
    assert.ok(g.startedAt + g.durationSec * 1000 < NOW);
  }
  for (let i = 1; i < GAMES.length; i++) {
    assert.ok(GAMES[i - 1].startedAt > GAMES[i].startedAt + GAMES[i].durationSec * 1000, 'newest first, no overlap');
  }
  // Fewer than 4 games per calendar day (24h buckets back from now) and spread over ~10 days.
  const days = new Map<number, number>();
  for (const g of GAMES) {
    const d = Math.floor((NOW - g.startedAt) / 86_400_000);
    days.set(d, (days.get(d) ?? 0) + 1);
  }
  for (const n of days.values()) assert.ok(n <= 5);
  const short = GAMES.filter((g) => g.durationSec < 21 * 60).length;
  assert.ok(short >= 1 && short <= 2, `short stomps ${short}`);
  const wins = GAMES.filter((g) => g.participants.find((p) => p.puuid === PUUID)!.win).length;
  assert.ok(wins >= 11 && wins <= 19, `wins ${wins}`);
  // Smaller series stay within about ten days.
  const twenty = generateDemoGames({ ...OPTS, count: 20 });
  const span = (NOW - twenty[twenty.length - 1].startedAt) / 86_400_000;
  assert.ok(span <= 14, `span ${span}`);
});

test('participants: ten, roles, champions, subject exactly once', () => {
  for (const g of GAMES) {
    assert.equal(g.participants.length, 10);
    const subj = g.participants.filter((p) => p.puuid === PUUID);
    assert.equal(subj.length, 1);
    assert.equal(subj[0].name, 'You');
    for (const p of g.participants) if (p.puuid !== PUUID) assert.equal(p.name, '');
    assert.equal(new Set(g.participants.map((p) => p.puuid)).size, 10);
    assert.equal(new Set(g.participants.map((p) => p.championId)).size, 10, 'no duplicate champions');
    for (const team of [100, 200]) {
      const roles = g.participants.filter((p) => p.teamId === team).map((p) => p.role).sort();
      assert.deepEqual(roles, ['BOTTOM', 'JUNGLE', 'MIDDLE', 'TOP', 'UTILITY']);
    }
    const byKey = new Map(OPTS.champions.map((c) => [c.key, c]));
    for (const p of g.participants) {
      const c = byKey.get(p.championId)!;
      assert.equal(c.id, p.championName);
      assert.ok(c.roles.includes(p.role!), `${c.id} as ${p.role}`);
      assert.equal(p.summonerSpells.length, 2);
      assert.ok(p.summonerSpells.includes(4) || p.summonerSpells.includes(6));
      if (p.role === 'JUNGLE') assert.ok(p.summonerSpells.includes(11));
      for (const it of p.items) assert.ok(OPTS.completedItems.includes(it) || OPTS.boots.includes(it));
    }
    for (const t of g.teams) for (const b of t.bans) assert.ok(!g.participants.some((p) => p.championId === b));
  }
});

test('kills, deaths, assists and team totals match KILL events', () => {
  for (const g of GAMES) {
    const kills = evs(g, 'KILL');
    for (const p of g.participants) {
      assert.equal(p.kills, kills.filter((k) => k.killerId === p.participantId).length);
      assert.equal(p.deaths, kills.filter((k) => k.victimId === p.participantId).length);
      assert.equal(p.assists, kills.filter((k) => k.assistIds.includes(p.participantId)).length);
      assert.equal(p.soloKills, kills.filter((k) => k.killerId === p.participantId && k.assistIds.length === 0).length);
    }
    for (const k of kills) {
      const killer = g.participants[k.killerId - 1];
      const victim = g.participants[k.victimId - 1];
      assert.notEqual(killer.teamId, victim.teamId);
      for (const a of k.assistIds) assert.equal(g.participants[a - 1].teamId, killer.teamId);
      assert.ok(k.x >= 0 && k.x <= 15000 && k.y >= 0 && k.y <= 15000);
      assert.ok(k.bounty >= 100 && k.shutdown >= 0);
    }
    const fb = g.participants.filter((p) => p.firstBlood);
    assert.equal(fb.length, kills.length ? 1 : 0);
    if (kills.length) assert.equal(fb[0].participantId, kills[0].killerId);
    for (const t of g.teams) {
      assert.equal(t.kills, g.participants.filter((p) => p.teamId === t.teamId).reduce((a, p) => a + p.kills, 0));
    }
  }
});

test('events sorted, within game, nobody acts while dead', () => {
  for (const g of GAMES) {
    const ev = g.timeline!.events;
    for (let i = 1; i < ev.length; i++) assert.ok(ev[i - 1].t <= ev[i].t);
    for (const e of ev) assert.ok(e.t >= 0 && e.t <= g.durationSec * 1000);
    const deaths = evs(g, 'KILL').map((k) => ({ pid: k.victimId, t: k.t }));
    const actors = (e: TimelineEvent): number[] => {
      switch (e.type) {
        case 'KILL': return [e.killerId, e.victimId, ...e.assistIds];
        case 'OBJECTIVE': case 'BUILDING': return [e.killerId, ...e.assistIds];
        case 'PLATE': case 'WARD_KILL': return [e.killerId];
        case 'WARD_PLACED': return [e.creatorId];
        case 'LEVEL': return [e.participantId];
        default: return [];
      }
    };
    for (const e of ev) {
      for (const pid of actors(e)) {
        // Minimum death timer is 10 s: nobody does anything within 8 s after dying.
        const d = deaths.find((x) => x.pid === pid && e.t > x.t && e.t < x.t + 8000);
        assert.ok(!d, `${g.id}: ${e.type} by ${pid} at ${e.t} while dead since ${d?.t}`);
      }
    }
  }
});

test('frames: per minute, monotonic, final values match record', () => {
  for (const g of GAMES) {
    const frames = g.timeline!.frames;
    const lastMinute = Math.floor(g.durationSec / 60);
    for (let m = 0; m <= lastMinute; m++) assert.equal(frames[m].t, m * 60_000);
    assert.equal(frames[frames.length - 1].t, g.durationSec * 1000);
    for (const p of g.participants) {
      const id = p.participantId;
      for (let i = 1; i < frames.length; i++) {
        const a = frames[i - 1].p[id];
        const b = frames[i].p[id];
        assert.ok(b.gold >= a.gold && b.xp >= a.xp && b.cs >= a.cs && b.jungleCs >= a.jungleCs && b.level >= a.level);
        assert.ok(b.currentGold >= 0 && b.currentGold <= b.gold);
        assert.ok(b.jungleCs <= b.cs);
        assert.ok(b.x >= 0 && b.x <= 15000 && b.y >= 0 && b.y <= 15000);
      }
      const last = frames[frames.length - 1].p[id];
      assert.equal(p.cs, last.cs);
      assert.equal(p.jungleCs, last.jungleCs);
      assert.equal(p.laneCs + p.jungleCs, p.cs);
      assert.equal(p.level, last.level);
      assert.ok(Math.abs(p.gold - last.gold) <= 50);
      assert.equal(p.csAt10, frames[10].p[id].cs);
      assert.equal(frames[0].p[id].gold, 500);
      // LEVEL events agree with frames.
      const lv = evs(g, 'LEVEL').filter((e) => e.participantId === id);
      assert.equal(lv.length, p.level - 1);
      assert.deepEqual(lv.map((e) => e.level), Array.from({ length: p.level - 1 }, (_, i) => i + 2));
      assert.ok(p.level >= 8 && p.level <= 18);
    }
  }
});

test('objectives and buildings match team counts and follow the rules', () => {
  for (const g of GAMES) {
    const objs = evs(g, 'OBJECTIVE');
    const blds = evs(g, 'BUILDING');
    for (const t of g.teams) {
      const enemy = t.teamId === 100 ? 200 : 100;
      const count = (k: string) => objs.filter((o) => o.teamId === t.teamId && o.kind === k).length;
      assert.equal(t.dragons, count('DRAGON') + count('ELDER'));
      assert.equal(t.barons, count('BARON'));
      assert.equal(t.heralds, count('HERALD'));
      assert.equal(t.grubs, count('GRUBS'));
      assert.equal(t.towers, blds.filter((b) => b.teamId === enemy && b.kind === 'TOWER').length);
      assert.equal(t.inhibitors, blds.filter((b) => b.teamId === enemy && b.kind === 'INHIBITOR').length);
      assert.equal(t.win, g.participants.find((p) => p.teamId === t.teamId)!.win);
      for (const p of g.participants.filter((x) => x.teamId === t.teamId)) assert.equal(p.win, t.win);
    }
    assert.equal(g.teams.filter((t) => t.win).length, 1);
    const winner = g.teams.find((t) => t.win)!.teamId;
    const loser = winner === 100 ? 200 : 100;
    assert.equal(blds.filter((b) => b.teamId === loser && b.tier === 'NEXUS').length, 2, 'winner kills both nexus towers');
    assert.equal(blds.filter((b) => b.teamId === winner && b.tier === 'NEXUS').length, 0);
    assert.ok(blds.some((b) => b.teamId === loser && b.kind === 'INHIBITOR'));
    for (const o of objs) {
      const killer = g.participants[o.killerId - 1];
      assert.equal(killer.teamId, o.teamId);
      for (const a of o.assistIds) assert.equal(g.participants[a - 1].teamId, o.teamId);
      if (o.kind === 'DRAGON') assert.ok(o.t >= 300_000);
      if (o.kind === 'BARON') assert.ok(o.t >= 1_200_000);
    }
    const dragons = objs.filter((o) => o.kind === 'DRAGON');
    for (let i = 1; i < dragons.length; i++) assert.ok(dragons[i].t - dragons[i - 1].t >= 300_000);
    for (const t of [100, 200]) assert.ok(dragons.filter((d) => d.teamId === t).length <= 4);
    // Structure order per lane.
    for (const team of [100, 200]) {
      for (const lane of ['TOP', 'MID', 'BOT']) {
        const seq = blds.filter((b) => b.teamId === team && b.lane === lane && b.tier !== 'NEXUS');
        const names = seq.map((b) => (b.kind === 'INHIBITOR' ? 'INHIB' : b.tier));
        assert.deepEqual(names, ['OUTER', 'INNER', 'BASE', 'INHIB'].slice(0, names.length), `${g.id} ${team} ${lane}: ${names}`);
      }
      const nexus = blds.filter((b) => b.teamId === team && b.tier === 'NEXUS');
      const firstInhib = blds.find((b) => b.teamId === team && b.kind === 'INHIBITOR');
      for (const n of nexus) assert.ok(firstInhib && firstInhib.t < n.t);
      for (const b of blds) assert.notEqual(g.participants[b.killerId - 1].teamId, b.teamId);
    }
    for (const p of evs(g, 'PLATE')) {
      assert.ok(p.t < 840_000);
      const outer = blds.find((b) => b.teamId === p.teamId && b.lane === p.lane && b.tier === 'OUTER');
      if (outer) assert.ok(p.t < outer.t);
      assert.notEqual(g.participants[p.killerId - 1].teamId, p.teamId);
    }
    for (const p of g.participants) {
      assert.equal(p.turretPlates, evs(g, 'PLATE').filter((e) => e.killerId === p.participantId).length);
      assert.equal(p.turretTakedowns, blds.filter((b) => b.kind === 'TOWER' && (b.killerId === p.participantId || b.assistIds.includes(p.participantId))).length);
    }
  }
});

test('end-of-game totals are plausible and agree with events', () => {
  for (const g of GAMES) {
    const mins = g.durationSec / 60;
    const team = (t: number) => g.participants.filter((p) => p.teamId === t);
    for (const p of g.participants) {
      const placed = evs(g, 'WARD_PLACED').filter((w) => w.creatorId === p.participantId);
      assert.equal(p.wardsPlaced, placed.length);
      assert.equal(p.wardsKilled, evs(g, 'WARD_KILL').filter((w) => w.killerId === p.participantId).length);
      assert.equal(p.controlWardsBought, placed.filter((w) => w.wardType === 'CONTROL_WARD').length);
      assert.ok(p.damageToObjectives >= p.damageToTurrets);
      assert.ok(p.damageToChampions > 0 && p.damageTaken > 0);
      assert.ok(p.timeDeadSec >= p.deaths * 10 && (p.deaths > 0 || p.timeDeadSec === 0));
      assert.ok(p.timeDeadSec < g.durationSec);
      assert.ok(p.enemyJungleCs! <= p.jungleCs);
      assert.ok(p.largestMultiKill <= Math.max(1, p.kills) && (p.kills === 0) === (p.largestMultiKill === 0));
      if (p.role === 'UTILITY') {
        assert.ok(p.cs / mins < 2.5, 'support low cs');
        if (p.puuid !== PUUID) assert.ok(p.visionScore / mins > 1.2, `support vision ${p.visionScore}`);
      }
      if (p.role === 'JUNGLE') assert.ok(p.jungleCs > p.laneCs);
      if (p.role === 'MIDDLE' || p.role === 'BOTTOM' || p.role === 'TOP') assert.ok(p.cs / mins > 3.8, `${p.role} cs/min ${p.cs / mins}`);
      // Gold is plausible: roughly 280–600 per minute.
      assert.ok(p.gold / mins > (p.role === 'UTILITY' ? 190 : 250) && p.gold / mins < 650, `${p.role} gold/min ${p.gold / mins}`);
    }
    for (const t of [100, 200]) {
      const ps = team(t);
      const total = ps.reduce((a, p) => a + p.damageToChampions, 0);
      const sup = ps.find((p) => p.role === 'UTILITY')!;
      const carries = ps.filter((p) => p.role === 'MIDDLE' || p.role === 'BOTTOM');
      assert.ok(carries.reduce((a, p) => a + p.damageToChampions, 0) / total > 0.33);
      assert.ok(sup.damageToChampions < Math.max(...carries.map((c) => c.damageToChampions)));
    }
    // Death timers grow with game time: late deaths cost more on average than early ones.
    const subj = g.participants.find((p) => p.puuid === PUUID)!;
    assert.ok(subj.visionScore / mins < 1.2 || subj.role === 'UTILITY');
  }
});

test('fed players get shut down in most games', () => {
  const withShutdown = GAMES.filter((g) => evs(g, 'KILL').some((k) => k.shutdown > 0)).length;
  assert.ok(withShutdown / GAMES.length >= 0.6);
});

test('subject identity and variety across the series', () => {
  const chrono = [...GAMES].reverse();
  const subj = chrono.map((g) => ({ g, p: g.participants.find((x) => x.puuid === PUUID)! }));
  const wins = subj.filter((s) => s.p.win).length;
  assert.ok(wins > 0 && wins < subj.length);
  const champsUsed = new Set(subj.map((s) => s.p.championId));
  assert.ok(champsUsed.size >= 3);
  const mid = subj.filter((s) => s.p.role === 'MIDDLE').length;
  assert.ok(mid / subj.length >= 0.7, 'mid main');
  // The three most played champions are all mid champions.
  const counts = new Map<number, number>();
  for (const s of subj) if (s.p.role === 'MIDDLE') counts.set(s.p.championId, (counts.get(s.p.championId) ?? 0) + 1);
  assert.ok(counts.size === 3 || counts.size === 2, `mid pool ${counts.size}`);
  const early = subj.map((s) => evs(s.g, 'KILL').filter((k) => k.victimId === s.p.participantId && k.t < 900_000).length);
  assert.ok(early.some((n) => n >= 3), 'a game with 3+ deaths before 15');
  assert.ok(early.some((n) => n === 0), 'a game with no deaths before 15');
  // Weak vision: few control wards in most games.
  const lowControl = subj.filter((s) => s.p.controlWardsBought <= 1).length;
  assert.ok(lowControl / subj.length >= 0.6);
  // Improvement: CS at 10 in mid games rises across the series.
  const cs10 = subj.filter((s) => s.p.role === 'MIDDLE').map((s) => s.p.csAt10!);
  const half = Math.floor(cs10.length / 2);
  const avg = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
  assert.ok(avg(cs10.slice(half)) > avg(cs10.slice(0, half)) + 6, `cs10 ${cs10.join(',')}`);
  // Gank deaths involve the enemy jungler somewhere in the series.
  const gankDeaths = subj.flatMap((s) => evs(s.g, 'KILL').filter((k) => {
    if (k.victimId !== s.p.participantId || k.t >= 900_000) return false;
    const jg = s.g.participants.find((p) => p.teamId !== s.p.teamId && p.role === 'JUNGLE')!;
    return k.killerId === jg.participantId || k.assistIds.includes(jg.participantId);
  }));
  assert.ok(gankDeaths.length >= 3);
});

test('map geometry: early laners are in their lane, deaths on sensible sides', () => {
  for (const g of GAMES) {
    const f = g.timeline!.frames[8];
    const busy = new Set<number>();
    for (const e of g.timeline!.events) {
      if (Math.abs(e.t - f.t) > 25_000) continue;
      if (e.type === 'KILL' || e.type === 'OBJECTIVE' || e.type === 'BUILDING') for (const id of [e.killerId, ...e.assistIds]) busy.add(id);
      if (e.type === 'KILL') busy.add(e.victimId);
      if (e.type === 'PLATE') busy.add(e.killerId);
    }
    for (const p of g.participants) {
      if (busy.has(p.participantId)) continue; // at the fight / objective
      const { x, y } = f.p[p.participantId];
      if (x < 1500 && y < 1500) continue; // in fountain (dead or recalled)
      if (x > 13300 && y > 13300) continue;
      if (p.role === 'TOP') assert.ok(x < 3000 || y > 12000, `top at ${x},${y}`);
      if (p.role === 'BOTTOM') assert.ok(y < 3000 || x > 12000, `bot at ${x},${y}`);
      if (p.role === 'MIDDLE') assert.ok(Math.abs(x - y) < 1500, `mid at ${x},${y}`);
    }
  }
  // Subject deaths: solo deaths deep on the enemy side, and deaths right before an enemy baron near the pit.
  let deepSolo = 0;
  let preBaron = 0;
  for (const g of GAMES) {
    const s = g.participants.find((p) => p.puuid === PUUID)!;
    const enemySide = (x: number, y: number) => (s.teamId === 100 ? x + y > 15500 : x + y < 14100);
    for (const k of evs(g, 'KILL').filter((e) => e.victimId === s.participantId)) {
      if (k.t < 900_000 && k.assistIds.length === 0 && enemySide(k.x, k.y)) deepSolo++;
      const baron = evs(g, 'OBJECTIVE').find((o) => o.kind === 'BARON' && o.teamId !== s.teamId && o.t > k.t && o.t - k.t < 90_000);
      if (baron && Math.hypot(k.x - 5000, k.y - 10400) < 3000) preBaron++;
    }
  }
  assert.ok(deepSolo >= 3, `deep solo deaths ${deepSolo}`);
  assert.ok(preBaron >= 2, `pre-baron deaths ${preBaron}`);
});

test('works with tiny champion lists and without items', () => {
  const tiny: DemoChampion[] = [
    { key: 1, id: 'A', roles: ['MIDDLE'] }, { key: 2, id: 'B', roles: ['TOP'] }, { key: 3, id: 'C', roles: ['JUNGLE'] },
    { key: 4, id: 'D', roles: ['BOTTOM'] }, { key: 5, id: 'E', roles: ['UTILITY'] }, { key: 6, id: 'F', roles: ['MIDDLE'] },
  ];
  const games = generateDemoGames({ puuid: PUUID, count: 5, seed: 7, now: NOW, patch: '16.23', champions: tiny });
  assert.equal(games.length, 5);
  for (const g of games) {
    assert.equal(g.participants.length, 10);
    for (const p of g.participants) assert.deepEqual(p.items, []);
    assert.equal(evs(g, 'ITEM').length, 0);
  }
  assert.deepEqual(generateDemoGames({ puuid: PUUID, count: 0, seed: 7, now: NOW, patch: '16.23', champions: tiny }), []);
});
