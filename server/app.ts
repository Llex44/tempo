import { EventEmitter } from 'node:events';
import { kvGet, kvSet } from './db.ts';
import { getSettings } from './settings.ts';
import { getStatic, loadCachedStatic, staticNow, queueName, SR_QUEUES } from './static/ddragon.ts';
import { loadRoleRates, viableRoles } from './static/roles.ts';
import { getProfile, loadProfiles, profileCount } from './knowledge/index.ts';
import { countGames, deleteGamesBySource, getGame, hasGame, listGameHeads, listGameIds, listGames, newestGameStart, rekeyGames, saveGame } from './store/games.ts';
import type { GameHead, GameRow } from './store/games.ts';
import { LcuService } from './lcu/service.ts';
import { RiotClient, isRiotError } from './riot/client.ts';
import { fetchGame, syncPlayerGames } from './riot/sync.ts';
import { MetaStore } from './meta/store.ts';
import { MetaCrawler } from './meta/crawler.ts';
import { ENGINE_VERSION, buildDebrief, defaultBenchmarks } from './engine/debrief/index.ts';
import { buildTrends } from './engine/trends.ts';
import { adviseDraft } from './engine/draft.ts';
import { nemesisStats, playerChampionStats } from './engine/player.ts';
import { generateDemoGames } from './demo/generate.ts';
import type {
  ClientPhase, ClientStatus, Debrief, DraftAdvice, DraftState, GameRecord, GameSummary, Goal, MatchupBrief, PlayerChampionStat, PlayerIdentity, Role, TrendsReport,
} from '../shared/types.ts';

export const DEMO_PUUID = 'demo-player';
const HISTORY = 40;
/** From champion select until the game's stats are in: the player is busy, so background work waits. */
const BUSY_PHASES = new Set<ClientPhase>(['CHAMP_SELECT', 'GAME_START', 'IN_PROGRESS', 'WAITING_FOR_STATS']);

type GoalHistory = Record<string, Array<{ gameId: string; value: number | null; met: boolean | null }>>;
/** Results derived from the whole recent history, kept until a game, goal, mastery or the player changes. */
interface Derived {
  puuid: string;
  trends?: TrendsReport;
  goalHistory?: GoalHistory;
  draft?: { player: PlayerChampionStat[]; nemesis: Array<{ championId: number; games: number; wins: number }> };
}

export interface Rank { tier: string; division: string; lp: number; wins: number; losses: number }

/**
 * Application state and orchestration: who the player is, where games come from (Riot API, League client, demo),
 * and the glue between the engines. HTTP routes in index.ts stay thin wrappers around this.
 */
export class App extends EventEmitter {
  // TEMPO_LCU_LOCKFILE points at a specific lockfile (used by the simulated client; see scripts/fake-lcu.ts).
  readonly lcu = new LcuService({ lockfilePath: process.env.TEMPO_LCU_LOCKFILE || undefined });
  readonly riot = new RiotClient({ apiKey: () => getSettings().riotApiKey, platform: () => this.identity?.platform || getSettings().platform || 'na1' });
  readonly meta = new MetaStore({ isCompletedItem: (id) => staticNow().items.get(id)?.completed ?? false });
  readonly crawler = new MetaCrawler(this.riot, this.meta);

  identity: PlayerIdentity | null = kvGet<PlayerIdentity>('identity');
  // Until the key has been checked, assume a saved key works, so the first screen does not flash a key warning.
  riotKey: 'ok' | 'missing' | 'invalid' | 'unreachable' = getSettings().riotApiKey ? 'ok' : 'missing';
  syncing = false;
  lastSyncError: string | null = null;
  /** Briefing frozen when the game starts, so the plan can be reviewed next to the debrief. */
  private lastAdvice: DraftAdvice | null = null;
  private debriefCache = new Map<string, Debrief | null>();
  private derived: Derived | null = null;
  /** Resolves once the key has been checked; syncs wait for it so the first one takes the right source. */
  private keyChecked: Promise<void> = Promise.resolve();
  private masteries: Array<{ championId: number; points: number }> = [];
  private rank: Rank | null = null;
  private draftTimer: NodeJS.Timeout | null = null;
  private clientSeen = false;
  private syncAgain = false;
  /**
   * The player's id as the Riot API knows it. The API encrypts ids per key, so it differs from the id the
   * League client reports; it is looked up from the Riot ID and only ever used for API calls.
   */
  private apiPuuid: { forKey: string; forPlayer: string; puuid: string } | null = null;

