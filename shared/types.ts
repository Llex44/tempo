/**
 * Shared contracts between server modules and the web UI.
 * Types only (erasable) plus a few const arrays — safe to import from Node (native TS) and Vite.
 */

// ───────────────────────────── Basics ─────────────────────────────

export const ROLES = ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABEL: Record<Role, string> = {
  TOP: 'Top',
  JUNGLE: 'Jungle',
  MIDDLE: 'Mid',
  BOTTOM: 'Bot',
  UTILITY: 'Support',
};

export type TeamId = 100 | 200;
export type Grade = 'S' | 'A' | 'B' | 'C' | 'D';

/** Static champion data, derived from Data Dragon for the current patch. */
export interface ChampionStatic {
  /** Data Dragon id, e.g. "MonkeyKing". Used as the profile file name. */
  id: string;
  /** Numeric champion key used by the Riot API and the League client, e.g. 62. */
  key: number;
  name: string;
  title: string;
  tags: string[];
  attackRange: number;
  resource: string;
  /** Square icon URL. */
  icon: string;
  /** Loading/splash art URL (tall). */
  splash: string;
  spells: Array<{ slot: 'Q' | 'W' | 'E' | 'R'; name: string; description: string; cooldown: number[]; icon: string }>;
  passive: { name: string; description: string; icon: string };
}

// ───────────────────────── Champion knowledge ─────────────────────────

export const ARCHETYPES = [
  'JUGGERNAUT', 'DIVER', 'SKIRMISHER', 'VANGUARD', 'WARDEN', 'ASSASSIN',
  'BURST_MAGE', 'BATTLE_MAGE', 'ARTILLERY_MAGE', 'CONTROL_MAGE',
  'MARKSMAN', 'ENCHANTER', 'CATCHER', 'SPECIALIST',
] as const;
export type Archetype = (typeof ARCHETYPES)[number];

/** Things that beat a champion. Used for counter-pick scoring and matchup text. */
export const COUNTER_TAGS = [
  'HARD_CC',        // gets locked down and dies
  'POKE',           // cannot get into range / gets chipped out
  'BURST',          // squishy, dies to one rotation
  'LONG_RANGE',     // outranged in lane or fights
  'DIVE',           // immobile backliner, struggles when jumped on
  'EARLY_PRESSURE', // weak early, punished by lane bullies / invades
  'SUSTAINED_DPS',  // loses extended fights
  'ANTI_HEAL',      // relies on healing
  'MOBILITY',       // relies on landing skillshots / sticking to targets
  'TANKS',          // lacks damage to kill frontline
  'SPLIT_PUSH',     // cannot answer a side-lane duelist
  'KITING',         // melee with no gap close, gets kited
  'ALL_IN',         // loses hard all-ins
  'PERCENT_HP',     // tank shredded by %hp / true damage
  'WAVECLEAR',      // relies on sieging / pushing, stalled by waveclear
  'ROAMS',          // stuck in lane, punished by roaming opponents
  'SCALING',        // falls off, gets outscaled
  'DISENGAGE',      // needs to engage; neutralised by peel / disengage
] as const;
export type CounterTag = (typeof COUNTER_TAGS)[number];

export const TRAIT_KEYS = [
  'burst', 'dps', 'poke', 'waveclear', 'mobility', 'hardCC', 'engage', 'peel',
  'tankiness', 'sustain', 'splitpush', 'allIn', 'roam', 'antiTank', 'objective',
] as const;
export type TraitKey = (typeof TRAIT_KEYS)[number];

/**
 * Hand-authored champion knowledge. Deliberately about durable identity (kit shape, power curve,
 * how to trade) rather than patch numbers — live numbers come from the meta crawler.
 */
