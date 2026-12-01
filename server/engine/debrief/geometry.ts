/**
 * Summoner's Rift geometry. Coordinates run 0..~14900 on both axes, blue base bottom-left,
 * red base top-right. The river runs along the anti-diagonal (x + y ~ 15000), mid lane along
 * the main diagonal, top lane hugs the left and top edges, bot lane the bottom and right edges.
 * These are coarse zones for coaching text, not pixel-perfect map data.
 */
import type { TeamId } from '../../../shared/types.ts';

export type MapSide = 'blue' | 'red';
export type MapZone =
  | { kind: 'base'; side: MapSide }
  | { kind: 'lane'; lane: 'TOP' | 'MID' | 'BOT' }
  | { kind: 'river' }
  | { kind: 'jungle'; side: MapSide };

/** Zone seen from one team's point of view. */
export type RelZone = 'own_base' | 'enemy_base' | 'lane' | 'river' | 'own_jungle' | 'enemy_jungle';

const MAP_MAX = 14900;
const BASE_RADIUS = 5200;
const LANE_EDGE = 2300;
const MID_HALF_WIDTH = 1400;
const RIVER_HALF_WIDTH = 1300;
const RIVER_SUM = 15000;

export function distance(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(ax - bx, ay - by);
}

export function classifyZone(x: number, y: number): MapZone {
  if (distance(x, y, 0, 0) < BASE_RADIUS) return { kind: 'base', side: 'blue' };
  if (distance(x, y, MAP_MAX, MAP_MAX) < BASE_RADIUS) return { kind: 'base', side: 'red' };
  if (x < LANE_EDGE || y > MAP_MAX - LANE_EDGE) return { kind: 'lane', lane: 'TOP' };
  if (y < LANE_EDGE || x > MAP_MAX - LANE_EDGE) return { kind: 'lane', lane: 'BOT' };
  if (Math.abs(x - y) < MID_HALF_WIDTH) return { kind: 'lane', lane: 'MID' };
  if (Math.abs(x + y - RIVER_SUM) < RIVER_HALF_WIDTH) return { kind: 'river' };
  return { kind: 'jungle', side: x + y < RIVER_SUM ? 'blue' : 'red' };
}

export function teamSide(teamId: TeamId): MapSide {
  return teamId === 100 ? 'blue' : 'red';
}

export function relativeZone(x: number, y: number, teamId: TeamId): RelZone {
  const z = classifyZone(x, y);
  const mine = teamSide(teamId);
  switch (z.kind) {
    case 'base': return z.side === mine ? 'own_base' : 'enemy_base';
    case 'jungle': return z.side === mine ? 'own_jungle' : 'enemy_jungle';
    case 'river': return 'river';
    case 'lane': return 'lane';
  }
}

/** True when the point is noticeably past the river on the enemy's half. */
export function isEnemySide(x: number, y: number, teamId: TeamId, margin = 1500): boolean {
  const s = x + y;
  return teamId === 100 ? s > RIVER_SUM + margin : s < RIVER_SUM - margin;
}

/** Short phrase for where something happened: "in the enemy jungle", "in top lane". */
export function zonePhrase(x: number, y: number, teamId: TeamId): string {
  const z = classifyZone(x, y);
  const mine = teamSide(teamId);
  switch (z.kind) {
    case 'base': return z.side === mine ? 'in your base' : 'in the enemy base';
    case 'jungle': return z.side === mine ? 'in your jungle' : 'in the enemy jungle';
    case 'river': return 'in the river';
    case 'lane': {
      const lane = z.lane === 'TOP' ? 'top lane' : z.lane === 'MID' ? 'mid lane' : 'bot lane';
      return isEnemySide(x, y, teamId, 2500) ? `deep in ${lane}` : `in ${lane}`;
    }
  }
}
