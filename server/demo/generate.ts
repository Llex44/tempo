/**
 * Demo-data generator: deterministic, internally consistent sample games (with full timelines) for a
 * first-time user without a Riot API key, and for end-to-end tests.
 *
 * The games tell a story about one player ("You"): a mid-lane main with a three-champion pool, decent
 * farming that visibly improves over the series (CS at 10 rises), a recurring habit of dying early to
 * ganks and solo overextensions in some games, and weak vision. Each game follows a scenario (clean win,
 * thrown game, carried, hard loss, comeback, great game in a loss, even win/loss).
 *
 * Generation order per game: player setup → kills (chronological, with death timers so nobody acts while
 * dead) → objectives → buildings → plates → wards → per-second economy simulation (cs, xp, gold, shopping,
 * level-ups) sampled into minute frames → end-of-game totals derived from frames and events.
 *
 * Conventions: frame `cs` is lane minions + jungle monsters (same as ParticipantRecord.cs), `jungleCs` is the
 * jungle part. Frames are taken every 60 s plus a final frame at the end of the game.
 */
import type {
  GameRecord, MapLane, ObjectiveKind, ParticipantRecord, Role, TeamId, TeamRecord, TimelineEvent, TimelineFrame,
} from '../../shared/types.ts';

export interface DemoChampion { key: number; id: string; roles: Role[] }

export interface DemoOptions {
  puuid: string;
  count: number;
  seed?: number;
  /** Epoch ms; games end before this. Defaults to a fixed date so output stays deterministic. */
  now?: number;
  patch: string;
  champions: DemoChampion[];
  completedItems?: number[];
  boots?: number[];
}

// ───────────────────────────── PRNG ─────────────────────────────