export interface ChampionProfile {
  /** Data Dragon id (file name without .json). */
  id: string;
  /** Viable roles, most common first. */
  roles: Role[];
  /** 1–3 archetypes, primary first. */
  archetypes: Archetype[];
  damageType: 'AD' | 'AP' | 'MIXED';
  /** Effective threat range in lane/fights. MELEE <250, SHORT ≤500, MEDIUM ≤600 or mid-range spells, LONG = outranges most. */
  range: 'MELEE' | 'SHORT' | 'MEDIUM' | 'LONG';
  /** Relative strength per game phase, 1 (weak) – 5 (dominant). */
  power: { early: number; mid: number; late: number };
  /** 0 (none) – 3 (defining) for each trait. */
  traits: Record<TraitKey, number>;
  /** Named power spikes, e.g. "Level 2 (Q+E)", "Level 6", "First item". */
  spikes: string[];
  /** One-sentence identity: what this champion wants to do. */
  playstyle: string;
  /** 2–4 short phrases. */
  strengths: string[];
  /** 2–4 short phrases. */
  weaknesses: string[];
  laning: {
    /** What the champion wants out of lane (e.g. "bully and freeze", "survive to 6"). */
    goal: string;
    /** How it trades, in one or two sentences. */
    tradePattern: string;
  };
  /** 1–3 abilities an opponent must play around. */
  keyAbilities: Array<{ slot: 'P' | 'Q' | 'W' | 'E' | 'R'; name: string; why: string }>;
  /** How to play AS this champion (2–4 actionable tips). */
  tips: string[];
  /** How to play AGAINST this champion (2–4 actionable tips, written to the opponent as "you"). */
  counterTips: string[];
  /** Job in teamfights, one sentence. */
  teamfight: string;
  /** What beats this champion (2–5 tags). */
  vulnerableTo: CounterTag[];
  /** Patch the profile was last reviewed on, e.g. "16.23". */
  reviewedPatch: string;
  /** True when generated from static data rather than hand-authored. */
  generated?: boolean;
}

// ───────────────────────────── Games ─────────────────────────────

/** Source-agnostic record of one finished game. Adapters (Riot match-v5, LCU, demo) all produce this. */
export interface GameRecord {
  /** Riot match id, "<PLATFORM>_<gameId>" e.g. "NA1_5123456789" (the LCU adapter builds the same id), or "DEMO_<n>". */
  id: string;
  source: 'riot' | 'lcu' | 'demo';
  /** Major.minor, e.g. "16.23". */
  patch: string;
  queueId: number;
  /** Epoch ms. */
  startedAt: number;
  durationSec: number;
  /** True for remakes / games under 5 minutes; debriefs skip these. */
  remake: boolean;
  participants: ParticipantRecord[];
  teams: TeamRecord[];
  timeline?: TimelineRecord;
}

export interface ParticipantRecord {
  /** 1–10. */
  participantId: number;
  puuid: string;
  /** Display name (Riot ID game name). May be empty for anonymised sources. */
  name: string;
  teamId: TeamId;
  championId: number;
  /** Data Dragon id. */
  championName: string;
  role: Role | null;
  win: boolean;
  kills: number;
  deaths: number;
  assists: number;
  level: number;
  /** Lane minions + jungle monsters. */
  cs: number;
  laneCs: number;
  jungleCs: number;
  gold: number;
  damageToChampions: number;
  damageTaken: number;
  damageToObjectives: number;
  damageToTurrets: number;
  visionScore: number;
  wardsPlaced: number;
  wardsKilled: number;
  controlWardsBought: number;
  timeDeadSec: number;
  /** Seconds of crowd control applied to enemies. */
  ccTimeSec: number;
  healShieldOnAllies: number;
  items: number[];
  summonerSpells: number[];
  keystone: number | null;
  firstBlood: boolean;
  turretTakedowns: number;
  /** Optional extras (Riot "challenges"); null when the source lacks them. */
  soloKills: number | null;
  turretPlates: number | null;
  csAt10: number | null;
  enemyJungleCs: number | null;
  largestMultiKill: number;
}

export interface TeamRecord {
  teamId: TeamId;
  win: boolean;
  kills: number;
  towers: number;
  inhibitors: number;
  dragons: number;
  barons: number;
  heralds: number;
  grubs: number;
  bans: number[];
}

export interface TimelineRecord {
  /** One frame per minute (index = minute). */
  frames: TimelineFrame[];
  events: TimelineEvent[];
}

export interface TimelineFrame {
  /** ms since game start. */
  t: number;
  /** Keyed by participantId. */
  p: Record<number, { gold: number; currentGold: number; xp: number; level: number; cs: number; jungleCs: number; x: number; y: number }>;
}