  /**
   * Everything the UI needs to show content, from local files only: the window must not wait on the network.
   * Network work (patch check, key check, client, sync) starts in start() once the server is listening.
   */
  async init(): Promise<void> {
    // The patch seen last time is on disk; checking for a newer one happens in the background.
    if (!loadCachedStatic()) await getStatic();
    loadProfiles();
    await loadRoleRates({ refresh: 'background' });
    this.masteries = (this.identity && kvGet<Array<{ championId: number; points: number }>>(`masteries:${this.identity.puuid}`)) || [];
    this.rank = (this.identity && kvGet<Rank>(`rank:${this.identity.puuid}`)) || null;
    this.ensureDemoGames();

    this.lcu.on('status', (s: ClientStatus) => { void this.onClientStatus(s); });
    this.lcu.on('draft', (d: DraftState | null) => this.onDraft(d));
    this.lcu.on('gameEnd', (e: { gameId: number | null }) => { void this.onGameEnd(e.gameId); });
  }

  start(): void {
    void getStatic().catch(() => { /* offline: keep the cached patch */ });
    // Know whether the key works before the first sync, so that sync takes the richer Riot path straight away.
    this.keyChecked = this.refreshKey().then(() => { this.lcu.start(); });
    void this.keyChecked.then(() => this.resolveIdentityFromSettings()).then(() => this.sync());
    // Static data and role rates refresh themselves; re-check a few times a day so a new patch is picked up while running.
    // Not during a game, though: a patch download can wait until the player is done.
    setInterval(() => { if (!this.busy()) { void getStatic().catch(() => {}); void loadRoleRates(); } }, 3 * 60 * 60 * 1000).unref();
  }

  /** Champion select or a game in progress: the moment Tempo has to stay out of the way. */
  busy(): boolean { return BUSY_PHASES.has(this.lcu.status().phase); }

  /** Stop background work (client polling, sampling). */
  shutdown(): void {
    this.crawler.stop();
    this.lcu.stop();
  }

  // ───────── identity ─────────

  get demo(): boolean { return !this.identity; }
  get puuid(): string { return this.identity?.puuid ?? DEMO_PUUID; }

  async refreshKey(): Promise<void> {
    this.riotKey = await this.riot.keyStatus();
    this.emit('status');
  }

  /** Without the client running, find the player from the Riot ID in settings (needs a key). */
  async resolveIdentityFromSettings(): Promise<void> {
    const s = getSettings();
    if (this.lcu.status().connected || this.riotKey !== 'ok' || !s.riotId.includes('#') || !s.platform) return;
    const [gameName, tagLine] = s.riotId.split('#').map((x) => x.trim());
    if (this.identity && this.identity.gameName.toLowerCase() === gameName.toLowerCase() && this.identity.tagLine.toLowerCase() === tagLine.toLowerCase() && this.identity.platform === s.platform) return;
    try {
      const account = await this.riot.accountByRiotId(gameName, tagLine);
      let level: number | null = null; let icon: number | null = null;
      try { const sum = await this.riot.summonerByPuuid(account.puuid); level = sum.summonerLevel; icon = sum.profileIconId; } catch { /* optional */ }
      this.setIdentity({ puuid: account.puuid, gameName: account.gameName ?? gameName, tagLine: account.tagLine ?? tagLine, platform: s.platform, profileIconId: icon, level });
      this.lastSyncError = null;
    } catch (err) {
      this.lastSyncError = isRiotError(err, 'NOT_FOUND') ? `No account found for ${s.riotId} on ${s.platform.toUpperCase()}.` : describe(err);
    }
    this.emit('status');
  }

  private async riotPuuid(): Promise<string | null> {
    if (!this.identity || this.riotKey !== 'ok') return null;
    const key = getSettings().riotApiKey;
    if (this.apiPuuid?.forKey === key && this.apiPuuid.forPlayer === this.identity.puuid) return this.apiPuuid.puuid;
    const account = await this.riot.accountByRiotId(this.identity.gameName, this.identity.tagLine);
    this.apiPuuid = { forKey: key, forPlayer: this.identity.puuid, puuid: account.puuid };
    return account.puuid;
  }

