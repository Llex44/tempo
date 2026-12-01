import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { App } from './app.ts';
import { WEB_DIST } from './paths.ts';
import { getSettings, updateSettings } from './settings.ts';
import { staticNow } from './static/ddragon.ts';
import { viableRoles } from './static/roles.ts';
import { profileFor } from './knowledge/index.ts';
import { getGame } from './store/games.ts';
import { GOAL_TEMPLATES } from './engine/goals.ts';
import { GOAL_METRICS, ROLES } from '../shared/types.ts';
import type { DraftState, Goal, Role } from '../shared/types.ts';

export interface RunningServer { port: number; url: string; app: App; close: () => Promise<void> }

/**
 * Starts Tempo's local server: the API, the live event stream and the built UI. Used by the command line
 * entry (index.ts) and by the desktop app, which runs it inside its own process.
 */
export async function startServer(opts: { port?: number; open?: boolean } = {}): Promise<RunningServer> {
  const HOST = '127.0.0.1';
  const app = new App();
  const server = Fastify({ logger: false });

  // The API holds API keys and talks to the local League client, so it only listens on loopback and refuses
  // cross-site requests (a web page you visit must not be able to call it).
  server.addHook('onRequest', async (req, reply) => {
    const origin = req.headers.origin;
    if (origin) {
      let host = '';
      try { host = new URL(origin).hostname; } catch { /* malformed */ }
      if (host !== 'localhost' && host !== '127.0.0.1') return reply.code(403).send({ error: 'Cross-origin requests are not allowed.' });
    }
  });

  const isRole = (v: unknown): v is Role => ROLES.includes(v as Role);
  const mask = (k: string) => (k ? `${k.slice(0, 6)}…${k.slice(-4)}` : '');
  const publicSettings = () => {
    const s = getSettings();
    return { riotId: s.riotId, platform: s.platform, metaCrawl: s.metaCrawl, demoMode: s.demoMode, riotApiKey: mask(s.riotApiKey), hasRiotKey: !!s.riotApiKey };
  };

  server.get('/api/status', async () => app.status());

  server.get('/api/static', async () => {
    const d = staticNow();
    return {
      patch: d.patch, version: d.version,
      champions: d.champions.map((c) => {
        const p = profileFor(c, d.patch);
        return { key: c.key, id: c.id, name: c.name, title: c.title, icon: c.icon, splash: c.splash, roles: viableRoles(c.key, c.id, app.meta), archetypes: p.archetypes, damageType: p.damageType, generated: !!p.generated };
      }),
      items: Object.fromEntries([...d.items].map(([id, i]) => [id, { name: i.name, icon: i.icon }])),
      runes: Object.fromEntries([...d.runes].map(([id, r]) => [id, { name: r.name, icon: r.icon, tree: r.tree }])),
      spells: Object.fromEntries([...d.spells].map(([id, s]) => [id, { name: s.name, icon: s.icon }])),
    };
  });

  server.get<{ Params: { key: string } }>('/api/champion/:key', async (req, reply) => {
    const d = staticNow();
    const c = d.byKey.get(Number(req.params.key));
    if (!c) return reply.code(404).send({ error: 'Unknown champion.' });
    const roles = viableRoles(c.key, c.id, app.meta);
    return {
      champion: c, profile: profileFor(c, d.patch), roles,
      stats: roles.map((r) => app.meta.championStat(c.key, r)).filter(Boolean),
      builds: roles.map((r) => app.meta.build(c.key, r)).filter(Boolean),
    };
  });

  server.get('/api/settings', async () => publicSettings());

  server.post<{ Body: Record<string, unknown> }>('/api/settings', async (req) => {
    const b = req.body ?? {};
    const patch: Record<string, unknown> = {};
    if (typeof b.riotId === 'string') patch.riotId = b.riotId.trim();
    if (typeof b.platform === 'string') patch.platform = b.platform.trim().toLowerCase();
    if (typeof b.riotApiKey === 'string') patch.riotApiKey = b.riotApiKey.trim();
    if (typeof b.metaCrawl === 'boolean') patch.metaCrawl = b.metaCrawl;
    if (typeof b.demoMode === 'boolean') patch.demoMode = b.demoMode;
    updateSettings(patch);
    if ('riotApiKey' in patch || 'riotId' in patch || 'platform' in patch) {
      await app.refreshKey();
      await app.resolveIdentityFromSettings();
      void app.sync();
    }
    if (patch.metaCrawl === false) app.crawler.stop();
    return { settings: publicSettings(), status: app.status() };
  });

  server.get<{ Querystring: { limit?: string } }>('/api/games', async (req) => ({ demo: app.demo, games: app.summaries(Math.min(100, Number(req.query.limit) || 40)) }));

  server.post('/api/sync', async () => app.sync());

  server.get<{ Params: { id: string } }>('/api/debrief/:id', async (req, reply) => {
    const game = getGame(req.params.id);
    if (!game) return reply.code(404).send({ error: 'Game not found.' });
    const debrief = game.remake ? null : app.debrief(game);
    if (!debrief) return reply.code(422).send({ error: game.remake ? 'This game was a remake, so there is nothing to review.' : 'This game could not be analysed.' });
    const plan = app.lastPlan();
    // Attach the pre-game plan when it was made for this game (same champion, started shortly before).
    const planned = plan && plan.advice.brief && plan.advice.brief.championId === debrief.subject.championId && Math.abs(plan.at - game.startedAt) < 15 * 60 * 1000 ? plan.advice.brief : null;
    return {
      debrief, summary: app.summary(game, debrief), plan: planned,
      // Scoreboard rows. Other players' names are not sent to the UI; champions are enough to review a game.
      players: game.participants.map((p) => ({
        participantId: p.participantId, teamId: p.teamId, championId: p.championId, role: p.role, isMe: p.puuid === app.puuid, win: p.win,
        kills: p.kills, deaths: p.deaths, assists: p.assists, cs: p.cs, gold: p.gold, damage: p.damageToChampions, vision: p.visionScore, items: p.items, level: p.level,
      })),
      teams: game.teams,
    };
  });

  server.get('/api/trends', async () => {
    const trends = app.trends();
    // Goal ideas for the role the player plays most.
    const mainRole = [...trends.byRole].sort((a, b) => b.games - a.games)[0]?.role ?? 'MIDDLE';
    const templates = Object.values(GOAL_TEMPLATES).map((byRole) => byRole[mainRole]).filter(Boolean);
    return { demo: app.demo, trends, goals: app.goals(), goalHistory: app.goalHistory(), templates, mainRole };
  });

  server.post<{ Body: Partial<Goal> }>('/api/goals', async (req, reply) => {
    const b = req.body ?? {};
    if (!GOAL_METRICS.includes(b.metric as any) || (b.comparator !== 'gte' && b.comparator !== 'lte') || typeof b.target !== 'number' || !Number.isFinite(b.target) || typeof b.label !== 'string') {
      return reply.code(400).send({ error: 'Invalid goal.' });
    }
    const goals = app.goals().filter((g) => g.metric !== b.metric);
    if (goals.filter((g) => g.active).length >= 3) return reply.code(400).send({ error: 'Three goals at a time is the limit. Focus beats volume: retire one first.' });
    goals.push({ id: `g_${Date.now().toString(36)}`, metric: b.metric!, comparator: b.comparator, target: b.target, label: b.label.slice(0, 80), createdAt: Date.now(), active: true });
    app.saveGoals(goals);
    return { goals };
  });

  server.delete<{ Params: { id: string } }>('/api/goals/:id', async (req) => {
    app.saveGoals(app.goals().filter((g) => g.id !== req.params.id));
    return { goals: app.goals() };
  });

  server.get('/api/draft/live', async () => ({ advice: app.liveAdvice(), plan: app.lastPlan() }));

  server.post<{ Body: DraftState }>('/api/draft/advise', async (req, reply) => {
    const s = req.body;
    if (!s || !Array.isArray(s.allies) || !Array.isArray(s.enemies) || !s.bans) return reply.code(400).send({ error: 'Invalid draft state.' });
    const slot = (x: any, i: number, enemy: boolean) => ({ cellId: Number(x?.cellId ?? (enemy ? 5 + i : i)), championId: Number(x?.championId) || 0, intentId: Number(x?.intentId) || 0, role: isRole(x?.role) ? x.role : null, isMe: !enemy && !!x?.isMe, locked: !!x?.locked });
    const state: DraftState = {
      source: 'manual', queueId: null, ranked: false, myRole: isRole(s.myRole) ? s.myRole : null,
      allies: s.allies.slice(0, 5).map((x, i) => slot(x, i, false)), enemies: s.enemies.slice(0, 5).map((x, i) => slot(x, i, true)),
      bans: { ally: (s.bans.ally ?? []).map(Number).filter(Boolean).slice(0, 5), enemy: (s.bans.enemy ?? []).map(Number).filter(Boolean).slice(0, 5) },
      myAction: ['WAITING', 'BANNING', 'PICKING', 'DONE'].includes(s.myAction) ? s.myAction : 'PICKING', timer: null,
    };
    return { advice: app.advise(state) };
  });

  server.get<{ Querystring: { me?: string; opp?: string; role?: string } }>('/api/matchup', async (req, reply) => {
    const me = Number(req.query.me); const opp = Number(req.query.opp) || null;
    if (!staticNow().byKey.has(me) || !isRole(req.query.role)) return reply.code(400).send({ error: 'Pick a champion and a role.' });
    return { brief: app.matchup(me, opp, req.query.role) };
  });

  server.get<{ Querystring: { role?: string } }>('/api/meta', async (req) => {
    const role = isRole(req.query.role) ? req.query.role : 'MIDDLE';
    return { snapshot: app.meta.snapshot(), crawler: app.crawler.status(), role, stats: app.meta.championStats(role).sort((a, b) => b.winRate - a.winRate) };
  });

  // Server-sent events: client status, live draft advice and "a new game is ready to review".
  server.get('/api/events', (req, reply) => {
    reply.raw.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    const send = (event: string, data: unknown) => reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    // Several status events can fire for one change (a sync starting as the client connects); only send news.
    let lastStatus = '';
    const onStatus = () => {
      const json = JSON.stringify(app.status());
      if (json === lastStatus) return;
      lastStatus = json;
      reply.raw.write(`event: status\ndata: ${json}\n\n`);
    };
    const onDraft = (advice: unknown) => send('draft', { advice });
    const onNewGame = (e: unknown) => send('newGame', e);
    app.on('status', onStatus); app.on('draft', onDraft); app.on('newGame', onNewGame);
    onStatus();
    send('draft', { advice: app.liveAdvice() });
    const ping = setInterval(() => reply.raw.write(': ping\n\n'), 25_000);
    req.raw.on('close', () => { clearInterval(ping); app.off('status', onStatus); app.off('draft', onDraft); app.off('newGame', onNewGame); });
  });

  if (fs.existsSync(path.join(WEB_DIST, 'index.html'))) {
    await server.register(fastifyStatic, {
      root: WEB_DIST,
      setHeaders: (res, file) => { if (file.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache'); },
    });
    server.setNotFoundHandler((req, reply) => (req.url.startsWith('/api/') ? reply.code(404).send({ error: 'Not found.' }) : reply.sendFile('index.html')));
  }


  await app.init();
  let port = opts.port ?? 5175;
  try {
    await server.listen({ port, host: HOST });
  } catch (err) {
    // Another Tempo (or anything else) already has the port: take any free one instead of failing.
    if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw err;
    await server.listen({ port: 0, host: HOST });
  }
  port = (server.server.address() as { port: number }).port;
  app.start();
  const url = `http://127.0.0.1:${port}`;
  if (opts.open) {
    const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
    spawn(cmd, process.platform === 'win32' ? ['/c', 'start', '', url] : [url], { stdio: 'ignore', detached: true }).unref();
  }
  return { port, url, app, close: async () => { app.shutdown(); await server.close(); } };
}