export type ObjectiveKind = 'DRAGON' | 'ELDER' | 'BARON' | 'HERALD' | 'GRUBS' | 'ATAKHAN';
export type MapLane = 'TOP' | 'MID' | 'BOT';

export type TimelineEvent =
  | { type: 'KILL'; t: number; killerId: number; victimId: number; assistIds: number[]; x: number; y: number; bounty: number; shutdown: number }
  | { type: 'OBJECTIVE'; t: number; teamId: TeamId; killerId: number; assistIds: number[]; kind: ObjectiveKind; subType?: string }
  /** teamId is the team that LOST the building. */
  | { type: 'BUILDING'; t: number; teamId: TeamId; killerId: number; assistIds: number[]; kind: 'TOWER' | 'INHIBITOR'; lane: MapLane; tier?: 'OUTER' | 'INNER' | 'BASE' | 'NEXUS' }
  | { type: 'PLATE'; t: number; teamId: TeamId; killerId: number; lane: MapLane }
  | { type: 'WARD_PLACED'; t: number; creatorId: number; wardType: string }
  | { type: 'WARD_KILL'; t: number; killerId: number; wardType: string }
  | { type: 'ITEM'; t: number; participantId: number; itemId: number; action: 'BUY' | 'SELL' | 'UNDO' }
  | { type: 'LEVEL'; t: number; participantId: number; level: number };

/** Light row for match lists. */
export interface GameSummary {
  id: string;
  source: GameRecord['source'];
  patch: string;
  queueId: number;
  queueName: string;
  startedAt: number;
  durationSec: number;
  remake: boolean;
  championId: number;
  championName: string;
  role: Role | null;
  win: boolean;
  kills: number;
  deaths: number;
  assists: number;
  cs: number;
  opponentChampionId: number | null;
  score: number | null;
  grade: Grade | null;
  headline: string | null;
}

// ───────────────────────────── Debrief ─────────────────────────────

export const CATEGORY_IDS = ['laning', 'farming', 'fighting', 'survival', 'vision', 'objectives'] as const;
export type CategoryId = (typeof CATEGORY_IDS)[number];

export interface Insight {
  /** Stable rule id, e.g. "early_deaths". Used to detect recurring patterns across games. */
  id: string;
  category: CategoryId;
  /** 1 = minor, 2 = notable, 3 = game-deciding. */
  impact: 1 | 2 | 3;
  title: string;
  /** Evidence with concrete numbers / timestamps. */
  detail: string;
  /** What to do next game. Empty for strengths. */
  tip: string;
  /** Optional practice drill. */
  drill?: string;
  /** Timestamps (ms) of related moments. */
  at?: number[];
}

export interface KeyMoment {
  t: number;
  kind: 'KILL' | 'DEATH' | 'ASSIST' | 'OBJECTIVE' | 'TOWER' | 'SWING' | 'ITEM' | 'LANE';
  tone: 'good' | 'bad' | 'neutral';
  title: string;
  detail?: string;
}

export interface CategoryScore {
  id: CategoryId;
  /** Display name. "farming" reads "Income" for a support, who is judged on gold rather than CS. */
  label: string;
  /** 0–100. */
  score: number;
  grade: Grade;
  note: string;
}

export interface StatLine {
  id: string;
  label: string;
  you: number;
  opponent: number | null;
  benchmark: number | null;
  /** 's' is a duration in seconds; 'time' is a game clock in seconds, shown as m:ss. */
  unit: '' | '%' | '/min' | 's' | 'time';
  higherIsBetter: boolean;
  verdict: 'good' | 'ok' | 'bad';
}

export interface Debrief {
  gameId: string;
  engineVersion: number;
  subject: {
    participantId: number; championId: number; championName: string; role: Role | null; win: boolean;
    kills: number; deaths: number; assists: number; cs: number; durationSec: number;
  };
  opponent: { participantId: number; championId: number; championName: string } | null;
  /** Short verdict, e.g. "Won lane, lost the map". */
  headline: string;
  /** 2–3 plain sentences. */
  summary: string;
  overall: { score: number; grade: Grade };
  categories: CategoryScore[];
  wentWell: Insight[];
  toImprove: Insight[];
  /** The single most valuable thing to work on next game. */
  focus: Insight | null;
  moments: KeyMoment[];
  charts: {
    /** Per minute. team = your team gold − enemy team gold; lane = you − lane opponent (null if no opponent). */
    goldDiff: Array<{ min: number; team: number; lane: number | null }>;
    /** Your CS per minute mark, alongside the lane opponent's. */
    cs: Array<{ min: number; you: number; opponent: number | null }>;
  };
  stats: StatLine[];
  goalResults: GoalResult[];
  dataQuality: { hasTimeline: boolean; source: GameRecord['source']; notes: string[] };
}