  /** Store a game under the player's own id, whichever source it came from. */
  private store(game: GameRecord): void {
    const mine = this.identity?.puuid;
    if (!mine) return;
    const api = this.apiPuuid?.forPlayer === mine ? this.apiPuuid.puuid : null;
    if (api && api !== mine) for (const p of game.participants) if (p.puuid === api) p.puuid = mine;
    saveGame(mine, game);
    this.derived = null;
  }

  private setIdentity(id: PlayerIdentity): void {
    const prev = this.identity;
    // Same Riot ID seen through another source (settings first, then the client): keep the history together.
    if (prev && prev.puuid !== id.puuid && prev.platform === id.platform && prev.gameName.toLowerCase() === id.gameName.toLowerCase() && prev.tagLine.toLowerCase() === id.tagLine.toLowerCase()) {
      rekeyGames(prev.puuid, id.puuid);
      const goals = kvGet<Goal[]>(`goals:${prev.puuid}`);
      if (goals?.length && !kvGet(`goals:${id.puuid}`)) kvSet(`goals:${id.puuid}`, goals);
    }
    const changed = this.identity?.puuid !== id.puuid;
    this.identity = id;
    kvSet('identity', id);
    if (changed) {
      this.clearDebriefs();
      this.masteries = kvGet(`masteries:${id.puuid}`) ?? [];
      this.rank = kvGet(`rank:${id.puuid}`);
    }
  }

  private async onClientStatus(s: ClientStatus): Promise<void> {
    if (s.player && s.player.puuid) {
      // Sync whenever the client (re)connects, so games played while Tempo was closed show up.
      const first = !this.clientSeen || this.identity?.puuid !== s.player.puuid;
      this.clientSeen = true;
      this.setIdentity(s.player);
      if (first) void this.sync();
    }
    if (!s.connected) this.clientSeen = false;
    this.crawler.setPaused(BUSY_PHASES.has(s.phase));
    if (s.phase === 'GAME_START' || s.phase === 'IN_PROGRESS') {
      if (this.lastAdvice?.brief) kvSet('lastPlan', { at: Date.now(), advice: this.lastAdvice });
    }
    this.emit('status');
  }

  // ───────── games ─────────

  private ensureDemoGames(): void {
    const data = staticNow();
    const stamp = `${data.patch}:v3`;
    if (kvGet<string>('demoStamp') === stamp && countGames(DEMO_PUUID) > 0) return;
    deleteGamesBySource('demo');
    const games = generateDemoGames({
      puuid: DEMO_PUUID, count: 20, seed: 7, now: Date.now(), patch: data.patch,
      champions: data.champions.map((c) => ({ key: c.key, id: c.id, roles: viableRoles(c.key, c.id) })).filter((c) => c.roles.length),
      completedItems: [...data.items.values()].filter((i) => i.completed && i.gold >= 2600 && i.gold <= 3600).map((i) => i.id),
      boots: [...data.items.values()].filter((i) => i.boots && i.gold >= 900 && i.gold <= 1300).map((i) => i.id),
    });
    for (const g of games) saveGame(DEMO_PUUID, g);
    kvSet('demoStamp', stamp);
    this.derived = null;
  }