class Rand {
  private s: number;
  constructor(seed: number) { this.s = seed >>> 0; }
  next(): number {
    this.s = (this.s + 0x6d2b79f5) >>> 0;
    let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  float(a: number, b: number): number { return a + (b - a) * this.next(); }
  int(a: number, b: number): number { return a + Math.floor(this.next() * (b - a + 1)); }
  chance(p: number): boolean { return this.next() < p; }
  pick<T>(arr: readonly T[]): T { return arr[Math.floor(this.next() * arr.length)]; }
  weighted<T>(items: readonly T[], weights: readonly number[]): T | undefined {
    let total = 0;
    for (const w of weights) total += Math.max(0, w);
    if (total <= 0) return undefined;
    let x = this.next() * total;
    for (let i = 0; i < items.length; i++) {
      x -= Math.max(0, weights[i]);
      if (x < 0) return items[i];
    }
    return items[items.length - 1];
  }
  shuffle<T>(arr: T[]): T[] {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(this.next() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }
}

function mix(a: number, b: number): number {
  let h = (a ^ Math.imul((b + 0x9e3779b9) >>> 0, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return (h ^ (h >>> 16)) >>> 0;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

// ───────────────────────────── Game constants ─────────────────────────────

const ROLE_ORDER: Role[] = ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'];
/** Total XP needed to reach level index+1. */
const XP_TABLE = [0, 280, 660, 1140, 1720, 2400, 3180, 4060, 5040, 6120, 7300, 8580, 9960, 11440, 13020, 14700, 16480, 18360];
const DEATH_BASE = [10, 10, 12, 12, 14, 16, 20, 25, 28, 32.5, 35, 37.5, 40, 42.5, 45, 47.5, 50, 52.5];
const MAP_MAX = 14800;
const FOUNTAIN: Record<TeamId, [number, number]> = { 100: [450, 450], 200: [14350, 14350] };
const DRAGON_PIT: [number, number] = [9800, 4400];
const BARON_PIT: [number, number] = [5000, 10400];
const DRAGON_TYPES = ['FIRE_DRAGON', 'WATER_DRAGON', 'EARTH_DRAGON', 'AIR_DRAGON', 'HEXTECH_DRAGON', 'CHEMTECH_DRAGON'];

/** Lane paths from the blue base (f = 0) to the red base (f = 1). */
const LANE_PATH: Record<MapLane, Array<[number, number]>> = {
  TOP: [[1150, 3600], [1300, 13500], [11200, 13650]],
  MID: [[3700, 3700], [11100, 11100]],
  BOT: [[3600, 1150], [13500, 1300], [13650, 11200]],
};

/** Approximate structure positions, keyed by the team that owns them. */
const TOWER_POS: Record<TeamId, Record<MapLane, [number, number][]>> = {
  100: {
    TOP: [[981, 10441], [1512, 6699], [1169, 4287], [1171, 3571]],
    MID: [[5846, 6396], [5048, 4812], [3651, 3696], [3203, 3208]],
    BOT: [[10504, 1029], [6919, 1483], [4281, 1253], [3452, 1236]],
  },
  200: {
    TOP: [[4318, 13875], [7943, 13411], [10481, 13650], [11261, 13676]],
    MID: [[8955, 8510], [9767, 10113], [11134, 11207], [11598, 11667]],
    BOT: [[13866, 4505], [13327, 8226], [13624, 10572], [13604, 11316]],
  },
};
const NEXUS_TOWER_POS: Record<TeamId, [number, number][]> = { 100: [[1748, 2270], [2177, 1807]], 200: [[12611, 13084], [13052, 12612]] };

/** Jungle camps, keyed by the team whose jungle they are in. */
const CAMPS: Record<TeamId, [number, number][]> = {
  100: [[3800, 7900], [3800, 6500], [6900, 5400], [7800, 4000], [8400, 2700], [2100, 8400]],
  200: [[11000, 6900], [11000, 8300], [7900, 9400], [7000, 10800], [6400, 12100], [12700, 6400]],
};

const SPELLS: Record<Role, number[][]> = {
  TOP: [[4, 12], [4, 12], [4, 14], [6, 12]],
  JUNGLE: [[11, 4], [4, 11], [11, 6]],
  MIDDLE: [[4, 14], [4, 12], [4, 14], [4, 21], [4, 1]],
  BOTTOM: [[4, 7], [4, 7], [4, 21], [4, 1], [6, 7]],
  UTILITY: [[4, 14], [4, 3], [4, 14], [4, 7]],
};
const KEYSTONES: Record<Role, Array<number | null>> = {
  TOP: [8010, 8437, 8010, 8369, 8230],
  JUNGLE: [8010, 8112, 8128, 8369, 8010],
  MIDDLE: [8112, 8229, 8214, 8010, 8112, 8369],
  BOTTOM: [8005, 8008, 8021, 8369, 8005],
  UTILITY: [8214, 8439, 8465, 8229, 8369, null],
};

const laneOf = (role: Role): MapLane | null =>
  role === 'TOP' ? 'TOP' : role === 'MIDDLE' ? 'MID' : role === 'BOTTOM' || role === 'UTILITY' ? 'BOT' : null;
const other = (t: TeamId): TeamId => (t === 100 ? 200 : 100);
const pidOf = (team: TeamId, role: Role): number => (team === 100 ? 1 : 6) + ROLE_ORDER.indexOf(role);

function levelFromXp(xp: number): number {
  let l = 1;
  while (l < 18 && xp >= XP_TABLE[l]) l++;
  return l;
}

function lanePoint(lane: MapLane, fBlue: number): [number, number] {
  const pts = LANE_PATH[lane];
  const segs: number[] = [];
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    segs.push(d);
    total += d;
  }
  let dist = clamp(fBlue, 0, 1) * total;
  for (let i = 0; i < segs.length; i++) {
    if (dist <= segs[i] || i === segs.length - 1) {
      const k = segs[i] === 0 ? 0 : dist / segs[i];
      return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * k, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * k];
    }
    dist -= segs[i];
  }
  return pts[pts.length - 1];
}
/** Point along a lane, measured from `team`'s own base (0) towards the enemy base (1). */
const laneFrom = (lane: MapLane, team: TeamId, f: number): [number, number] => lanePoint(lane, team === 100 ? f : 1 - f);

function jitter(r: Rand, p: [number, number], amount: number): [number, number] {
  return [
    Math.round(clamp(p[0] + r.float(-amount, amount), 100, MAP_MAX - 100)),
    Math.round(clamp(p[1] + r.float(-amount, amount), 100, MAP_MAX - 100)),
  ];
}

// ───────────────────────────── Scenarios ─────────────────────────────

type Scenario = 'stomp_win' | 'thrown' | 'carried' | 'hard_loss' | 'comeback' | 'great_in_loss' | 'even_win' | 'even_loss';
const SCENARIOS: Scenario[] = ['stomp_win', 'thrown', 'carried', 'hard_loss', 'comeback', 'great_in_loss', 'even_win', 'even_loss'];

interface ScenarioSpec {
  win: boolean;
  /** Duration range in minutes (and for the short-stomp variant). */
  dur: [number, number];
  shortDur?: [number, number];
  /** Team advantage keypoints [minute, value in -1..1] for the subject's team. */
  adv: (D: number, r: Rand) => Array<[number, number]>;
  /** Subject vs lane opponent. */
  laneAdv: [number, number];
  perf: [number, number];
  killW: number;
  /** Weight of the subject as a random victim before / after 15 minutes. */
  deathWEarly: number;
  deathWLate: number;
  ganks: [number, number];
  solos: [number, number];
  prebaron: [number, number];
}

const SPECS: Record<Scenario, ScenarioSpec> = {
  stomp_win: {
    win: true, dur: [23, 29], shortDur: [18.2, 20.5],
    adv: (D) => [[0, 0], [5, 0.25], [10, 0.55], [15, 0.75], [D, 0.95]],
    laneAdv: [0.35, 0.7], perf: [1.05, 1.2], killW: 1.5, deathWEarly: 0, deathWLate: 0.35,
    ganks: [0, 0], solos: [0, 0], prebaron: [0, 0],
  },
  thrown: {
    win: false, dur: [32, 40],
    adv: (D) => {
      const th = D * 0.68;
      return [[0, 0], [8, 0.2], [15, 0.45], [th - 1, 0.5], [th + 1, -0.1], [D - 3, -0.4], [D, -0.9]];
    },
    laneAdv: [0.35, 0.7], perf: [1.0, 1.15], killW: 1.3, deathWEarly: 0.25, deathWLate: 1.0,
    ganks: [0, 0], solos: [0, 1], prebaron: [2, 2],
  },
  carried: {
    win: true, dur: [26, 34],
    adv: (D) => [[0, 0], [10, -0.25], [16, 0], [24, 0.35], [D, 0.9]],
    laneAdv: [-0.7, -0.35], perf: [0.82, 0.95], killW: 0.7, deathWEarly: 0.25, deathWLate: 1.1,
    ganks: [1, 2], solos: [1, 2], prebaron: [0, 0],
  },
  hard_loss: {
    win: false, dur: [24, 30], shortDur: [18.2, 20.5],
    adv: (D) => [[0, 0], [6, -0.2], [10, -0.45], [15, -0.65], [D, -0.95]],
    laneAdv: [-0.6, -0.25], perf: [0.8, 0.95], killW: 0.6, deathWEarly: 0.25, deathWLate: 1.3,
    ganks: [2, 2], solos: [1, 2], prebaron: [0, 0],
  },
  comeback: {
    win: true, dur: [33, 41],
    adv: (D) => [[0, 0], [10, -0.25], [20, -0.45], [D * 0.72, -0.35], [D * 0.8, 0.2], [D, 0.85]],
    laneAdv: [-0.3, 0.1], perf: [0.95, 1.1], killW: 1.0, deathWEarly: 0.25, deathWLate: 0.9,
    ganks: [0, 1], solos: [0, 1], prebaron: [0, 0],
  },
  great_in_loss: {
    win: false, dur: [28, 37],
    adv: (D) => [[0, 0], [10, 0.1], [18, -0.15], [D * 0.7, -0.35], [D, -0.9]],
    laneAdv: [0.5, 0.8], perf: [1.2, 1.35], killW: 2.6, deathWEarly: 0.2, deathWLate: 0.6,
    ganks: [0, 0], solos: [0, 0], prebaron: [0, 0],
  },
  even_win: {
    win: true, dur: [25, 35],
    adv: (D, r) => [[0, 0], [10, r.float(-0.2, 0.2)], [20, r.float(-0.2, 0.2)], [D * 0.75, 0.1], [D, 0.85]],
    laneAdv: [-0.3, 0.3], perf: [0.9, 1.1], killW: 1.0, deathWEarly: 0.25, deathWLate: 1.0,
    ganks: [0, 1], solos: [0, 1], prebaron: [0, 0],
  },
  even_loss: {
    win: false, dur: [25, 35],
    adv: (D, r) => [[0, 0], [10, r.float(-0.2, 0.2)], [20, r.float(-0.2, 0.2)], [D * 0.75, -0.1], [D, -0.85]],
    laneAdv: [-0.3, 0.3], perf: [0.9, 1.05], killW: 0.9, deathWEarly: 0.25, deathWLate: 1.0,
    ganks: [0, 1], solos: [0, 1], prebaron: [0, 1],
  },
};

// ───────────────────────────── Series plan ─────────────────────────────

interface GamePlan {
  index: number;
  scenario: Scenario;
  durationSec: number;
  role: Role;
  champion: DemoChampion;
  startedAt: number;
  seed: number;
  /** 0 (first game) .. 1 (latest game): drives the improvement trend. */
  progress: number;
}

const DAY = 86_400_000;
const DEFAULT_NOW = Date.UTC(2026, 0, 15, 22, 0, 0);

function championsFor(champions: DemoChampion[], role: Role): DemoChampion[] {
  const primary = champions.filter((c) => c.roles[0] === role);
  const any = champions.filter((c) => c.roles.includes(role) && c.roles[0] !== role);
  return [...primary, ...any];
}

function planSeries(opts: DemoOptions, seed: number, now: number): GamePlan[] {
  const r = new Rand(mix(seed, 0x51ed));
  const n = Math.max(0, Math.floor(opts.count));
  const champs = opts.champions;

  // Identity: three mid champions, plus a secondary role for the odd off-role game.
  const mids = championsFor(champs, 'MIDDLE');
  const midPrimary = mids.filter((c) => c.roles[0] === 'MIDDLE');
  const poolSource = midPrimary.length >= 3 ? r.shuffle([...midPrimary]) : [...r.shuffle([...midPrimary]), ...r.shuffle(mids.filter((c) => c.roles[0] !== 'MIDDLE'))];
  const pool: DemoChampion[] = [];
  for (const c of [...poolSource, ...r.shuffle([...champs])]) {
    if (pool.length >= 3) break;
    if (!pool.some((p) => p.key === c.key)) pool.push(c);
  }
  const secondaryRole: Role = r.pick(['TOP', 'UTILITY', 'BOTTOM'] as Role[]);
  const secondaryPool = championsFor(champs, secondaryRole).filter((c) => !pool.some((p) => p.key === c.key)).slice(0, 6);

  // Scenarios: shuffled decks so every story shows up and wins ≈ losses.
  const scenarios: Scenario[] = [];
  while (scenarios.length < n) scenarios.push(...r.shuffle([...SCENARIOS]));
  scenarios.length = n;
  let shortStomps = 0;

  const plans: GamePlan[] = [];
  for (let i = 0; i < n; i++) {
    const scenario = scenarios[i];
    const spec = SPECS[scenario];
    let durRange = spec.dur;
    if (spec.shortDur && shortStomps < 2 && (scenario === 'stomp_win' ? shortStomps === 0 || r.chance(0.3) : r.chance(0.5))) {
      durRange = spec.shortDur;
      shortStomps++;
    }
    const durationSec = Math.round(r.float(durRange[0], durRange[1]) * 60) | 1;
    const offRole = i > 0 && secondaryPool.length > 0 && r.chance(0.1);
    const role: Role = offRole ? secondaryRole : 'MIDDLE';
    const champion = offRole ? r.pick(secondaryPool.slice(0, 2)) : (r.weighted(pool, [0.5, 0.3, 0.2].slice(0, pool.length)) ?? pool[0]);
    plans.push({ index: i, scenario, durationSec, role, champion, startedAt: 0, seed: mix(seed, i + 1), progress: n > 1 ? i / (n - 1) : 1 });
  }

  // Schedule: going back day by day from `now`, 1–4 games per played day, sessions of back-to-back games.
  const span = Math.max(1, Math.round(n / 2.1));
  const perDay: number[] = Array.from({ length: span }, (_, d) => (d === 0 || !r.chance(0.18) ? 1 : 0));
  let left = n - perDay.reduce((a, b) => a + b, 0);
  if (left < 0) {
    for (let d = perDay.length - 1; d >= 0 && left < 0; d--) if (perDay[d]) { perDay[d] = 0; left++; }
  }
  while (left > 0) {
    const open = perDay.map((k, d) => (k > 0 && k < 4 ? d : -1)).filter((d) => d >= 0);
    if (!open.length) { perDay.push(1); left--; continue; }
    perDay[r.pick(open)]++;
    left--;
  }
  let cursor = n; // plans are chronological; the newest games are assigned first
  for (let d = 0; d < perDay.length; d++) {
    const k = perDay[d];
    if (k === 0) continue;
    let end = now - d * DAY - Math.round(r.float(0.3, 3) * 3_600_000);
    for (let j = 0; j < k; j++) {
      const plan = plans[--cursor];
      plan.startedAt = end - plan.durationSec * 1000;
      end = plan.startedAt - Math.round(r.float(3, 14) * 60_000);
    }
  }
  return plans;
}

// ───────────────────────────── Game simulation ─────────────────────────────

interface Player {
  pid: number;
  team: TeamId;
  role: Role;
  champ: DemoChampion;
  isSubject: boolean;
  puuid: string;
  perf: number;
  /** Champion "class" factor for damage numbers (stable per champion). */
  dmgFactor: number;
  laneRateEarly: number;
  laneRateLate: number;
  jgRateEarly: number;
  jgRateLate: number;
  xpRates: [number, number, number];
  killW: number;
}

interface Death { t: number; until: number }
interface KillRec { t: number; killer: number; victim: number; assists: number[]; x: number; y: number; bounty: number; shutdown: number }
interface ObjRec { t: number; teamId: TeamId; killerId: number; assistIds: number[]; kind: ObjectiveKind; subType?: string }
interface BuildRec { t: number; teamId: TeamId; killerId: number; assistIds: number[]; kind: 'TOWER' | 'INHIBITOR'; lane: MapLane; tier?: 'OUTER' | 'INNER' | 'BASE' | 'NEXUS'; pos: [number, number] }
interface PlateRec { t: number; teamId: TeamId; killerId: number; lane: MapLane }
interface WardRec { t: number; pid: number; wardType: string; kill: boolean }

type IntentKind = 'gank' | 'solo' | 'prebaron' | 'lane' | 'jungle' | 'fight' | 'fightKill';
interface Intent { t: number; kind: IntentKind; team?: TeamId; lane?: MapLane; loc?: [number, number]; tries: number; seq: number; final?: boolean }

class GameSim {
  readonly r: Rand;
  readonly plan: GamePlan;
  readonly opts: DemoOptions;
  readonly spec: ScenarioSpec;
  readonly D: number;
  readonly players: Player[] = [];
  readonly subj: Player;
  readonly subjTeam: TeamId;
  readonly winner: TeamId;
  readonly advPts: Array<[number, number]>;
  readonly laneAdv: Record<MapLane, number>;
  /** Start of the decisive final fight (seconds). */
  readonly finalFight: number;
  readonly deaths: Death[][] = [];
  readonly kills: KillRec[] = [];
  readonly objectives: ObjRec[] = [];
  readonly buildings: BuildRec[] = [];
  readonly plates: PlateRec[] = [];
  readonly wards: WardRec[] = [];
  readonly goldEvents: Array<{ t: number; pid: number; amount: number }> = [];
  readonly activity: Array<Array<{ t: number; x: number; y: number }>> = [];
  readonly scriptedBarons: Array<{ t: number; team: TeamId }> = [];
  bans: Record<TeamId, number[]> = { 100: [], 200: [] };
  private spree: number[] = [];
  private deathStreak: number[] = [];
  private seq = 0;

  constructor(plan: GamePlan, opts: DemoOptions) {
    this.plan = plan;
    this.opts = opts;
    this.r = new Rand(plan.seed);
    this.spec = SPECS[plan.scenario];
    this.D = plan.durationSec;
    const r = this.r;
    this.subjTeam = r.chance(0.5) ? 100 : 200;
    this.winner = this.spec.win ? this.subjTeam : other(this.subjTeam);
    this.advPts = this.spec.adv(this.D / 60, r);
    const subjLane = laneOf(plan.role) ?? 'MID';
    const early = this.advAt(this.subjTeam, 600);
    this.laneAdv = { TOP: 0, MID: 0, BOT: 0 };
    for (const l of ['TOP', 'MID', 'BOT'] as MapLane[]) {
      this.laneAdv[l] = l === subjLane ? r.float(this.spec.laneAdv[0], this.spec.laneAdv[1]) : clamp(early * 0.7 + r.float(-0.35, 0.35), -0.8, 0.8);
    }
    this.finalFight = this.D - r.float(140, 195);
    for (let i = 0; i <= 10; i++) { this.deaths.push([]); this.activity.push([]); this.spree.push(0); this.deathStreak.push(0); }
    this.setupPlayers();
    this.subj = this.players.find((p) => p.isSubject)!;
  }

  // ── helpers ──
  /** Advantage of `team` at time t (seconds), -1..1. */
  advAt(team: TeamId, t: number): number {
    const m = t / 60;
    const pts = this.advPts;
    let v = pts[pts.length - 1][1];
    if (m <= pts[0][0]) v = pts[0][1];
    else {
      for (let i = 1; i < pts.length; i++) {
        if (m <= pts[i][0]) {
          const [m0, v0] = pts[i - 1];
          const [m1, v1] = pts[i];
          v = m1 === m0 ? v1 : v0 + (v1 - v0) * ((m - m0) / (m1 - m0));
          break;
        }
      }
    }
    return team === this.subjTeam ? v : -v;
  }
  laneAdvFor(team: TeamId, lane: MapLane): number { return team === this.subjTeam ? this.laneAdv[lane] : -this.laneAdv[lane]; }
  p(pid: number): Player { return this.players[pid - 1]; }
  team(t: TeamId): Player[] { return this.players.filter((p) => p.team === t); }
  alive(pid: number, t: number): boolean {
    for (const d of this.deaths[pid]) if (t >= d.t && t < d.until) return false;
    return true;
  }
  aliveOf(team: TeamId, t: number): Player[] { return this.team(team).filter((p) => this.alive(p.pid, t)); }
  /** Raw (death-agnostic) level estimate used for death timers. */
  levelAt(pl: Player, t: number): number {
    const m = t / 60;
    const [e, mid, late] = pl.xpRates;
    const start = pl.role === 'JUNGLE' ? 1.5 : 1.25;
    const xp = Math.max(0, Math.min(m, 14) - start) * e + Math.max(0, Math.min(m, 25) - 14) * mid + Math.max(0, m - 25) * late;
    return levelFromXp(xp * 0.95);
  }
  deathTimer(pl: Player, t: number): number {
    const lvl = this.levelAt(pl, t);
    return DEATH_BASE[lvl - 1] * (1 + clamp((t / 60 - 15) * 0.02, 0, 0.5));
  }

  // ── setup ──
  private setupPlayers(): void {
    const r = this.r;
    const champs = this.opts.champions;
    const used = new Set<number>([this.plan.champion.key]);
    const pickFor = (role: Role): DemoChampion => {
      const cands = championsFor(champs, role).filter((c) => !used.has(c.key));
      const anyFree = champs.filter((c) => !used.has(c.key));
      const c = cands.length ? r.pick(cands.slice(0, Math.max(6, Math.ceil(cands.length * 0.8)))) : anyFree.length ? r.pick(anyFree) : r.pick(champs);
      used.add(c.key);
      return c;
    };
    const subjPerf = r.float(this.spec.perf[0], this.spec.perf[1]);
    const subjLane = laneOf(this.plan.role) ?? 'MID';
    for (const team of [100, 200] as TeamId[]) {
      const teamBias = this.advAt(team, this.D * 30) * 0.08; // avg-ish advantage
      for (const role of ROLE_ORDER) {
        const pid = pidOf(team, role);
        const isSubject = team === this.subjTeam && role === this.plan.role;
        const champ = isSubject ? this.plan.champion : pickFor(role);
        const lane = laneOf(role);
        const la = lane ? this.laneAdvFor(team, lane) : this.advAt(team, 600) * 0.5;
        let perf = isSubject ? subjPerf : clamp(r.float(0.9, 1.1) * (1 + teamBias) * (1 + 0.08 * la), 0.75, 1.3);
        if (!isSubject && team !== this.subjTeam && lane === subjLane && (role === this.plan.role)) perf = clamp(perf * (1 - 0.1 * this.laneAdv[subjLane]), 0.75, 1.3);
        const baseLane: Record<Role, [number, number]> = { TOP: [6.5, 6.8], JUNGLE: [0.3, 1.2], MIDDLE: [6.9, 7.0], BOTTOM: [7.2, 7.8], UTILITY: [0.9, 0.6] };
        const baseJg: Record<Role, [number, number]> = { TOP: [0, 0.5], JUNGLE: [6.6, 5.4], MIDDLE: [0, 0.9], BOTTOM: [0, 0.7], UTILITY: [0, 0] };
        const baseXp: Record<Role, [number, number, number]> = {
          TOP: [425, 530, 650], JUNGLE: [370, 480, 610], MIDDLE: [430, 530, 650], BOTTOM: [330, 490, 640], UTILITY: [300, 400, 520],
        };
        let laneRateEarly = baseLane[role][0] * perf * (1 + 0.12 * la) * r.float(0.92, 1.08);
        let laneRateLate = baseLane[role][1] * perf * r.float(0.92, 1.08);
        if (isSubject && role === 'MIDDLE') {
          // The improvement arc: CS at 10 climbs from ~52 to ~80 over the series.
          const target = 52 + 27 * this.plan.progress + r.float(-4, 4) + 5 * this.laneAdv[subjLane];
          laneRateEarly = target / 8.4;
          laneRateLate = (6.6 + 1.3 * this.plan.progress) * r.float(0.95, 1.05) * (0.9 + 0.1 * perf);
        }
        const k = (perf - 1) * 0.6 + 1;
        this.players.push({
          pid, team, role, champ, isSubject,
          puuid: isSubject ? this.opts.puuid : `demo-npc-${(this.plan.seed >>> 0).toString(16)}-${pid}`,
          perf,
          dmgFactor: 0.85 + (mix(champ.key, 77) % 1000) / 1000 * 0.3,
          laneRateEarly, laneRateLate,
          jgRateEarly: baseJg[role][0] * perf * r.float(0.93, 1.07),
          jgRateLate: baseJg[role][1] * perf * r.float(0.85, 1.15),
          xpRates: [baseXp[role][0] * k * (1 + 0.08 * la), baseXp[role][1] * k, baseXp[role][2] * k],
          killW: isSubject ? this.spec.killW : 1,
        });
      }
    }
    // Bans: champions nobody picked.
    const free = r.shuffle(champs.filter((c) => !used.has(c.key)).map((c) => c.key));
    this.bans = { 100: free.slice(0, 5), 200: free.slice(5, 10) };
  }

  // ── kills ──
  private victimWeight(pl: Player, t: number): number {
    const role: Record<Role, number> = { TOP: 1, JUNGLE: 0.85, MIDDLE: 1, BOTTOM: 1.15, UTILITY: 1.05 };
    let w = role[pl.role] / Math.sqrt(pl.perf);
    if (pl.isSubject) w *= t < 900 ? this.spec.deathWEarly : this.spec.deathWLate;
    return w;
  }
  private killerWeight(pl: Player): number {
    const role: Record<Role, number> = { TOP: 1, JUNGLE: 1, MIDDLE: 1.2, BOTTOM: 1.35, UTILITY: 0.3 };
    return role[pl.role] * pl.perf * pl.killW * (1 + 0.15 * Math.min(this.spree[pl.pid], 4));
  }
  private assistChance(pl: Player): number {
    const role: Record<Role, number> = { TOP: 0.4, JUNGLE: 0.6, MIDDLE: 0.5, BOTTOM: 0.5, UTILITY: 0.75 };
    return role[pl.role] * (pl.isSubject ? Math.min(1.3, pl.killW) : 1);
  }

  private addKill(t: number, killer: number, victim: number, assists: number[], loc: [number, number]): void {
    const vp = this.p(victim);
    const first = this.kills.length === 0;
    const ds = this.deathStreak[victim];
    const base = first ? 400 : [300, 300, 274, 220, 176, 140, 112, 100][Math.min(ds, 7)];
    const sp = this.spree[victim];
    const shutdown = sp >= 3 ? Math.min(700, 150 + 100 * (sp - 3)) : sp === 2 ? 75 : 0;
    const [x, y] = jitter(this.r, loc, 0);
    this.kills.push({ t, killer, victim, assists, x, y, bounty: base, shutdown });
    this.goldEvents.push({ t, pid: killer, amount: base + shutdown });
    if (assists.length) {
      const share = Math.floor((base + shutdown) * 0.5 / assists.length);
      for (const a of assists) this.goldEvents.push({ t, pid: a, amount: share });
    }
    this.spree[killer]++;
    this.deathStreak[killer] = 0;
    this.spree[victim] = 0;
    this.deathStreak[victim]++;
    this.deaths[victim].push({ t, until: t + this.deathTimer(vp, t) });
    for (const pid of [killer, victim, ...assists]) this.activity[pid].push({ t, x, y });
  }

  private pickKiller(cands: Player[]): Player | undefined {
    return this.r.weighted(cands, cands.map((c) => this.killerWeight(c)));
  }
  private pickAssists(cands: Player[], exclude: number[], scale = 1): number[] {
    return cands.filter((c) => !exclude.includes(c.pid) && this.r.chance(clamp(this.assistChance(c) * scale, 0, 0.95))).map((c) => c.pid);
  }
  private attackerTeam(t: number, lane?: MapLane): TeamId {
    let a = 0.5 + 0.38 * this.advAt(this.subjTeam, t);
    if (lane) a += 0.25 * this.laneAdv[lane];
    return this.r.chance(clamp(a, 0.08, 0.92)) ? this.subjTeam : other(this.subjTeam);
  }

  simulateKills(): void {
    const r = this.r;
    const D = this.D;
    const Ff = this.finalFight;
    const q: Intent[] = [];
    const push = (it: Omit<Intent, 'tries' | 'seq'> & { tries?: number }) => q.push({ tries: 0, ...it, seq: this.seq++ });
    const subjLane = laneOf(this.plan.role) ?? 'MID';
    const enemy = other(this.subjTeam);

    // Scripted habits of the subject.
    const nG = r.int(this.spec.ganks[0], this.spec.ganks[1]);
    for (let i = 0; i < nG; i++) push({ t: r.float(180, 690), kind: 'gank' });
    const nS = r.int(this.spec.solos[0], this.spec.solos[1]);
    for (let i = 0; i < nS; i++) push({ t: r.float(300, 780), kind: 'solo' });
    const nB = r.int(this.spec.prebaron[0], this.spec.prebaron[1]);
    if (nB > 0 && D > 27 * 60) {
      const throwT = Math.max(1240, this.plan.scenario === 'thrown' ? D * 0.68 - 50 : r.float(Math.max(1240, D * 0.6), D * 0.8));
      push({ t: throwT, kind: 'prebaron', team: enemy });
      if (nB > 1) push({ t: Math.max(throwT + 240, Ff - r.float(45, 80)), kind: 'prebaron' });
    }
    if (this.plan.scenario === 'comeback') {
      const t = D * 0.78;
      for (let i = 0; i < 4; i++) push({ t: t + i * r.float(3, 6), kind: 'fightKill', team: this.subjTeam, loc: [BARON_PIT[0] + 900, BARON_PIT[1] - 700] });
      this.scriptedBarons.push({ t: t + r.float(35, 55), team: this.subjTeam });
    }

    // Laning phase skirmishes.
    const nLane = r.int(7, 11);
    for (let i = 0; i < nLane; i++) push({ t: r.float(150, 840), kind: 'lane', lane: r.weighted(['TOP', 'MID', 'BOT'] as MapLane[], [1, 0.9, 1.3]) });
    const nJg = r.int(2, 3);
    for (let i = 0; i < nJg; i++) push({ t: r.float(180, 840), kind: 'jungle' });
    // Mid/late game fights.
    for (let t = 840 + r.float(20, 120); t < Ff - 40; t += r.float(70, 160)) push({ t, kind: 'fight' });
    // The decisive fight before the final push.
    const finalLoc = r.chance(0.5) ? laneFrom('MID', this.winner, r.float(0.62, 0.72)) : [BARON_PIT[0] + 600, BARON_PIT[1] - 400] as [number, number];
    const nFinal = r.int(3, 5);
    for (let i = 0; i < nFinal; i++) push({ t: Ff + i * r.float(3, 6), kind: 'fightKill', team: this.winner, loc: finalLoc, final: true });

    while (q.length) {
      q.sort((a, b) => a.t - b.t || a.seq - b.seq);
      const it = q.shift()!;
      const t = it.t;
      const retry = (dt: number, limit: number) => {
        if (it.tries < 10 && t + dt < limit) q.push({ ...it, t: t + dt, tries: it.tries + 1, seq: this.seq++ });
      };
      // Outside the final fight, nobody on the winning side dies in the last moments.
      const latest = it.final ? D - 60 : Ff - 25;
      if (t > latest) continue;
      switch (it.kind) {
        case 'gank':
        case 'solo': {
          const s = this.subj;
          const oppRole: Role = s.role === 'UTILITY' ? 'BOTTOM' : s.role;
          const opp = this.p(pidOf(enemy, oppRole));
          const jg = this.p(pidOf(enemy, 'JUNGLE'));
          if (!this.alive(s.pid, t) || !this.alive(opp.pid, t) || (it.kind === 'gank' && !this.alive(jg.pid, t))) { retry(r.float(20, 45), 900); break; }
          if (it.kind === 'solo') {
            this.addKill(t, opp.pid, s.pid, [], jitter(r, laneFrom(subjLane, s.team, r.float(0.64, 0.75)), 220));
          } else {
            const killer = r.chance(0.55) ? jg : opp;
            const assists = [killer === jg ? opp.pid : jg.pid];
            if (subjLane === 'BOT') {
              const sup = this.p(pidOf(enemy, 'UTILITY'));
              if (this.alive(sup.pid, t) && r.chance(0.7)) assists.push(sup.pid);
            }
            this.addKill(t, killer.pid, s.pid, assists, jitter(r, laneFrom(subjLane, s.team, r.float(0.5, 0.6)), 250));
          }
          break;
        }
        case 'prebaron': {
          const s = this.subj;
          const killers = this.aliveOf(enemy, t).filter((p) => p.role !== 'UTILITY');
          if (!this.alive(s.pid, t) || killers.length < 2) { retry(r.float(15, 30), Ff - 30); break; }
          const killer = this.pickKiller(killers)!;
          const assists = this.pickAssists(this.aliveOf(enemy, t), [killer.pid], 0.8).slice(0, 2);
          const loc: [number, number] = this.subjTeam === 100
            ? (r.chance(0.5) ? [r.float(5600, 6400), r.float(9600, 10200)] : [r.float(6600, 7800), r.float(10600, 11800)])
            : (r.chance(0.5) ? [r.float(4200, 5000), r.float(9100, 9700)] : [r.float(3300, 4400), r.float(7400, 8400)]);
          this.addKill(t, killer.pid, s.pid, assists, jitter(r, loc, 150));
          if (it.team) {
            // The throw: the enemy collapses on the rest and takes baron.
            for (let i = 0; i < r.int(1, 3); i++) push({ t: t + 5 + i * r.float(4, 8), kind: 'fightKill', team: enemy, loc: [BARON_PIT[0] + 500, BARON_PIT[1] - 300] });
            this.scriptedBarons.push({ t: t + r.float(30, 55), team: enemy });
          }
          break;
        }
        case 'lane': {
          const lane = it.lane!;
          const att = this.attackerTeam(t, lane);
          const def = other(att);
          const roles: Role[] = lane === 'TOP' ? ['TOP'] : lane === 'MID' ? ['MIDDLE'] : ['BOTTOM', 'UTILITY'];
          const victims = roles.map((ro) => this.p(pidOf(def, ro))).filter((p) => this.alive(p.pid, t));
          const laners = roles.map((ro) => this.p(pidOf(att, ro))).filter((p) => this.alive(p.pid, t));
          const jg = this.p(pidOf(att, 'JUNGLE'));
          const victim = r.weighted(victims, victims.map((v) => this.victimWeight(v, t)));
          if (!victim || !laners.length) break;
          const gank = this.alive(jg.pid, t) && r.chance(0.35);
          const killerPool = gank ? [...laners, jg] : laners;
          const killer = this.pickKiller(killerPool)!;
          const assists = killerPool.filter((p) => p !== killer && (p === jg || r.chance(0.75))).map((p) => p.pid);
          this.addKill(t, killer.pid, victim.pid, assists, jitter(r, laneFrom(lane, def, r.float(0.42, 0.66)), 300));
          break;
        }
        case 'jungle': {
          const att = this.attackerTeam(t);
          const def = other(att);
          const jgA = this.p(pidOf(att, 'JUNGLE'));
          const jgD = this.p(pidOf(def, 'JUNGLE'));
          if (!this.alive(jgA.pid, t)) break;
          const victim = this.alive(jgD.pid, t) && r.chance(0.7) ? jgD : r.pick(this.aliveOf(def, t).filter((p) => !p.isSubject || r.chance(this.spec.deathWEarly)));
          if (!victim) break;
          const helper = this.p(pidOf(att, r.pick(['MIDDLE', 'TOP', 'UTILITY'] as Role[])));
          const assists = this.alive(helper.pid, t) && r.chance(0.5) ? [helper.pid] : [];
          const loc = r.chance(0.6) ? r.pick(CAMPS[def]) : r.pick(CAMPS[att]);
          this.addKill(t, jgA.pid, victim.pid, assists, jitter(r, loc, 450));
          break;
        }
        case 'fight': {
          const att = this.attackerTeam(t);
          const def = other(att);
          const kind = r.weighted(['dragon', 'baron', 'mid', 'side', 'jungle'], [0.25, t > 1200 ? 0.22 : 0.05, 0.2, 0.2, 0.15]);
          let loc: [number, number];
          if (kind === 'dragon') loc = [DRAGON_PIT[0] + r.float(-900, 600), DRAGON_PIT[1] + r.float(-500, 900)];
          else if (kind === 'baron') loc = [BARON_PIT[0] + r.float(-500, 1000), BARON_PIT[1] + r.float(-900, 500)];
          else if (kind === 'mid') loc = laneFrom('MID', def, r.float(0.4, 0.62));
          else if (kind === 'side') loc = laneFrom(r.pick(['TOP', 'BOT'] as MapLane[]), def, r.float(0.35, 0.65));
          else loc = r.pick(CAMPS[def]);
          const n = r.weighted([1, 2, 3, 4, 5], [0.34, 0.3, 0.2, 0.11, 0.05])!;
          let dt = 0;
          for (let i = 0; i < n; i++) {
            push({ t: t + dt, kind: 'fightKill', team: att, loc });
            dt += r.float(2, 7);
          }
          if (r.chance(0.3)) push({ t: t + r.float(1, dt + 2), kind: 'fightKill', team: def, loc });
          break;
        }
        case 'fightKill': {
          const att = it.team!;
          const def = other(att);
          const killers = this.aliveOf(att, t);
          const victims = this.aliveOf(def, t);
          const victim = r.weighted(victims, victims.map((v) => this.victimWeight(v, t) + (it.final ? 0.3 : 0)));
          const killer = this.pickKiller(killers);
          if (!victim || !killer) break;
          const assists = this.pickAssists(killers, [killer.pid], it.final ? 1.3 : 1);
          this.addKill(t, killer.pid, victim.pid, assists, jitter(r, it.loc!, 550));
          break;
        }
      }
    }
  }

  // ── objectives ──
  private objectiveTeam(team: TeamId, t: number, kind: ObjectiveKind): { killer: number; assists: number[] } | null {
    const alive = this.aliveOf(team, t);
    if (!alive.length) return null;
    const jg = alive.find((p) => p.role === 'JUNGLE');
    const killer = jg && this.r.chance(0.9) ? jg : this.r.pick(alive);
    const chance: Record<ObjectiveKind, Record<Role, number>> = {
      DRAGON: { TOP: 0.2, JUNGLE: 0.8, MIDDLE: 0.5, BOTTOM: 0.75, UTILITY: 0.8 },
      ELDER: { TOP: 0.7, JUNGLE: 0.8, MIDDLE: 0.8, BOTTOM: 0.8, UTILITY: 0.8 },
      BARON: { TOP: 0.7, JUNGLE: 0.8, MIDDLE: 0.8, BOTTOM: 0.75, UTILITY: 0.8 },
      HERALD: { TOP: 0.5, JUNGLE: 0.8, MIDDLE: 0.5, BOTTOM: 0.15, UTILITY: 0.3 },
      GRUBS: { TOP: 0.45, JUNGLE: 0.8, MIDDLE: 0.35, BOTTOM: 0.1, UTILITY: 0.25 },
      ATAKHAN: { TOP: 0.6, JUNGLE: 0.8, MIDDLE: 0.6, BOTTOM: 0.6, UTILITY: 0.6 },
    };
    const assists = alive.filter((p) => p !== killer && this.r.chance(chance[kind][p.role])).map((p) => p.pid);
    return { killer: killer.pid, assists };
  }

  private addObjective(t: number, team: TeamId, kind: ObjectiveKind, subType?: string): boolean {
    let who = this.objectiveTeam(team, t, kind);
    if (!who) { team = other(team); who = this.objectiveTeam(team, t, kind); }
    if (!who) return false;
    const rec: ObjRec = { t, teamId: team, killerId: who.killer, assistIds: who.assists, kind };
    if (subType) rec.subType = subType;
    this.objectives.push(rec);
    const pos = kind === 'DRAGON' || kind === 'ELDER' ? DRAGON_PIT : BARON_PIT;
    for (const pid of [who.killer, ...who.assists]) this.activity[pid].push({ t, x: pos[0], y: pos[1] });
    if (kind === 'BARON') for (const pl of this.team(team)) this.goldEvents.push({ t, pid: pl.pid, amount: 300 });
    return true;
  }

  private favoured(t: number, strength = 0.42): TeamId {
    return this.r.chance(clamp(0.5 + strength * this.advAt(this.subjTeam, t), 0.08, 0.92)) ? this.subjTeam : other(this.subjTeam);
  }

  simulateObjectives(): void {
    const r = this.r;
    const D = this.D;
    const Ff = this.finalFight;
    // Dragons from 5:00, respawning 5 minutes after each kill, until a soul.
    const counts: Record<TeamId, number> = { 100: 0, 200: 0 };
    const first = r.pick(DRAGON_TYPES);
    const second = r.pick(DRAGON_TYPES.filter((d) => d !== first));
    let spawn = 300;
    for (let i = 0; spawn < D - 90 && counts[100] < 4 && counts[200] < 4; i++) {
      const t = spawn + r.float(8, 140);
      if (t > Math.min(D - 70, Ff + 40)) break;
      const sub = i === 0 ? first : i === 1 ? second : second;
      const before = this.objectives.length;
      if (this.addObjective(t, this.favoured(t), 'DRAGON', sub)) counts[this.objectives[before].teamId]++;
      spawn = t + 300;
    }
    // Void grubs (one camp of three) around 8:00.
    const gt = 480 + r.float(10, 80);
    const gTeam = this.favoured(gt, 0.5);
    for (let i = 0; i < 3; i++) this.addObjective(gt + i * r.float(5, 9), gTeam, 'GRUBS');
    // Rift Herald mid game.
    const ht = 900 + r.float(15, 150);
    if (ht < Ff - 60) this.addObjective(ht, this.favoured(ht, 0.5), 'HERALD');
    // Barons: scripted ones first, then the leading team may take one late.
    const barons = [...this.scriptedBarons].sort((a, b) => a.t - b.t);
    const okBaron = (t: number) => t >= 1205 && t < Math.min(D - 60, Ff + 30) && barons.every((b) => Math.abs(b.t - t) >= 380);
    const tries = D > 1500 ? (r.chance(0.7) ? 1 : 0) + (D > 2100 && r.chance(0.4) ? 1 : 0) : (D > 1290 && r.chance(0.5) ? 1 : 0);
    for (let i = 0; i < tries; i++) {
      const t = r.float(Math.max(1210, D * 0.55), Math.max(1215, Ff - 30));
      if (okBaron(t)) barons.push({ t, team: this.favoured(t, 0.6) });
    }
    for (const b of barons.sort((a, c) => a.t - c.t)) if (b.t >= 1200 && b.t < D - 30) this.addObjective(b.t, b.team, 'BARON');
  }

  // ── buildings ──
  simulateBuildings(): void {
    const r = this.r;
    const D = this.D;
    const Ff = this.finalFight;
    const lanes: MapLane[] = ['TOP', 'MID', 'BOT'];
    const tiers: Array<'OUTER' | 'INNER' | 'BASE'> = ['OUTER', 'INNER', 'BASE'];
    const finalLane = r.weighted(lanes, [1, 1.6, 1.2])!;
    const plans: Array<{ att: TeamId; lane: MapLane; tier: number; t: number; final?: boolean }> = [];
    for (const att of [100, 200] as TeamId[]) {
      const isWinner = att === this.winner;
      let avg = 0;
      for (let m = 1; m <= 9; m++) avg += this.advAt(att, (D * m) / 10);
      const s = (avg / 9 + 1) / 2; // 0..1 dominance
      const early = this.advAt(att, 900) > 0.15;
      const outerWin: [number, number] = early ? [Math.max(510, D * 0.3), Math.max(560, D * 0.55)] : [Math.max(660, D * 0.45), Math.max(700, D * 0.75)];
      const limit = isWinner ? D - 200 : Ff - 60;
      for (const lane of lanes) {
        const isFinal = isWinner && lane === finalLane;
        let progress: number;
        if (isFinal) progress = 4;
        else if (isWinner) progress = s > 0.7 ? r.int(1, 3) : s > 0.5 ? r.int(1, 2) : r.int(0, 2);
        else progress = s < 0.3 ? r.int(0, 1) : s < 0.5 ? r.int(0, 2) : r.chance(0.35) ? 4 : r.int(1, 3);
        let t = r.float(outerWin[0], outerWin[1]);
        const times: number[] = [];
        for (let tier = 0; tier < Math.min(progress, 3); tier++) {
          if (tier > 0) t += r.float(90, 330);
          times.push(t);
        }
        if (isFinal) {
          // Outer and inner must fall before the decisive fight; base, inhibitor right after it.
          times[0] = Math.min(times[0], Ff - r.float(100, 200));
          times[1] = clamp(times[1], times[0] + 40, Ff - r.float(30, 50));
          times[2] = Ff + r.float(15, 35);
          for (let i = 0; i < 3; i++) plans.push({ att, lane, tier: i, t: times[i], final: true });
          plans.push({ att, lane, tier: 3, t: times[2] + r.float(10, 25), final: true });
          continue;
        }
        for (let i = 0; i < times.length; i++) {
          if (times[i] > limit) break;
          plans.push({ att, lane, tier: i, t: times[i] });
          if (i === 2 && progress === 4 && times[i] + 30 < limit) plans.push({ att, lane, tier: 3, t: times[i] + r.float(10, 30) });
        }
      }
      if (isWinner) {
        plans.push({ att, lane: 'MID', tier: 4, t: D - r.float(42, 55), final: true });
        plans.push({ att, lane: 'MID', tier: 5, t: D - r.float(14, 26), final: true });
      }
    }
    plans.sort((a, b) => a.t - b.t);
    const nexusKey = (pl: { att: TeamId; lane: MapLane; tier: number }) => (pl.tier >= 4 ? `${pl.att}:NEXUS` : `${pl.att}:${pl.lane}`);
    const lastByLane = new Map<string, number>();
    const blocked = new Set<string>();
    for (const pl of plans) {
      const key = `${pl.att}:${pl.lane}`;
      if (blocked.has(key) || (pl.tier >= 4 && blocked.has(`${pl.att}:NEXUS`))) continue;
      let t = Math.max(pl.t, (lastByLane.get(key) ?? 0) + 8);
      if (pl.tier >= 4) t = Math.max(t, (lastByLane.get(`${pl.att}:NEXUS`) ?? 0) + 8);
      let attackers = this.aliveOf(pl.att, t);
      while (attackers.length === 0 && t < D - 6) { t += 5; attackers = this.aliveOf(pl.att, t); }
      if (!attackers.length) { blocked.add(nexusKey(pl)); continue; }
      const laners = attackers.filter((p) => laneOf(p.role) === pl.lane);
      const killer = laners.length && this.r.chance(0.6) ? r.pick(laners) : r.pick(attackers);
      const assists = attackers.filter((p) => p !== killer && r.chance(pl.final ? 0.7 : 0.35)).map((p) => p.pid);
      const def = other(pl.att);
      const nexus = pl.tier >= 4;
      const rec: BuildRec = {
        t, teamId: def, killerId: killer.pid, assistIds: assists,
        kind: pl.tier === 3 ? 'INHIBITOR' : 'TOWER',
        lane: nexus ? 'MID' : pl.lane,
        pos: nexus ? NEXUS_TOWER_POS[def][pl.tier - 4] : TOWER_POS[def][pl.lane][pl.tier],
      };
      if (pl.tier !== 3) rec.tier = nexus ? 'NEXUS' : tiers[pl.tier];
      this.buildings.push(rec);
      lastByLane.set(key, t);
      if (nexus) lastByLane.set(`${pl.att}:NEXUS`, t);
      for (const pid of [killer.pid, ...assists]) this.activity[pid].push({ t, x: rec.pos[0], y: rec.pos[1] });
      if (rec.kind === 'TOWER') {
        for (const p of this.team(pl.att)) this.goldEvents.push({ t, pid: p.pid, amount: p === killer ? 350 : assists.includes(p.pid) ? 200 : 75 });
      } else {
        this.goldEvents.push({ t, pid: killer.pid, amount: 50 });
      }
    }
    // Plates (before 14:00 and before the outer tower falls).
    for (const att of [100, 200] as TeamId[]) {
      const def = other(att);
      for (const lane of lanes) {
        const outer = this.buildings.find((b) => b.teamId === def && b.lane === lane && b.tier === 'OUTER');
        const end = Math.min(840, outer ? outer.t - 10 : 840);
        if (end < 300) continue;
        const la = this.laneAdvFor(att, lane);
        const n = clamp(Math.round(r.float(0, 2) + 2.6 * la + (outer && outer.t < 840 ? 1 : 0)), 0, outer && outer.t < 840 ? 4 : 5);
        const times = Array.from({ length: n }, () => r.float(270, end)).sort((a, b) => a - b);
        const roles: Role[] = lane === 'TOP' ? ['TOP'] : lane === 'MID' ? ['MIDDLE'] : ['BOTTOM', 'UTILITY'];
        for (const t of times) {
          const cands = roles.map((ro) => this.p(pidOf(att, ro))).filter((p) => this.alive(p.pid, t));
          if (!cands.length) continue;
          const killer = cands[0];
          this.plates.push({ t, teamId: def, killerId: killer.pid, lane });
          this.goldEvents.push({ t, pid: killer.pid, amount: 125 });
          const pos = TOWER_POS[def][lane][0];
          this.activity[killer.pid].push({ t, x: pos[0], y: pos[1] });
        }
      }
    }
  }

  // ── wards ──
  simulateWards(): void {
    const r = this.r;
    const D = this.D;
    const mins = D / 60;
    const placed: Record<TeamId, number> = { 100: 0, 200: 0 };
    const spots: WardRec[] = [];
    const nextAlive = (pid: number, t: number): number => {
      for (let guard = 0; guard < 20 && !this.alive(pid, t); guard++) {
        const d = this.deaths[pid].find((x) => t >= x.t && t < x.until)!;
        t = d.until + r.float(5, 25);
      }
      return t;
    };
    for (const pl of this.players) {
      const rates: Record<Role, [number, number, number]> = {
        // placed / min, control / min, killed / min
        UTILITY: [r.float(1.1, 1.5), r.float(0.14, 0.24), r.float(0.15, 0.3)],
        JUNGLE: [r.float(0.35, 0.5), r.float(0.07, 0.12), r.float(0.1, 0.2)],
        TOP: [r.float(0.28, 0.42), r.float(0.02, 0.06), r.float(0.04, 0.1)],
        MIDDLE: [r.float(0.3, 0.45), r.float(0.03, 0.07), r.float(0.05, 0.1)],
        BOTTOM: [r.float(0.3, 0.42), r.float(0.02, 0.05), r.float(0.04, 0.09)],
      };
      let [pr, cr, kr] = rates[pl.role];
      let controls = Math.round(cr * mins + r.float(-0.5, 0.5));
      if (pl.isSubject) {
        pr = r.float(0.2, 0.3) * (pl.role === 'UTILITY' ? 3.5 : 1);
        kr = r.float(0.02, 0.05);
        controls = r.weighted([0, 1, 2, 3], [0.38, 0.37, 0.17, 0.08])!;
      }
      const nWards = Math.max(1, Math.round(pr * mins));
      const nKill = Math.max(0, Math.round(kr * mins + r.float(-0.5, 0.5)));
      const ctrlIdx = new Set<number>();
      while (ctrlIdx.size < Math.min(controls, nWards)) ctrlIdx.add(r.int(0, nWards - 1));
      for (let i = 0; i < nWards; i++) {
        const t = nextAlive(pl.pid, r.float(80, D - 10));
        if (t >= D - 3) continue;
        let type = 'YELLOW_TRINKET';
        if (ctrlIdx.has(i)) type = 'CONTROL_WARD';
        else if (pl.role === 'UTILITY' && t > 300 && r.chance(0.6)) type = 'SIGHT_WARD';
        else if (pl.role !== 'UTILITY' && pl.role !== 'JUNGLE' && t > 1200 && r.chance(0.3)) type = 'BLUE_TRINKET';
        spots.push({ t, pid: pl.pid, wardType: type, kill: false });
        placed[pl.team]++;
      }
      for (let i = 0; i < nKill; i++) {
        const t = nextAlive(pl.pid, r.float(240, D - 10));
        if (t >= D - 3) continue;
        spots.push({ t, pid: pl.pid, wardType: r.weighted(['YELLOW_TRINKET', 'CONTROL_WARD', 'SIGHT_WARD'], [0.55, 0.2, 0.25])!, kill: true });
      }
    }
    // Never more ward kills than the other team placed wards.
    const killed: Record<TeamId, number> = { 100: 0, 200: 0 };
    for (const w of spots.sort((a, b) => a.t - b.t)) {
      if (w.kill) {
        const team = this.p(w.pid).team;
        if (killed[team] >= Math.floor(placed[other(team)] * 0.6)) continue;
        killed[team]++;
      }
      this.wards.push(w);
    }
  }
}

// ───────────────────────────── Economy & assembly ─────────────────────────────

function laneGold(t: number): number { return 21 + Math.min(t / 60, 35) * 0.45; }
function jungleGold(t: number): number { return 26 + Math.min(t / 60, 35) * 0.3; }

function assemble(sim: GameSim, plan: GamePlan, opts: DemoOptions): GameRecord {
  const r = sim.r;
  const D = sim.D;
  const players = sim.players;
  const events: Array<{ ev: TimelineEvent; order: number }> = [];
  let order = 0;
  const emit = (ev: TimelineEvent) => events.push({ ev, order: order++ });
  const ms = (t: number) => Math.round(t * 1000);

  // Item plans.
  const completed = opts.completedItems ?? [];
  const bootsList = opts.boots ?? [];
  const itemPlans = players.map((pl) => {
    const picks = r.shuffle([...completed]).slice(0, 5);
    const list: Array<{ id: number; cost: number }> = [];
    picks.forEach((id, i) => {
      list.push({ id, cost: 3000 });
      if (i === 0 && bootsList.length) list.push({ id: r.pick(bootsList), cost: 1100 });
    });
    if (!picks.length && bootsList.length) list.push({ id: r.pick(bootsList), cost: 1100 });
    void pl;
    return list;
  });

  // Shopping moments: start, periodic recalls, and every death.
  const shops = players.map((pl) => {
    const s: number[] = [];
    for (let t = r.float(250, 420); t < D; t += r.float(180, 330)) s.push(t);
    for (const d of sim.deaths[pl.pid]) s.push(d.t + 1);
    return s.sort((a, b) => a - b);
  });

  // Per-minute noise for cs rates.
  const nMin = Math.ceil(D / 60) + 1;
  const noise = players.map(() => Array.from({ length: nMin }, () => r.float(0.82, 1.18)));

  const goldEv = [...sim.goldEvents].sort((a, b) => a.t - b.t);
  let gi = 0;
  const st = players.map(() => ({ xp: 0, laneCs: 0, jgCs: 0, gold: 500, spent: 0, itemSpend: 0, next: 0, level: 1, shop: 0, items: [] as number[] }));
  const frames: TimelineFrame[] = [];

  const posAt = (pl: Player, t: number): [number, number] => {
    if (!sim.alive(pl.pid, t) || t < 30) return jitter(r, FOUNTAIN[pl.team], 150);
    let best: { t: number; x: number; y: number } | null = null;
    for (const a of sim.activity[pl.pid]) if (Math.abs(a.t - t) <= 20 && (!best || Math.abs(a.t - t) < Math.abs(best.t - t))) best = a;
    if (best) return jitter(r, [best.x, best.y], 250);
    const lane = laneOf(pl.role);
    const adv = sim.advAt(pl.team, t);
    if (t < 840) {
      if (!lane) {
        const own = t < 120 || r.chance(0.75 - 0.2 * adv);
        return jitter(r, r.pick(CAMPS[own ? pl.team : other(pl.team)]), 400);
      }
      const f = t < 90 ? 0.3 : 0.47 + 0.07 * sim.laneAdvFor(pl.team, lane) + r.float(-0.06, 0.06);
      return jitter(r, laneFrom(lane, pl.team, f), 250);
    }
    const choice = r.weighted(['side', 'mid', 'dragon', 'baron', 'jungle'], [
      pl.role === 'TOP' ? 3 : pl.role === 'BOTTOM' ? 1.2 : 0.6, 1.5, 1, t > 1200 ? 1 : 0.3, pl.role === 'JUNGLE' ? 2 : 0.8,
    ]);
    if (choice === 'side') return jitter(r, laneFrom(pl.role === 'TOP' ? 'TOP' : r.pick(['TOP', 'BOT'] as MapLane[]), pl.team, clamp(0.5 + 0.2 * adv + r.float(-0.12, 0.12), 0.15, 0.85)), 300);
    if (choice === 'mid') return jitter(r, laneFrom('MID', pl.team, clamp(0.45 + 0.2 * adv + r.float(-0.1, 0.1), 0.15, 0.85)), 300);
    if (choice === 'dragon') return jitter(r, DRAGON_PIT, 1100);
    if (choice === 'baron') return jitter(r, BARON_PIT, 1100);
    return jitter(r, r.pick(CAMPS[r.chance(0.7 - 0.2 * adv) ? pl.team : other(pl.team)]), 450);
  };

  const snapshot = (t: number) => {
    const p: TimelineFrame['p'] = {};
    for (const pl of players) {
      const s = st[pl.pid - 1];
      const gold = Math.floor(s.gold);
      const [x, y] = posAt(pl, t);
      p[pl.pid] = {
        gold, currentGold: Math.max(0, gold - s.spent), xp: Math.floor(s.xp), level: s.level,
        cs: Math.floor(s.laneCs) + Math.floor(s.jgCs), jungleCs: Math.floor(s.jgCs), x, y,
      };
    }
    frames.push({ t: ms(t), p });
  };

  snapshot(0);
  for (let sec = 1; sec <= D; sec++) {
    const minute = Math.floor((sec - 1) / 60);
    for (const pl of players) {
      const s = st[pl.pid - 1];
      const alive = sim.alive(pl.pid, sec - 0.5) && sim.alive(pl.pid, sec);
      if (sec > 65) s.gold += 2.04 + (pl.role === 'UTILITY' ? 1.1 : 0);
      if (alive) {
        const late = sec >= 840;
        const nz = noise[pl.pid - 1][minute];
        const adv = 1 + 0.1 * sim.advAt(pl.team, sec);
        const laneStart = pl.role === 'JUNGLE' ? 180 : 90;
        if (sec > laneStart) {
          const lr = (late ? pl.laneRateLate * adv : pl.laneRateEarly * (sec < 120 ? 0.6 : 1)) * nz / 60;
          s.laneCs += lr;
          s.gold += lr * laneGold(sec);
        }
        if (sec > 90) {
          const jr = (late ? pl.jgRateLate * adv : pl.jgRateEarly) * nz / 60;
          s.jgCs += jr;
          s.gold += jr * jungleGold(sec);
        }
        const xpStart = pl.role === 'JUNGLE' ? 90 : 75;
        if (sec > xpStart) {
          const [e, m, l] = pl.xpRates;
          const rate = sec < 840 ? e : sec < 1500 ? m : l;
          s.xp += (rate * (1 + 0.12 * sim.advAt(pl.team, sec)) * 1.04) / 60;
          const lvl = levelFromXp(s.xp);
          while (s.level < lvl) {
            s.level++;
            emit({ type: 'LEVEL', t: ms(sec), participantId: pl.pid, level: s.level });
          }
        }
      }
    }
    while (gi < goldEv.length && goldEv[gi].t <= sec) {
      st[goldEv[gi].pid - 1].gold += goldEv[gi].amount;
      gi++;
    }
    // Shopping.
    for (const pl of players) {
      const s = st[pl.pid - 1];
      if (sec === 5) s.spent += 450 + r.int(0, 50);
      const sh = shops[pl.pid - 1];
      while (s.shop < sh.length && sh[s.shop] <= sec) {
        s.shop++;
        const pocket = Math.floor(s.gold) - s.spent;
        if (pocket < 300) continue;
        const amount = Math.floor(pocket * r.float(0.82, 1));
        s.spent += amount;
        s.itemSpend += amount;
        const planList = itemPlans[pl.pid - 1];
        let threshold = 0;
        for (let i = 0; i <= s.next && i < planList.length; i++) threshold += planList[i].cost;
        while (s.next < planList.length && s.itemSpend >= threshold) {
          const it = planList[s.next];
          s.items.push(it.id);
          emit({ type: 'ITEM', t: ms(sec), participantId: pl.pid, itemId: it.id, action: 'BUY' });
          s.next++;
          if (s.next < planList.length) threshold += planList[s.next].cost;
        }
      }
    }
    if (sec % 60 === 0 || sec === D) snapshot(sec);
  }

  // Events.
  for (const k of sim.kills) emit({ type: 'KILL', t: ms(k.t), killerId: k.killer, victimId: k.victim, assistIds: k.assists, x: k.x, y: k.y, bounty: k.bounty, shutdown: k.shutdown });
  for (const o of sim.objectives) {
    const ev: TimelineEvent = { type: 'OBJECTIVE', t: ms(o.t), teamId: o.teamId, killerId: o.killerId, assistIds: o.assistIds, kind: o.kind };
    if (o.subType) ev.subType = o.subType;
    emit(ev);
  }
  for (const b of sim.buildings) {
    const ev: TimelineEvent = { type: 'BUILDING', t: ms(b.t), teamId: b.teamId, killerId: b.killerId, assistIds: b.assistIds, kind: b.kind, lane: b.lane };
    if (b.tier) ev.tier = b.tier;
    emit(ev);
  }
  for (const p of sim.plates) emit({ type: 'PLATE', t: ms(p.t), teamId: p.teamId, killerId: p.killerId, lane: p.lane });
  for (const w of sim.wards) {
    if (w.kill) emit({ type: 'WARD_KILL', t: ms(w.t), killerId: w.pid, wardType: w.wardType });
    else emit({ type: 'WARD_PLACED', t: ms(w.t), creatorId: w.pid, wardType: w.wardType });
  }
  events.sort((a, b) => a.ev.t - b.ev.t || a.order - b.order);
  const timelineEvents = events.map((e) => e.ev);

  // End-of-game totals.
  const last = frames[frames.length - 1];
  const f10 = frames[10];
  const mins = D / 60;
  const teamKills: Record<TeamId, number> = { 100: 0, 200: 0 };
  for (const k of sim.kills) teamKills[sim.p(k.killer).team]++;
  const firstKiller = sim.kills.length ? sim.kills[0].killer : -1;

  const participants: ParticipantRecord[] = players.map((pl) => {
    const f = last.p[pl.pid];
    const myKills = sim.kills.filter((k) => k.killer === pl.pid);
    const deaths = sim.kills.filter((k) => k.victim === pl.pid);
    const assists = sim.kills.filter((k) => k.assists.includes(pl.pid));
    const kp = teamKills[pl.team] ? (myKills.length + assists.length) / teamKills[pl.team] : 0;
    let multi = myKills.length ? 1 : 0;
    let chain = 1;
    for (let i = 1; i < myKills.length; i++) {
      chain = myKills[i].t - myKills[i - 1].t <= 10 ? chain + 1 : 1;
      multi = Math.max(multi, Math.min(5, chain));
    }
    const towerTakedowns = sim.buildings.filter((b) => b.kind === 'TOWER' && (b.killerId === pl.pid || b.assistIds.includes(pl.pid)));
    const towerKills = towerTakedowns.filter((b) => b.killerId === pl.pid).length;
    const plates = sim.plates.filter((p) => p.killerId === pl.pid).length;
    const objs = sim.objectives.filter((o) => o.killerId === pl.pid || o.assistIds.includes(pl.pid));
    const wardsPlaced = sim.wards.filter((w) => w.pid === pl.pid && !w.kill);
    const wardsKilled = sim.wards.filter((w) => w.pid === pl.pid && w.kill).length;
    const controls = wardsPlaced.filter((w) => w.wardType === 'CONTROL_WARD').length;
    const timeDead = deaths.reduce((acc, k) => {
      const d = sim.deaths[pl.pid].find((x) => x.t === k.t)!;
      return acc + Math.max(0, Math.min(d.until, D) - d.t);
    }, 0);

    const dmgBase: Record<Role, number> = { TOP: 640, JUNGLE: 520, MIDDLE: 840, BOTTOM: 860, UTILITY: 330 };
    const takenBase: Record<Role, number> = { TOP: 1050, JUNGLE: 1000, MIDDLE: 640, BOTTOM: 560, UTILITY: 620 };
    const turretBase: Record<Role, number> = { TOP: 110, JUNGLE: 30, MIDDLE: 85, BOTTOM: 120, UTILITY: 25 };
    const ccBase: Record<Role, number> = { TOP: 0.8, JUNGLE: 1.0, MIDDLE: 0.9, BOTTOM: 0.4, UTILITY: 1.5 };
    const visionPerMin: Record<Role, number> = { TOP: 0.2, JUNGLE: 0.35, MIDDLE: 0.2, BOTTOM: 0.2, UTILITY: 0.6 };
    const objDmg: Record<ObjectiveKind, number> = { DRAGON: 3800, ELDER: 6000, BARON: 9500, HERALD: 5000, GRUBS: 1300, ATAKHAN: 7000 };

    const damageToChampions = Math.round(dmgBase[pl.role] * mins * pl.perf * pl.dmgFactor * (0.75 + 0.5 * kp) * r.float(0.9, 1.1));
    const damageTaken = Math.round(takenBase[pl.role] * mins * r.float(0.85, 1.15) + deaths.length * 900);
    const damageToTurrets = Math.round(turretBase[pl.role] * mins * pl.perf * r.float(0.8, 1.2) + towerKills * 1800 + (towerTakedowns.length - towerKills) * 700 + plates * 300);
    const epic = objs.reduce((acc, o) => acc + objDmg[o.kind] * (o.killerId === pl.pid ? 1 : 0.35), 0);
    const damageToObjectives = Math.round(damageToTurrets + epic * r.float(0.85, 1.15));
    const visionScore = Math.round(wardsPlaced.length * 0.75 + wardsKilled * 1.1 + controls * 2.5 + visionPerMin[pl.role] * mins * r.float(0.8, 1.2));
    const jgCs = f.jungleCs;
    const enemyJungleCs = pl.role === 'JUNGLE'
      ? Math.round(jgCs * clamp(0.08 + 0.1 * sim.advAt(pl.team, D * 0.6), 0, 0.3) * r.float(0.6, 1.2))
      : jgCs > 10 && r.chance(0.3) ? r.int(0, Math.min(6, jgCs)) : 0;

    const spells = r.pick(SPELLS[pl.role]);
    return {
      participantId: pl.pid,
      puuid: pl.puuid,
      name: pl.isSubject ? 'You' : '',
      teamId: pl.team,
      championId: pl.champ.key,
      championName: pl.champ.id,
      role: pl.role,
      win: pl.team === sim.winner,
      kills: myKills.length,
      deaths: deaths.length,
      assists: assists.length,
      level: f.level,
      cs: f.cs,
      laneCs: f.cs - f.jungleCs,
      jungleCs: f.jungleCs,
      gold: f.gold,
      damageToChampions,
      damageTaken,
      damageToObjectives,
      damageToTurrets,
      visionScore,
      wardsPlaced: wardsPlaced.length,
      wardsKilled,
      controlWardsBought: controls,
      timeDeadSec: Math.round(timeDead),
      ccTimeSec: Math.round(ccBase[pl.role] * mins * r.float(0.6, 1.4)),
      healShieldOnAllies: Math.round((pl.role === 'UTILITY' ? r.float(80, 350) : r.float(0, 25)) * mins),
      items: [...st[pl.pid - 1].items],
      summonerSpells: [...spells],
      keystone: r.pick(KEYSTONES[pl.role]),
      firstBlood: pl.pid === firstKiller,
      turretTakedowns: towerTakedowns.length,
      soloKills: myKills.filter((k) => k.assists.length === 0).length,
      turretPlates: plates,
      csAt10: f10 ? f10.p[pl.pid].cs : null,
      enemyJungleCs,
      largestMultiKill: multi,
    };
  });

  const teams: TeamRecord[] = ([100, 200] as TeamId[]).map((teamId) => {
    const enemy = other(teamId);
    const objCount = (kind: ObjectiveKind) => sim.objectives.filter((o) => o.teamId === teamId && o.kind === kind).length;
    return {
      teamId,
      win: teamId === sim.winner,
      kills: teamKills[teamId],
      towers: sim.buildings.filter((b) => b.teamId === enemy && b.kind === 'TOWER').length,
      inhibitors: sim.buildings.filter((b) => b.teamId === enemy && b.kind === 'INHIBITOR').length,
      dragons: objCount('DRAGON') + objCount('ELDER'),
      barons: objCount('BARON'),
      heralds: objCount('HERALD'),
      grubs: objCount('GRUBS'),
      bans: [...sim.bans[teamId]],
    };
  });

  return {
    id: `DEMO_${plan.index + 1}`,
    source: 'demo',
    patch: opts.patch,
    queueId: 420,
    startedAt: plan.startedAt,
    durationSec: D,
    remake: false,
    participants,
    teams,
    timeline: { frames, events: timelineEvents },
  };
}

// ───────────────────────────── Entry point ─────────────────────────────

/**
 * Generate `count` demo games for the player `puuid`, newest first. Pure and deterministic for a given
 * seed / now / options.
 */
export function generateDemoGames(opts: DemoOptions): GameRecord[] {
  if (!opts.champions.length) throw new Error('generateDemoGames: champions list is empty');
  const seed = (opts.seed ?? 1) >>> 0;
  const now = opts.now ?? DEFAULT_NOW;
  const plans = planSeries(opts, seed, now);
  const games: GameRecord[] = [];
  for (const plan of plans) {
    const sim = new GameSim(plan, opts);
    sim.simulateKills();
    sim.simulateObjectives();
    sim.simulateBuildings();
    sim.simulateWards();
    games.push(assemble(sim, plan, opts));
  }
  return games.reverse();
}