// ───────────────────────────── Goals & trends ─────────────────────────────

export const GOAL_METRICS = [
  'csAt10', 'csPerMin', 'deaths', 'deathsBefore15', 'visionPerMin', 'controlWards', 'killParticipation', 'soloDeaths',
] as const;
export type GoalMetric = (typeof GOAL_METRICS)[number];

export interface Goal {
  id: string;
  metric: GoalMetric;
  comparator: 'gte' | 'lte';
  target: number;
  label: string;
  createdAt: number;
  active: boolean;
}

export interface GoalResult {
  goalId: string;
  label: string;
  metric: GoalMetric;
  value: number | null;
  target: number;
  comparator: 'gte' | 'lte';
  met: boolean | null;
}

export interface TrendsReport {
  games: number;
  wins: number;
  avgScore: number;
  series: Array<{
    gameId: string; startedAt: number; win: boolean; championId: number; role: Role | null; score: number;
    categories: Record<CategoryId, number>;
    csAt10: number | null; csPerMin: number; deaths: number; deathsBefore15: number | null;
    visionPerMin: number; killParticipation: number;
  }>;
  byChampion: Array<{ championId: number; games: number; wins: number; avgScore: number; kda: number; csPerMin: number }>;
  byRole: Array<{ role: Role; games: number; wins: number; avgScore: number }>;
  categoryAverages: Record<CategoryId, number>;
  /** Weaknesses that keep showing up, most frequent first. */
  recurring: Array<{ insightId: string; category: CategoryId; title: string; tip: string; count: number; share: number; trend: 'improving' | 'worsening' | 'flat' }>;
  /** Strengths that keep showing up. */
  strengths: Array<{ insightId: string; category: CategoryId; title: string; count: number; share: number }>;
  suggestedGoals: Array<Omit<Goal, 'id' | 'createdAt' | 'active'> & { reason: string }>;
}

// ───────────────────────────── Meta ─────────────────────────────

export interface ChampionRoleStat {
  championId: number;
  role: Role;
  games: number;
  wins: number;
  /** Share of sampled games in this role where the champion was picked (0–1). */
  pickRate: number;
  /** Share of sampled games where the champion was banned (0–1). */
  banRate: number;
  /** Win rate shrunk toward 50% by sample size (0–1). */
  winRate: number;
  tier: Grade;
}

export interface MatchupStat {
  championId: number;
  opponentId: number;
  role: Role;
  games: number;
  wins: number;
  /** Shrunk win rate for championId (0–1). */
  winRate: number;
}

export interface BuildStat {
  championId: number;
  role: Role;
  games: number;
  /** Most common completed items, most popular first. */
  items: Array<{ itemId: number; pickRate: number; winRate: number }>;
  keystones: Array<{ perkId: number; pickRate: number; winRate: number }>;
  summonerSpells: Array<{ spells: number[]; pickRate: number }>;
}

/** Two champions on the same team in a lane pairing (bot + support, or jungle + a laner). */
export interface DuoStat {
  championId: number;
  role: Role;
  partnerId: number;
  partnerRole: Role;
  games: number;
  wins: number;
  /** Shrunk win rate of the pair (0–1). */
  winRate: number;
}

export const BENCHMARK_METRICS = [
  'csAt10', 'csPerMin', 'goldPerMin', 'damagePerMin', 'damageShare', 'killParticipation',
  'deaths', 'visionPerMin', 'controlWards', 'wardsKilled',
] as const;
export type BenchmarkMetric = (typeof BENCHMARK_METRICS)[number];

export interface RoleBenchmarks {
  role: Role;
  /** Number of sampled players behind the numbers; 0 = built-in defaults. */
  sample: number;
  metrics: Record<BenchmarkMetric, { mean: number; sd: number }>;
}