  /** Pull recent games, mastery and rank from the best available source. Safe to call often. */
  async sync(): Promise<{ added: number; source: 'riot' | 'lcu' | 'none'; error: string | null }> {
    await this.keyChecked;
    if (!this.identity) return { added: 0, source: 'none', error: 'No player yet. Open the League client or set your Riot ID.' };
    // A request that arrives mid-sync (say, the key was just saved) is remembered and run right after.
    if (this.syncing) { this.syncAgain = true; return { added: 0, source: 'none', error: null }; }
    this.syncing = true; this.emit('status');
    const puuid = this.identity.puuid;
    const before = new Set(listGameIds(puuid, 200));
    let source: 'riot' | 'lcu' | 'none' = 'none';
    let error: string | null = null;
    try {
      const connected = this.lcu.status().connected && this.lcu.status().player?.puuid === puuid;
      if (connected) {
        // The client works without any key. Fill in what the Riot API cannot give us quickly.
        try { const m = await this.lcu.masteries(); if (m.length) { this.masteries = m.map((x) => ({ championId: x.championId, points: x.points })); kvSet(`masteries:${puuid}`, this.masteries); this.derived = null; } } catch { /* optional */ }
        try { const r = await this.lcu.rankedStats(); if (r) { this.rank = r; kvSet(`rank:${puuid}`, r); } } catch { /* optional */ }
      }
      if (this.riotKey === 'ok') {
        source = 'riot';
        const api = (await this.riotPuuid())!;
        // Keep the client's copies as a base when it is connected (they are free), then let the Riot records replace them.
        if (connected && !countGames(puuid)) for (const g of await this.lcu.games(HISTORY)) if (SR_QUEUES.has(g.queueId)) this.store(g);
        await syncPlayerGames(this.riot, api, { count: HISTORY, save: (g) => this.store(g) });
        if (!connected) {
          try { const m = await this.riot.championMasteries(api, 60); this.masteries = m.map((x) => ({ championId: x.championId, points: x.championPoints })); kvSet(`masteries:${puuid}`, this.masteries); this.derived = null; } catch { /* optional */ }
          try {
            const solo = (await this.riot.leagueEntriesByPuuid(api)).find((e: any) => e.queueType === 'RANKED_SOLO_5x5') as any;
            if (solo) { this.rank = { tier: solo.tier, division: solo.rank, lp: solo.leaguePoints, wins: solo.wins, losses: solo.losses }; kvSet(`rank:${puuid}`, this.rank); }
          } catch { /* optional */ }
        }
        if (getSettings().metaCrawl) {
          // Branch out from the people in the player's own games: that keeps the sample around their rank.
          const others = new Set<string>();
          for (const { game: g } of listGameHeads(puuid, HISTORY)) if (g.source === 'riot') for (const p of g.participants) if (p.puuid && p.puuid !== puuid) others.add(p.puuid);
          this.crawler.addSeeds([...others]);
          this.crawler.start(api);
          this.crawler.setPaused(this.busy());
        }
      } else if (connected) {
        source = 'lcu';
        for (const g of await this.lcu.games(HISTORY)) if (SR_QUEUES.has(g.queueId)) this.store(g);
      } else {
        error = this.riotKey === 'invalid' ? 'Your Riot API key was rejected (development keys expire every 24 hours). Update it in Settings or open the League client.'
          : 'Open the League client or add a Riot API key to load your games.';
      }
      // Games sampled for the player also feed the win-rate sample.
      // (ingest ignores games it has already counted, so this is safe to repeat.)
      // (The timeline is not needed for that.)
      for (const { game: g } of listGameHeads(puuid, HISTORY)) if (g.source === 'riot') this.meta.ingest(g);
    } catch (err) {
      if (isRiotError(err, 'KEY_INVALID')) this.riotKey = 'invalid';
      error = describe(err);
    } finally {
      this.syncing = false;
    }
    if (this.syncAgain) { this.syncAgain = false; setTimeout(() => { void this.sync(); }, 0); }
    const added = listGameIds(puuid, 200).filter((id) => !before.has(id)).length;
    this.lastSyncError = error;
    if (added) this.clearDebriefs();
    this.emit('status');
    return { added, source, error };
  }

  private async onGameEnd(gameId: number | null): Promise<void> {
    if (!this.identity) return;
    const puuid = this.identity.puuid;
    const matchId = gameId ? `${this.identity.platform.toUpperCase()}_${gameId}` : null;
    const newestBefore = newestGameStart(puuid);
    try {
      if (this.riotKey === 'ok' && matchId) {
        const api = (await this.riotPuuid())!;
        // fetchGame keeps nothing itself here: only Summoner's Rift games are stored.
        const game = await fetchGame(this.riot, api, matchId, { save: () => {} });
        if (SR_QUEUES.has(game.queueId)) { this.store(game); this.meta.ingest(game); }
      } else {
        // The client's own history needs a moment to include the game that just ended.
        await new Promise((r) => setTimeout(r, 8000));
        for (const g of await this.lcu.games(5)) if (SR_QUEUES.has(g.queueId)) this.store(g);
      }
    } catch (err) {
      this.lastSyncError = describe(err);
    }
    this.clearDebriefs();
    // Only announce a debrief when the finished game was actually stored. Custom and other unsupported
    // queues are skipped, and must not point the player at an older game.
    const newest = listGameHeads(puuid, 1)[0]?.game;
    const stored = matchId && hasGame(matchId) ? matchId : newest && newest.startedAt > newestBefore ? newest.id : null;
    if (stored) this.emit('newGame', { id: stored });
    this.emit('status');
  }

