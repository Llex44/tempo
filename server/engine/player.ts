import type { Debrief, GameRecord, PlayerChampionStat } from '../../shared/types.ts';

/** Per-champion history for the player: recent games, wins, mastery, and average debrief score. */
export function playerChampionStats(
  games: GameRecord[],
  puuid: string,
  masteries: Array<{ championId: number; points: number }>,
  debriefScore?: (gameId: string) => number | null,
): PlayerChampionStat[] {
  const out = new Map<number, PlayerChampionStat & { scoreSum: number; scoreN: number }>();
  const row = (championId: number) => {
    let r = out.get(championId);
    if (!r) { r = { championId, games: 0, wins: 0, masteryPoints: 0, avgScore: null, scoreSum: 0, scoreN: 0 }; out.set(championId, r); }
    return r;
  };
  for (const g of games) {
    if (g.remake) continue;
    const me = g.participants.find((p) => p.puuid === puuid);
    if (!me) continue;
    const r = row(me.championId);
    r.games++; if (me.win) r.wins++;
    if (me.role) { r.roleGames ??= {}; r.roleGames[me.role] = (r.roleGames[me.role] ?? 0) + 1; }
    const s = debriefScore?.(g.id);
    if (s != null) { r.scoreSum += s; r.scoreN++; }
  }
  for (const m of masteries) row(m.championId).masteryPoints = m.points;
  return [...out.values()].map(({ scoreSum, scoreN, ...r }) => ({ ...r, avgScore: scoreN ? scoreSum / scoreN : null }));
}

/** Record against each champion faced in the same role (falls back to any enemy when roles are missing). */
export function nemesisStats(games: GameRecord[], puuid: string): Array<{ championId: number; games: number; wins: number }> {
  const out = new Map<number, { championId: number; games: number; wins: number }>();
  for (const g of games) {
    if (g.remake) continue;
    const me = g.participants.find((p) => p.puuid === puuid);
    if (!me || !me.role) continue;
    const opp = g.participants.find((p) => p.teamId !== me.teamId && p.role === me.role);
    if (!opp) continue;
    const r = out.get(opp.championId) ?? { championId: opp.championId, games: 0, wins: 0 };
    r.games++; if (me.win) r.wins++;
    out.set(opp.championId, r);
  }
  return [...out.values()];
}

export type { Debrief };
