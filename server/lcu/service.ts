import { EventEmitter } from 'node:events';
import { discoverLcu } from './discover.ts';
import type { LcuCredentials } from './discover.ts';
import { LcuClient } from './client.ts';
import type { LcuEvent, LcuSubscription } from './client.ts';
import { normalizeChampSelect } from './normalize-draft.ts';
import { fetchLcuGames } from './history.ts';
import type { ClientPhase, ClientStatus, DraftState, GameRecord, PlayerIdentity } from '../../shared/types.ts';

/**
 * Watches the local League client (read-only): connection, identity, gameflow phase and champion select.
 * Events: 'status' (ClientStatus), 'draft' (DraftState | null), 'gameEnd' ({ gameId: number | null }).
 */

export const PHASE_MAP: Record<string, ClientPhase> = {
  None: 'NONE',
  Lobby: 'LOBBY',
  Matchmaking: 'MATCHMAKING',
  CheckedIntoTournament: 'LOBBY',
  ReadyCheck: 'READY_CHECK',
  ChampSelect: 'CHAMP_SELECT',
  GameStart: 'GAME_START',
  InProgress: 'IN_PROGRESS',
  Reconnect: 'IN_PROGRESS',
  WaitingForStats: 'WAITING_FOR_STATS',
  PreEndOfGame: 'END_OF_GAME',
  EndOfGame: 'END_OF_GAME',
};

export function mapPhase(raw: unknown): ClientPhase {
  return typeof raw === 'string' ? PHASE_MAP[raw] ?? 'OTHER' : 'OTHER';
}

export const REGION_TO_PLATFORM: Record<string, string> = {
  NA: 'na1', EUW: 'euw1', EUNE: 'eun1', KR: 'kr', BR: 'br1', LAN: 'la1', LA1: 'la1', LAS: 'la2', LA2: 'la2',
  OCE: 'oc1', OC1: 'oc1', TR: 'tr1', RU: 'ru', JP: 'jp1', ME: 'me1', SG: 'sg2', TW: 'tw2', VN: 'vn2', PH: 'ph2', TH: 'th2',
};

export function regionToPlatform(region: unknown): string {
  if (typeof region !== 'string') return '';
  const r = region.trim().toUpperCase();
  return REGION_TO_PLATFORM[r] ?? r.toLowerCase();
}

const EV_PHASE = 'OnJsonApiEvent_lol-gameflow_v1_gameflow-phase';
const EV_CHAMP_SELECT = 'OnJsonApiEvent_lol-champ-select_v1_session';
const EV_SUMMONER = 'OnJsonApiEvent_lol-summoner_v1_current-summoner';

export interface LcuServiceOptions {
  /** How often to look for the client while it is not running (a file read), and to retry a login in progress. */
  pollMs?: number;
  /**
   * How often the search may also list processes (spawns `ps`), for clients installed outside the default
   * place. Far less often than pollMs: it costs a process launch, and a default install is found by its lockfile.
   */
  processScanMs?: number;
  lockfilePath?: string | null;
  /** Injection points for tests. */
  discover?: (opts: { scanProcesses: boolean }) => Promise<LcuCredentials | null>;
  createClient?: (creds: LcuCredentials) => LcuClient;
}

export class LcuService extends EventEmitter {
  #opts: LcuServiceOptions;
  #pollMs: number;
  #processScanMs: number;
  #lastProcessScan = -Infinity;
  #running = false;
  #timer: NodeJS.Timeout | null = null;
  #client: LcuClient | null = null;
  #sub: LcuSubscription | null = null;
  /** Bumped on every connect/disconnect so late async results from an old connection are dropped. */
  #gen = 0;
  #connecting = false;
  #status: ClientStatus = { connected: false, phase: 'DISCONNECTED', player: null };
  #draft: DraftState | null = null;
  #queueId: number | null = null;
  #gameId: number | null = null;
  #gameEndFired = false;

  constructor(opts: LcuServiceOptions = {}) {
    super();
    this.#opts = opts;
    this.#pollMs = opts.pollMs ?? 3000;
    this.#processScanMs = opts.processScanMs ?? 30_000;
  }

  status(): ClientStatus {
    return { ...this.#status, player: this.#status.player ? { ...this.#status.player } : null };
  }

  draft(): DraftState | null {
    return this.#draft;
  }

  get connected(): boolean {
    return this.#client !== null && this.#status.connected;
  }

  start(): void {
    if (this.#running) return;
    this.#running = true;
    this.#schedule(0);
  }

  stop(): void {
    this.#running = false;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    this.#disconnect(false);
  }

  // ───────────── connection lifecycle ─────────────

  #schedule(ms: number): void {
    if (!this.#running) return;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#timer = null;
      void this.#tick();
    }, ms);
    this.#timer.unref?.();
  }