  // ───────── debriefs ─────────

  goals(): Goal[] { return kvGet<Goal[]>(`goals:${this.puuid}`) ?? []; }
  saveGoals(goals: Goal[]): void { kvSet(`goals:${this.puuid}`, goals); this.clearDebriefs(); }

  private clearDebriefs(): void {
    this.debriefCache.clear();
    this.derived = null;
  }

  private debriefKey(id: string, source: GameRecord['source'], hasTimeline: boolean): string {
    return `${this.puuid}:${id}:${ENGINE_VERSION}:${source}:${hasTimeline ? 1 : 0}`;
  }

  /** Debrief for a listed game: from the cache, else from the full record (read only then). */
  private debriefOf(row: GameRow): Debrief | null {
    if (row.game.remake) return null;
    const key = this.debriefKey(row.game.id, row.game.source, row.hasTimeline);
    if (this.debriefCache.has(key)) return this.debriefCache.get(key)!;
    const full = getGame(row.game.id);
    return full ? this.debrief(full) : null;
  }

  debrief(game: GameRecord): Debrief | null {
    const key = this.debriefKey(game.id, game.source, !!game.timeline);
    if (this.debriefCache.has(key)) return this.debriefCache.get(key)!;
    const data = staticNow();
    const me = game.participants.find((p) => p.puuid === this.puuid);
    let out: Debrief | null = null;
    try {
      out = buildDebrief(game, this.puuid, {
        benchmarks: me?.role ? this.meta.benchmarks(me.role) ?? defaultBenchmarks(me.role) : null,
        goals: this.goals().filter((g) => g.active),
        championName: (k) => data.byKey.get(k)?.name ?? `Champion ${k}`,
        itemName: (id) => data.items.get(id)?.name ?? `Item ${id}`,
        isCompletedItem: (id) => data.items.get(id)?.completed ?? false,
        profile: (k) => { const c = data.byKey.get(k); return c ? getProfile(c.id) : null; },
      });
    } catch (err) {
      console.error(`Debrief failed for ${game.id}:`, err);
    }
    this.debriefCache.set(key, out);
    return out;
  }

  summaries(limit = HISTORY): GameSummary[] {
    return listGameHeads(this.puuid, limit).map((row) => this.summary(row.game, this.debriefOf(row))).filter((s): s is GameSummary => !!s);
  }

  summary(g: GameHead, d: Debrief | null): GameSummary | null {
    const me = g.participants.find((p) => p.puuid === this.puuid);
    if (!me) return null;
    const opp = me.role ? g.participants.find((p) => p.teamId !== me.teamId && p.role === me.role) : undefined;
    return {
      id: g.id, source: g.source, patch: g.patch, queueId: g.queueId, queueName: queueName(g.queueId), startedAt: g.startedAt, durationSec: g.durationSec, remake: g.remake,
      championId: me.championId, championName: me.championName, role: me.role, win: me.win, kills: me.kills, deaths: me.deaths, assists: me.assists, cs: me.cs,
      opponentChampionId: opp?.championId ?? null, score: d?.overall.score ?? null, grade: d?.overall.grade ?? null, headline: d?.headline ?? null,
    };
  }

  private derivedNow(): Derived {
    if (this.derived?.puuid !== this.puuid) this.derived = { puuid: this.puuid };
    return this.derived;
  }

