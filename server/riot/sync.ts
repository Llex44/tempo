import type { GameRecord } from '../../shared/types.ts';
import { kvGet, kvSet } from '../db.ts';
import { hasGame, saveGame } from '../store/games.ts';
import { SR_QUEUES } from '../static/ddragon.ts';
import { RiotApiError, isRiotError } from './client.ts';
import type { RiotClient } from './client.ts';
import { defaultSleep } from './limiter.ts';
import { normalizeMatch } from './normalize.ts';

/** Ids of matches we fetched and decided not to keep (non-Summoner's-Rift queues), so we don't refetch them. */
const SKIPPED_KEY = 'riot.skippedMatchIds';
const SKIPPED_MAX = 500;

function loadSkipped(): string[] {
  const v = kvGet<string[]>(SKIPPED_KEY);
  return Array.isArray(v) ? v : [];
}

/**
 * Fetch the player's recent games that are not stored yet (with timeline) and save them.
 * `checked` = match ids listed; `added` = games saved.
 */
export async function syncPlayerGames(
  client: RiotClient,
  puuid: string,
  opts: { count?: number; onProgress?: (done: number, total: number) => void; save?: (game: GameRecord) => void } = {},
): Promise<{ added: number; checked: number }> {
  const save = opts.save ?? ((game: GameRecord) => saveGame(puuid, game));
  const ids = await client.matchIds(puuid, { count: opts.count ?? 20 });
  const skipped = loadSkipped();
  const skippedSet = new Set(skipped);
  // A copy from the League client does not count: the Riot record is richer and replaces it.
  const todo = ids.filter((id) => !skippedSet.has(id) && !hasGame(id, true, 'riot'));
  let added = 0;
  let done = 0;
  opts.onProgress?.(0, todo.length);

  try {
    for (const id of todo) {
      try {
        const match = await client.match(id);
        const queueId = Number(match?.info?.queueId);
        if (!SR_QUEUES.has(queueId)) {
          skipped.push(id);
        } else {
          let timeline: any;
          try {
            timeline = await client.timeline(id);
          } catch (err) {
            if (!isRiotError(err, 'NOT_FOUND')) throw err;
          }
          save(normalizeMatch(match, timeline));
          added++;
        }
      } catch (err) {
        // A vanished match is not worth failing the whole sync for; anything else (bad key, outage) is.
        if (!isRiotError(err, 'NOT_FOUND')) throw err;
      }
      opts.onProgress?.(++done, todo.length);
    }
  } finally {
    if (skipped.length !== skippedSet.size) kvSet(SKIPPED_KEY, skipped.slice(-SKIPPED_MAX));
  }
  return { added, checked: ids.length };
}

/**
 * Fetch one game (match + timeline), save it for `puuid` and return it. Used right after a game ends, when
 * match-v5 can 404 for a minute or two, so NOT_FOUND is retried with backoff. If the match arrives but the
 * timeline still 404s after the last retry, the game is saved without a timeline.
 */
export async function fetchGame(
  client: RiotClient,
  puuid: string,
  matchId: string,
  opts: { delaysMs?: number[]; sleep?: (ms: number) => Promise<void>; save?: (game: GameRecord) => void } = {},
): Promise<GameRecord> {
  const delays = opts.delaysMs ?? [10_000, 20_000, 30_000, 60_000];
  const sleep = opts.sleep ?? ((ms: number) => defaultSleep(ms));
  let match: any = null;
  let timeline: any;

  for (let attempt = 0; ; attempt++) {
    const last = attempt >= delays.length;
    try {
      if (!match) match = await client.match(matchId);
      timeline = await client.timeline(matchId);
      break;
    } catch (err) {
      if (!isRiotError(err, 'NOT_FOUND')) throw err;
      if (last) {
        if (match) break; // keep what we have
        throw err;
      }
    }
    await sleep(delays[attempt]);
  }

  if (!match) throw new RiotApiError('NOT_FOUND', 404, `Match ${matchId} not found`);
  const game = normalizeMatch(match, timeline);
  (opts.save ?? ((g: GameRecord) => saveGame(puuid, g)))(game);
  return game;
}