export interface MetaSnapshot {
  patch: string | null;
  /** Matches sampled on this patch. */
  matches: number;
  updatedAt: number | null;
  crawling: boolean;
  /** Human description of where the sample comes from. */
  scope: string;
}

/** Read-side interface the draft/debrief engines depend on. */
export interface MetaProvider {
  snapshot(): MetaSnapshot;
  championStats(role: Role): ChampionRoleStat[];
  championStat(championId: number, role: Role): ChampionRoleStat | null;
  matchup(championId: number, opponentId: number, role: Role): MatchupStat | null;
  /** Every sampled lane opponent of a champion in a role: how many bad matchups a blind pick risks. */
  matchups(championId: number, role: Role): MatchupStat[];
  /** How a champion does next to a given partner (bot + support, jungle + laner). Null when never sampled. */
  duo(championId: number, role: Role, partnerId: number, partnerRole: Role): DuoStat | null;
  build(championId: number, role: Role): BuildStat | null;
  benchmarks(role: Role): RoleBenchmarks | null;
}

// ───────────────────────────── Draft ─────────────────────────────

export type ClientPhase =
  | 'DISCONNECTED' | 'NONE' | 'LOBBY' | 'MATCHMAKING' | 'READY_CHECK' | 'CHAMP_SELECT'
  | 'GAME_START' | 'IN_PROGRESS' | 'WAITING_FOR_STATS' | 'END_OF_GAME' | 'OTHER';

export interface DraftSlot {
  cellId: number;
  /** Locked or currently shown champion (0 = none). */
  championId: number;
  /** Declared pick intent / hover (0 = none). */
  intentId: number;
  role: Role | null;
  isMe: boolean;
  locked: boolean;
}

export interface DraftState {
  source: 'lcu' | 'manual';
  queueId: number | null;
  ranked: boolean;
  myRole: Role | null;
  allies: DraftSlot[];
  enemies: DraftSlot[];
  bans: { ally: number[]; enemy: number[] };
  /** What the local player is doing right now. */
  myAction: 'WAITING' | 'BANNING' | 'PICKING' | 'DONE';
  timer: { phase: string; remainingMs: number } | null;
}

/** Local player identity as reported by the League client or settings. */
export interface PlayerIdentity {
  puuid: string;
  gameName: string;
  tagLine: string;
  /** Platform id, lower case: "na1", "euw1", … */
  platform: string;
  profileIconId: number | null;
  level: number | null;
}

export interface ClientStatus {
  connected: boolean;
  phase: ClientPhase;
  player: PlayerIdentity | null;
}

// ───────────────────────────── Draft advice ─────────────────────────────

/** How well the player knows a champion (from their own games and mastery). */
export interface PlayerChampionStat {
  championId: number;
  games: number;
  wins: number;
  masteryPoints: number;
  /** Average debrief score on this champion, when known. */
  avgScore: number | null;
  /** Recent games on this champion split by the role it was played in. */
  roleGames?: Partial<Record<Role, number>>;
}

export type Tone = 'good' | 'warn' | 'neutral';
export type PickTag = 'COMFORT' | 'COUNTER' | 'META' | 'SAFE_BLIND' | 'TEAM_FIT' | 'SYNERGY';

export interface PickSuggestion {
  championId: number;
  /** 0–100 overall fit for this draft. */
  score: number;
  tags: PickTag[];
  /** One line saying why this pick is on the list. */
  headline: string;
  reasons: Array<{ tone: Tone; text: string }>;
  /** Component scores, each −1…1 (null = no information). */
  parts: { comfort: number; meta: number | null; matchup: number | null; team: number; blind: number; synergy: number | null };
  /** Sampled win rate in this role (0–1), when the meta sample has it. */
  winRate: number | null;
  sampleGames: number;
  personal: { games: number; wins: number } | null;
}

export interface BanSuggestion {
  championId: number;
  score: number;
  reason: string;
}