  async #tick(): Promise<void> {
    if (!this.#running || this.#connecting) return;
    if (this.#client) {
      // Connected: retry identity while the client is still logging in. After that the socket carries every
      // change (and its closing restarts the search), so there is nothing to poll.
      if (!this.#status.player) await this.#loadIdentity(this.#gen);
      if (!this.#status.player) this.#schedule(this.#pollMs);
      return;
    }
    this.#connecting = true;
    try {
      const now = Date.now();
      const scanProcesses = now - this.#lastProcessScan >= this.#processScanMs;
      if (scanProcesses) this.#lastProcessScan = now;
      const discover = this.#opts.discover ?? ((o: { scanProcesses: boolean }) => discoverLcu({ lockfilePath: this.#opts.lockfilePath, skipProcess: !o.scanProcesses }));
      const creds = await discover({ scanProcesses }).catch(() => null);
      if (creds && this.#running) await this.#connect(creds);
    } finally {
      this.#connecting = false;
      this.#schedule(this.#pollMs);
    }
  }

  async #connect(creds: LcuCredentials): Promise<void> {
    const client = this.#opts.createClient ? this.#opts.createClient(creds) : new LcuClient(creds);
    let rawPhase: unknown;
    try {
      rawPhase = await client.get<string>('/lol-gameflow/v1/gameflow-phase');
    } catch {
      client.close(); // API not ready yet (client booting) — try again next poll
      return;
    }
    if (!this.#running) { client.close(); return; }
    const gen = ++this.#gen;
    this.#client = client;
    this.#sub = client.subscribe([EV_PHASE, EV_CHAMP_SELECT, EV_SUMMONER], (e) => this.#onEvent(gen, e), {
      onClose: () => {
        if (gen === this.#gen) {
          this.#disconnect(true);
          this.#schedule(this.#pollMs);
        }
      },
    });
    this.#setStatus({ connected: true, phase: this.#status.phase === 'DISCONNECTED' ? 'NONE' : this.#status.phase, player: null });
    await this.#loadIdentity(gen);
    if (gen !== this.#gen) return;
    await this.#onPhase(gen, rawPhase, true);
  }

  #disconnect(emit: boolean): void {
    this.#gen++;
    const sub = this.#sub;
    const client = this.#client;
    this.#sub = null;
    this.#client = null;
    try { sub?.close(); } catch { /* ignore */ }
    try { client?.close(); } catch { /* ignore */ }
    this.#queueId = null;
    this.#gameId = null;
    this.#gameEndFired = false;
    const hadDraft = this.#draft !== null;
    this.#draft = null;
    if (emit) {
      if (hadDraft) this.emit('draft', null);
      this.#setStatus({ connected: false, phase: 'DISCONNECTED', player: null });
    } else {
      this.#status = { connected: false, phase: 'DISCONNECTED', player: null };
    }
  }

  #setStatus(next: ClientStatus): void {
    const changed = JSON.stringify(next) !== JSON.stringify(this.#status);
    this.#status = next;
    if (changed) this.emit('status', this.status());
  }

  async #loadIdentity(gen: number): Promise<void> {
    const client = this.#client;
    if (!client) return;
    try {
      const [summoner, locale] = await Promise.all([
        client.get<any>('/lol-summoner/v1/current-summoner'),
        client.get<any>('/riotclient/region-locale').catch(() => null),
      ]);
      if (gen !== this.#gen) return;
      const player = toIdentity(summoner, locale);
      if (player) this.#setStatus({ ...this.#status, player });
    } catch {
      /* not logged in yet; retried on the next poll tick */
    }
  }

  // ───────────── events ─────────────

  #onEvent(gen: number, e: LcuEvent): void {
    if (gen !== this.#gen) return;
    if (e.name === EV_PHASE || e.uri === '/lol-gameflow/v1/gameflow-phase') {
      void this.#onPhase(gen, e.data, false);
    } else if (e.name === EV_CHAMP_SELECT || e.uri === '/lol-champ-select/v1/session') {
      if (e.eventType === 'Delete' || !e.data) this.#setDraft(null);
      else void this.#onChampSelect(gen, e.data);
    } else if (e.name === EV_SUMMONER || e.uri === '/lol-summoner/v1/current-summoner') {
      if (e.eventType !== 'Delete') void this.#loadIdentity(gen);
    }
  }

  async #onPhase(gen: number, raw: unknown, initial: boolean): Promise<void> {
    const client = this.#client;
    if (!client || gen !== this.#gen) return;
    const phase = mapPhase(raw);
    const prev = this.#status.phase;
    if (phase === prev && !initial) return;
    this.#setStatus({ ...this.#status, connected: true, phase });

    if (phase === 'CHAMP_SELECT') {
      await this.#refreshQueue(gen);
      try {
        const session = await client.get<any>('/lol-champ-select/v1/session');
        if (gen === this.#gen && this.#status.phase === 'CHAMP_SELECT') this.#setDraft(normalizeChampSelect(session, this.#queueId));
      } catch { /* session not there yet; events will follow */ }
    } else {
      if (this.#draft) this.#setDraft(null);
    }

    if (phase === 'GAME_START' || phase === 'IN_PROGRESS') {
      if (phase === 'IN_PROGRESS' && prev !== 'IN_PROGRESS') this.#gameEndFired = false;
      await this.#refreshGame(gen);
    }

    if (prev === 'IN_PROGRESS' && (phase === 'WAITING_FOR_STATS' || phase === 'END_OF_GAME') && !this.#gameEndFired) {
      this.#gameEndFired = true;
      this.emit('gameEnd', { gameId: this.#gameId });
    }
    if (phase === 'NONE' || phase === 'LOBBY' || phase === 'MATCHMAKING') {
      this.#queueId = phase === 'NONE' ? null : this.#queueId;
    }
  }

  async #onChampSelect(gen: number, data: any): Promise<void> {
    if (this.#queueId === null) await this.#refreshQueue(gen);
    if (gen !== this.#gen) return;
    this.#setDraft(normalizeChampSelect(data, this.#queueId));
  }

  async #refreshQueue(gen: number): Promise<void> {
    const client = this.#client;
    if (!client) return;
    try {
      const s = await client.get<any>('/lol-gameflow/v1/session');
      if (gen !== this.#gen) return;
      const q = Number(s?.gameData?.queue?.id);
      this.#queueId = Number.isFinite(q) && q > 0 ? q : null;
    } catch { /* keep previous */ }
  }

  async #refreshGame(gen: number): Promise<void> {
    const client = this.#client;
    if (!client) return;
    try {
      const s = await client.get<any>('/lol-gameflow/v1/session');
      if (gen !== this.#gen) return;
      const id = Number(s?.gameData?.gameId);
      if (Number.isFinite(id) && id > 0) this.#gameId = id;
      const q = Number(s?.gameData?.queue?.id);
      if (Number.isFinite(q) && q > 0) this.#queueId = q;
    } catch { /* keep previous */ }
  }

  #setDraft(d: DraftState | null): void {
    if (d === null && this.#draft === null) return;
    this.#draft = d;
    this.emit('draft', d);
  }

  // ───────────── read helpers ─────────────

  async masteries(): Promise<Array<{ championId: number; level: number; points: number }>> {
    const client = this.#client;
    if (!client) return [];
    const raw = await client.get<any>('/lol-champion-mastery/v1/local-player/champion-mastery');
    const list: any[] = Array.isArray(raw) ? raw : Array.isArray(raw?.masteries) ? raw.masteries : [];
    return list
      .map((m) => ({ championId: Number(m?.championId) || 0, level: Number(m?.championLevel) || 0, points: Number(m?.championPoints) || 0 }))
      .filter((m) => m.championId > 0);
  }

  async rankedStats(): Promise<{ tier: string; division: string; lp: number; wins: number; losses: number } | null> {
    const client = this.#client;
    if (!client) return null;
    const raw = await client.get<any>('/lol-ranked/v1/current-ranked-stats');
    const solo = raw?.queueMap?.RANKED_SOLO_5x5 ?? (Array.isArray(raw?.queues) ? raw.queues.find((q: any) => q?.queueType === 'RANKED_SOLO_5x5') : null);
    if (!solo) return null;
    const tier = typeof solo.tier === 'string' ? solo.tier : '';
    if (!tier || tier === 'NONE') return null;
    const division = typeof solo.division === 'string' && solo.division !== 'NA' ? solo.division : '';
    return { tier, division, lp: Number(solo.leaguePoints) || 0, wins: Number(solo.wins) || 0, losses: Number(solo.losses) || 0 };
  }

  async games(count = 20): Promise<GameRecord[]> {
    const client = this.#client;
    const puuid = this.#status.player?.puuid;
    if (!client || !puuid) return [];
    return fetchLcuGames(client, puuid, count);
  }
}

/** Builds the local player's identity from current-summoner + region-locale. Exported for tests. */
export function toIdentity(summoner: any, locale: any): PlayerIdentity | null {
  const puuid = typeof summoner?.puuid === 'string' ? summoner.puuid : '';
  if (!puuid) return null;
  const icon = Number(summoner?.profileIconId);
  const level = Number(summoner?.summonerLevel);
  return {
    puuid,
    gameName: typeof summoner?.gameName === 'string' && summoner.gameName ? summoner.gameName : String(summoner?.displayName ?? ''),
    tagLine: typeof summoner?.tagLine === 'string' ? summoner.tagLine : '',
    platform: regionToPlatform(locale?.region ?? locale?.webRegion),
    profileIconId: Number.isFinite(icon) ? icon : null,
    level: Number.isFinite(level) ? level : null,
  };
}
