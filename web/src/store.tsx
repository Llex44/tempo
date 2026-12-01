import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { api } from './api.ts';
import type { ChampLite, StaticBundle, Status } from './api.ts';
import type { DraftAdvice } from '@shared/types.ts';

interface Store {
  status: Status | null;
  data: StaticBundle | null;
  champ: (key: number | null | undefined) => ChampLite | undefined;
  /** Advice for the live champion select, pushed by the server. */
  live: DraftAdvice | null;
  /** Id of a game that just finished and is ready to review. */
  newGame: string | null;
  clearNewGame: () => void;
  /** Bumps whenever games may have changed (sync finished, new game). */
  gamesVersion: number;
  refreshStatus: () => void;
}

const Ctx = createContext<Store | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [data, setData] = useState<StaticBundle | null>(null);
  const [live, setLive] = useState<DraftAdvice | null>(null);
  const [newGame, setNewGame] = useState<string | null>(null);
  const [gamesVersion, setGamesVersion] = useState(0);

  useEffect(() => {
    api<StaticBundle>('/static').then(setData).catch(() => setTimeout(() => api<StaticBundle>('/static').then(setData).catch(() => {}), 2000));
    const es = new EventSource('/api/events');
    let prev: Status | null = null;
    es.addEventListener('status', (e) => {
      const s = JSON.parse((e as MessageEvent).data) as Status;
      if (prev && (prev.games !== s.games || (prev.syncing && !s.syncing) || prev.identity?.puuid !== s.identity?.puuid)) setGamesVersion((v) => v + 1);
      prev = s;
      setStatus(s);
    });
    es.addEventListener('draft', (e) => setLive(JSON.parse((e as MessageEvent).data).advice));
    es.addEventListener('newGame', (e) => { setNewGame(JSON.parse((e as MessageEvent).data).id); setGamesVersion((v) => v + 1); });
    return () => es.close();
  }, []);

  const byKey = useMemo(() => new Map((data?.champions ?? []).map((c) => [c.key, c])), [data]);
  const value: Store = {
    status, data, live, newGame, gamesVersion,
    champ: (key) => (key ? byKey.get(key) : undefined),
    clearNewGame: () => setNewGame(null),
    refreshStatus: () => { api<Status>('/status').then(setStatus).catch(() => {}); },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useStore(): Store {
  const s = useContext(Ctx);
  if (!s) throw new Error('StoreProvider missing');
  return s;
}

/** Tiny hash router: "#/debrief/NA1_1" → ["debrief", "NA1_1"]. */
export function useRoute(): string[] {
  const read = () => window.location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => { setRoute(read()); window.scrollTo(0, 0); };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}
export const go = (path: string) => { window.location.hash = path; };