export interface CompSide {
  /** Share of the team's damage profile, 0–1 each (sums to 1). */
  damage: { ad: number; ap: number };
  /** 0–3 team-level ratings. */
  frontline: number;
  engage: number;
  peel: number;
  waveclear: number;
  /** Average power per phase, 1–5. */
  power: { early: number; mid: number; late: number };
  /** e.g. "Dive", "Poke", "Pick", "Front to back", "Split push", "Skirmish". */
  identity: string;
  count: number;
}

export interface CompReport {
  ally: CompSide;
  enemy: CompSide;
  notes: Array<{ tone: Tone; text: string }>;
  /** How your team wins this game, one or two sentences. Empty until both teams have 3+ picks. */
  winCondition: string;
}

export interface MatchupBrief {
  championId: number;
  opponentId: number | null;
  role: Role;
  verdict: {
    label: 'Favoured' | 'Slightly favoured' | 'Even' | 'Slightly tough' | 'Tough' | 'Unknown';
    /** −100 (hard counter against you) … 100. */
    score: number;
    basis: 'data+knowledge' | 'knowledge' | 'none';
    winRate: number | null;
    games: number;
  };
  /** 2–3 sentence overview of the lane. */
  gist: string;
  phases: Array<{ label: string; edge: 'you' | 'them' | 'even'; text: string }>;
  yourTrade: string;
  theirTrade: string;
  /** Enemy abilities to play around. */
  respect: Array<{ championId: number; slot: string; name: string; icon: string; cooldown: string; text: string }>;
  /** How to play against the lane opponent. */
  doThis: string[];
  /** How to play your own champion well. */
  asYou: string[];
  avoid: string[];
  /** One line per other enemy champion. */
  threats: Array<{ championId: number; role: Role | null; text: string }>;
  build: {
    keystones: Array<{ perkId: number; pickRate: number; winRate: number }>;
    items: Array<{ itemId: number; pickRate: number; winRate: number }>;
    summonerSpells: number[] | null;
    sample: number;
    notes: Array<{ tone: Tone; text: string }>;
  };
  teamfight: string;
  /** Three things to keep in mind, for the loading screen. */
  remember: string[];
  /** Caveats: generated profile, champion changed since review, thin data. */
  caveats: string[];
}

/** One champion put forward for a reason: a blind pick, an answer to an enemy, or a partner for an ally. */
export interface DraftIdea {
  championId: number;
  /** A few words, e.g. "Few bad matchups", "Kill lane". */
  label: string;
  reason: string;
  tone: Tone;
  /** The champions the idea is about: the enemies it answers or the allies it pairs with. */
  with: number[];
  /** True when it is a champion you already play in this role. */
  yours: boolean;
}

/**
 * Where you stand in the draft and what that calls for: picking blind, answering a shown opponent, or pairing
 * with your lane partner and team. Always several options, each with its reason.
 */
export interface DraftGuide {
  /** BLIND: your lane opponent is unknown. COUNTER: they are showing. LAST_PICK: their whole team is. LOCKED: you have picked. */
  situation: 'BLIND' | 'COUNTER' | 'LAST_PICK' | 'LOCKED';
  headline: string;
  text: string;
  /** Hard-to-punish picks for your role (filled while your lane opponent is unknown). */
  blind: DraftIdea[];
  /** Champions you play that are easy to answer, so better kept for a later pick. */
  risky: DraftIdea[];
  /** Answers to the lane opponent(s) already shown. */
  counters: DraftIdea[];
  /** Picks that pair well with your lane partner, your jungler or the rest of your team. */
  synergies: DraftIdea[];
  /** How the champion you are hovering or have locked fits this draft. */
  fit: Array<{ tone: Tone; text: string }>;
}

export interface DraftAdvice {
  state: DraftState;
  stage: 'BAN' | 'PICK' | 'LOCKED';
  role: Role | null;
  /** Champion the engine believes you will lane against (0 = not shown yet). */
  enemyLanerId: number;
  /** Enemy champions with inferred roles. */
  enemyRoles: Array<{ championId: number; role: Role }>;
  picks: PickSuggestion[];
  bans: BanSuggestion[];
  /** Blind picks, counters and synergies for this point in the draft. Missing in plans saved by older versions. */
  guide?: DraftGuide | null;
  comp: CompReport;
  /** Briefing for your locked or hovered champion. */
  brief: MatchupBrief | null;
  notes: string[];
  meta: MetaSnapshot;
}