  trends(): TrendsReport {
    const cache = this.derivedNow();
    if (cache.trends) return cache.trends;
    // The trend metrics read the timelines, so this is the one place that parses the full records of the history.
    const entries = listGames(this.puuid, HISTORY)
      .map((game) => ({ game, debrief: game.remake ? null : this.debrief(game) }))
      .filter((e): e is { game: GameRecord; debrief: Debrief } => !!e.debrief);
    return (cache.trends = buildTrends(entries, this.puuid));
  }

  /** Per active goal: the result in each reviewed game, oldest first. */
  goalHistory(): GoalHistory {
    const cache = this.derivedNow();
    if (cache.goalHistory) return cache.goalHistory;
    const out: GoalHistory = {};
    for (const row of listGameHeads(this.puuid, HISTORY).reverse()) {
      const d = this.debriefOf(row);
      if (!d) continue;
      for (const r of d.goalResults) (out[r.goalId] ??= []).push({ gameId: row.game.id, value: r.value, met: r.met });
    }
    return (cache.goalHistory = out);
  }

  // ───────── draft ─────────

  private draftContext() {
    const cache = this.derivedNow();
    if (!cache.draft) {
      const rows = listGameHeads(this.puuid, HISTORY);
      const games = rows.map((r) => r.game);
      const scores = new Map<string, number>();
      for (const row of rows) { const d = this.debriefOf(row); if (d) scores.set(row.game.id, d.overall.score); }
      cache.draft = {
        player: playerChampionStats(games, this.puuid, this.demo ? [] : this.masteries, (id) => scores.get(id) ?? null),
        nemesis: nemesisStats(games, this.puuid),
      };
    }
    return { data: staticNow(), meta: this.meta, player: cache.draft.player, nemesis: cache.draft.nemesis };
  }

  advise(state: DraftState): DraftAdvice { return adviseDraft(state, this.draftContext()); }

  liveAdvice(): DraftAdvice | null {
    const d = this.lcu.draft();
    return d ? this.advise(d) : null;
  }

  private onDraft(d: DraftState | null): void {
    if (this.draftTimer) clearTimeout(this.draftTimer);
    this.draftTimer = setTimeout(() => {
      const advice = d ? this.advise(d) : null;
      if (advice) this.lastAdvice = advice;
      this.emit('draft', advice);
    }, 120);
  }

  /** The plan from the most recent champion select (kept through the game and for the debrief). */
  lastPlan(): { at: number; advice: DraftAdvice } | null { return kvGet('lastPlan'); }

  matchup(championKey: number, opponentKey: number | null, role: Role): MatchupBrief | null {
    const slot = (cellId: number, championId: number, r: Role | null, isMe = false) => ({ cellId, championId, intentId: 0, role: r, isMe, locked: true });
    const state: DraftState = {
      source: 'manual', queueId: null, ranked: false, myRole: role,
      allies: [slot(0, championKey, role, true)], enemies: opponentKey ? [slot(5, opponentKey, role)] : [],
      bans: { ally: [], enemy: [] }, myAction: 'DONE', timer: null,
    };
    return this.advise(state).brief;
  }

  status() {
    const data = staticNow();
    return {
      client: this.lcu.status(), identity: this.identity, demo: this.demo, rank: this.demo ? null : this.rank,
      riotKey: this.riotKey,
      meta: this.meta.snapshot(), crawler: this.crawler.status(),
      patch: data.patch, version: data.version, profiles: profileCount(), champions: data.champions.length,
      syncing: this.syncing, lastSyncError: this.lastSyncError, games: Math.min(200, countGames(this.puuid)),
    };
  }
}

function describe(err: unknown): string {
  if (isRiotError(err, 'KEY_INVALID')) return 'Your Riot API key was rejected. Development keys expire every 24 hours; paste a fresh one in Settings.';
  if (isRiotError(err, 'NO_KEY')) return 'No Riot API key set.';
  if (isRiotError(err, 'RATE_LIMITED')) return 'Riot API rate limit reached. Try again in a couple of minutes.';
  if (isRiotError(err, 'SERVER') && err.status >= 400 && err.status < 500) return `The Riot API rejected a request (HTTP ${err.status}). This is a Tempo bug rather than a problem on your side.`;
  if (isRiotError(err, 'NETWORK', 'SERVER')) return 'Could not reach the Riot API. Check your connection and try again.';
  return err instanceof Error ? err.message : String(err);
}
