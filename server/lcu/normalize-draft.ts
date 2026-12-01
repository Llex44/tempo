import type { DraftSlot, DraftState, Role } from '../../shared/types.ts';

/**
 * Turns `/lol-champ-select/v1/session` into DraftState.
 *
 * RANKED ANONYMITY: only cell ids, champion ids, pick intents, assigned positions and the local-player
 * flag are read from team entries. Names, summonerIds, puuids, obfuscated ids, nameVisibilityType etc.
 * are never touched; every output object is built field by field (no spreading of input objects).
 */

const POSITION_TO_ROLE: Record<string, Role> = {
  top: 'TOP',
  jungle: 'JUNGLE',
  middle: 'MIDDLE',
  mid: 'MIDDLE',
  bottom: 'BOTTOM',
  bot: 'BOTTOM',
  utility: 'UTILITY',
  support: 'UTILITY',
};

export function positionToRole(position: unknown): Role | null {
  if (typeof position !== 'string') return null;
  return POSITION_TO_ROLE[position.trim().toLowerCase()] ?? null;
}

const int = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : 0);
const cellOf = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : null);

interface Action {
  actorCellId: number | null;
  championId: number;
  completed: boolean;
  inProgress: boolean;
  type: 'pick' | 'ban' | 'other';
  isAlly: boolean | null;
}

function flattenActions(raw: unknown): Action[] {
  const out: Action[] = [];
  if (!Array.isArray(raw)) return out;
  for (const group of raw) {
    const list = Array.isArray(group) ? group : [group];
    for (const a of list) {
      if (!a || typeof a !== 'object') continue;
      const t = typeof (a as any).type === 'string' ? (a as any).type.toLowerCase() : '';
      out.push({
        actorCellId: cellOf((a as any).actorCellId),
        championId: int((a as any).championId),
        completed: (a as any).completed === true,
        inProgress: (a as any).isInProgress === true,
        type: t === 'pick' ? 'pick' : t === 'ban' ? 'ban' : 'other',
        isAlly: typeof (a as any).isAllyAction === 'boolean' ? (a as any).isAllyAction : null,
      });
    }
  }
  return out;
}

function banList(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((v) => int(typeof v === 'object' && v !== null ? (v as any).championId : v)).filter((id) => id > 0);
}

export function normalizeChampSelect(session: any, queueId: number | null): DraftState {
  const s = session && typeof session === 'object' ? session : {};
  const localCell = cellOf(s.localPlayerCellId);
  const actions = flattenActions(s.actions);
  const lockedPick = new Map<number, number>(); // cellId -> championId of completed pick
  for (const a of actions) {
    if (a.type === 'pick' && a.completed && a.actorCellId !== null) lockedPick.set(a.actorCellId, a.championId);
  }

  const toSlots = (team: unknown, mine: boolean): DraftSlot[] => {
    if (!Array.isArray(team)) return [];
    const slots: DraftSlot[] = [];
    for (const e of team) {
      if (!e || typeof e !== 'object') continue;
      const cellId = cellOf((e as any).cellId);
      if (cellId === null) continue;
      const locked = lockedPick.has(cellId);
      const championId = int((e as any).championId) || (locked ? int(lockedPick.get(cellId)) : 0);
      slots.push({
        cellId,
        championId,
        intentId: int((e as any).championPickIntent),
        role: positionToRole((e as any).assignedPosition),
        isMe: mine && localCell !== null && cellId === localCell,
        locked,
      });
    }
    return slots.sort((a, b) => a.cellId - b.cellId);
  };

  const allies = toSlots(s.myTeam, true);
  const enemies = toSlots(s.theirTeam, false);
  const allyCells = new Set(allies.map((x) => x.cellId));
  const enemyCells = new Set(enemies.map((x) => x.cellId));
  const me = allies.find((x) => x.isMe) ?? null;

  // Bans: completed ban actions, side from isAllyAction (fallback: which team owns the actor cell).
  const ally: number[] = [];
  const enemy: number[] = [];
  let sawBanAction = false;
  for (const a of actions) {
    if (a.type !== 'ban') continue;
    sawBanAction = true;
    if (!a.completed || a.championId <= 0) continue;
    const isAlly = a.isAlly ?? (a.actorCellId !== null && allyCells.has(a.actorCellId)
      ? true
      : a.actorCellId !== null && enemyCells.has(a.actorCellId) ? false : null);
    if (isAlly === true) ally.push(a.championId);
    else if (isAlly === false) enemy.push(a.championId);
  }
  if (!sawBanAction && s.bans && typeof s.bans === 'object') {
    ally.push(...banList(s.bans.myTeamBans));
    enemy.push(...banList(s.bans.theirTeamBans));
  }

  // What the local player is doing.
  let myAction: DraftState['myAction'] = 'WAITING';
  if (localCell !== null) {
    const mine = actions.filter((a) => a.actorCellId === localCell);
    const active = mine.find((a) => a.inProgress && !a.completed && a.type !== 'other');
    if (active) myAction = active.type === 'ban' ? 'BANNING' : 'PICKING';
    else if (mine.some((a) => a.type === 'pick' && a.completed) || (me?.locked ?? false)) myAction = 'DONE';
  }

  let timer: DraftState['timer'] = null;
  if (s.timer && typeof s.timer === 'object') {
    const remaining = Number(s.timer.adjustedTimeLeftInPhase);
    timer = {
      phase: typeof s.timer.phase === 'string' ? s.timer.phase : '',
      remainingMs: Number.isFinite(remaining) ? Math.max(0, Math.round(remaining)) : 0,
    };
  }

  const q = typeof queueId === 'number' && Number.isFinite(queueId) ? queueId : null;
  return {
    source: 'lcu',
    queueId: q,
    ranked: q === 420 || q === 440,
    myRole: me?.role ?? null,
    allies,
    enemies,
    bans: { ally, enemy },
    myAction,
    timer,
  };
}
