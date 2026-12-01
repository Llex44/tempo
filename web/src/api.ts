import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  BuildStat, ChampionProfile, ChampionRoleStat, ChampionStatic, ClientStatus, Debrief, DraftAdvice, DraftState, GameSummary, Goal,
  MatchupBrief, MetaSnapshot, PlayerIdentity, Role, TeamRecord, TrendsReport, Archetype,
} from '@shared/types.ts';

export interface Status {
  client: ClientStatus;
  identity: PlayerIdentity | null;
  demo: boolean;
  rank: { tier: string; division: string; lp: number; wins: number; losses: number } | null;
  riotKey: 'ok' | 'missing' | 'invalid' | 'unreachable';
  meta: MetaSnapshot;
  crawler: { running: boolean; ingestedThisSession: number; lastError: string | null; paused?: boolean };
  patch: string; version: string; profiles: number; champions: number;
  syncing: boolean; lastSyncError: string | null; games: number;
}

export interface ChampLite { key: number; id: string; name: string; title: string; icon: string; splash: string; roles: Role[]; archetypes: Archetype[]; damageType: string; generated: boolean }
export interface StaticBundle {
  patch: string; version: string;
  champions: ChampLite[];
  items: Record<number, { name: string; icon: string }>;
  runes: Record<number, { name: string; icon: string; tree: string }>;
  spells: Record<number, { name: string; icon: string }>;
}
export interface PublicSettings { riotId: string; platform: string; metaCrawl: boolean; demoMode: boolean; riotApiKey: string; hasRiotKey: boolean }
export interface ScoreRow { participantId: number; teamId: number; championId: number; role: Role | null; isMe: boolean; win: boolean; kills: number; deaths: number; assists: number; cs: number; gold: number; damage: number; vision: number; items: number[]; level: number }
export interface DebriefResponse { debrief: Debrief; summary: GameSummary | null; plan: MatchupBrief | null; players: ScoreRow[]; teams: TeamRecord[] }
export interface GoalIdea { metric: Goal['metric']; comparator: 'gte' | 'lte'; target: number; label: string }
export interface TrendsResponse {
  demo: boolean; trends: TrendsReport; goals: Goal[];
  /** Per goal id, oldest game first. */
  goalHistory: Record<string, Array<{ gameId: string; value: number | null; met: boolean | null }>>;
  templates: GoalIdea[]; mainRole: Role;
}
export interface ChampionResponse { champion: ChampionStatic; profile: ChampionProfile; roles: Role[]; stats: ChampionRoleStat[]; builds: BuildStat[] }

export class ApiError extends Error {}

export async function api<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: init?.method ?? (init?.body !== undefined ? 'POST' : 'GET'),
    headers: init?.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
  if (!res.ok) throw new ApiError(json?.error ?? `Request failed (${res.status})`);
  return json as T;
}

/** Fetch on mount and whenever deps change. */
export function useApi<T>(path: string | null, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(!!path);
  const seq = useRef(0);
  const reload = useCallback(() => {
    if (!path) { setData(null); setLoading(false); return; }
    const id = ++seq.current;
    setLoading(true);
    api<T>(path).then((d) => { if (id === seq.current) { setData(d); setError(null); } })
      .catch((e) => { if (id === seq.current) setError(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (id === seq.current) setLoading(false); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, ...deps]);
  useEffect(reload, [reload]);
  return { data, error, loading, reload, setData };
}

export type { DraftAdvice, DraftState };
