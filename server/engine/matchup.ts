import type { ChampionProfile, ChampionStatic, CompSide, CounterTag, MatchupBrief, MetaProvider, Role, Tone } from '../../shared/types.ts';
import type { StaticData } from '../static/ddragon.ts';
import { capability, exploits } from './comp.ts';

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const RANGED = (p: ChampionProfile) => p.range !== 'MELEE';

/** "You exploit them" phrasing per tag. {V} = the victim's name. */
const YOU_EXPLOIT: Record<CounterTag, string> = {
  HARD_CC: 'your crowd control shuts {V} down',
  POKE: 'you can chip {V} down before they reach you',
  BURST: '{V} is squishy enough for you to kill in one rotation',
  LONG_RANGE: 'you outrange {V} and can hit them for free',
  DIVE: '{V} has no good answer when you jump on them',
  EARLY_PRESSURE: '{V} is weak early and you can punish that',
  SUSTAINED_DPS: 'you win the long fights {V} cannot afford',
  ANTI_HEAL: 'anti-heal cuts the sustain {V} relies on',
  MOBILITY: "your mobility makes {V}'s key spells hard to land",
  TANKS: '{V} lacks the damage to get through you',
  SPLIT_PUSH: '{V} cannot match you in a side lane',
  KITING: 'you can kite {V} without letting them touch you',
  ALL_IN: 'you win the all-in against {V}',
  PERCENT_HP: "you cut through {V}'s health",
  WAVECLEAR: 'your waveclear stalls what {V} wants to do',
  ROAMS: 'you can leave lane and {V} cannot follow',
  SCALING: 'you outscale {V}',
  DISENGAGE: "you can deny {V}'s engage",
};
const THEY_EXPLOIT: Record<CounterTag, string> = {
  HARD_CC: "{V}'s crowd control locks you down",
  POKE: '{V} chips you down before you can reach them',
  BURST: '{V} can kill you in one rotation',
  LONG_RANGE: '{V} outranges you',
  DIVE: '{V} can jump on you and you have little answer',
  EARLY_PRESSURE: '{V} bullies you through your weak early levels',
  SUSTAINED_DPS: '{V} wins the long fights you cannot afford',
  ANTI_HEAL: 'anti-heal cuts the sustain you rely on',
  MOBILITY: "{V}'s mobility makes your key spells hard to land",
  TANKS: '{V} is too tanky for you to kill',
  SPLIT_PUSH: '{V} beats you in a side lane',
  KITING: '{V} kites you without letting you touch them',
  ALL_IN: '{V} wins the all-in',
  PERCENT_HP: '{V} cuts through your health',
  WAVECLEAR: "{V}'s waveclear stalls what you want to do",
  ROAMS: '{V} leaves lane and you struggle to follow',
  SCALING: '{V} outscales you',
  DISENGAGE: '{V} can deny your engage',
};
const AVOID: Record<CounterTag, string> = {
  HARD_CC: 'Do not stand where {V} can land crowd control on you. One hit is usually a lost trade or a kill.',
  POKE: 'Do not sit in poke range at low health. Reset early instead of bleeding out.',
  BURST: "Do not trade when {V}'s full combo is up and you are below about 60% health.",
  LONG_RANGE: 'Do not walk into their range for a single minion. Give it up and collect the wave at your tower.',
  DIVE: 'Do not stand far forward without your escape. {V} will jump on you.',
  EARLY_PRESSURE: 'Do not contest the first waves. Let them push to you and farm safely.',
  SUSTAINED_DPS: 'Do not take long fights. Trade in short bursts and back off.',
  ANTI_HEAL: 'Expect anti-heal by mid game, so do not rely on out-sustaining fights.',
  MOBILITY: "Do not throw your key skillshot first. Wait for {V}'s dash, then use it.",
  TANKS: 'Do not pour cooldowns into {V} in fights. Find a better target.',
  SPLIT_PUSH: 'Do not try to 1v1 {V} in a side lane later on. Clear the wave and regroup.',
  KITING: 'Do not chase {V} without your gap closer. You will be kited.',
  ALL_IN: "Do not accept the all-in at {V}'s power spike.",
  PERCENT_HP: 'Do not expect to out-tank {V}. They cut through health.',
  WAVECLEAR: 'Do not expect to out-push {V}. Play for picks instead of sieges.',
  ROAMS: 'Do not let {V} disappear unannounced. Ping, then shove the wave or follow.',
  SCALING: 'Do not play slow. {V} outscales you, so your lead has to come early.',
  DISENGAGE: 'Do not engage into their disengage. Bait it out first.',
};

const fill = (s: string, name: string) => s.replaceAll('{V}', name);
/** Counter tips about what to pick or ban are for the champion page, not for a game that is already drafted. */
const inGameTips = (tips: string[]) => { const t = tips.filter((x) => !/^(pick|ban|draft|choose)\b/i.test(x.trim())); return t.length ? t : tips; };
const cap1 = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Knowledge-only lane edge of a over b, −1…1. */
export function laneEdge(a: ChampionProfile, b: ChampionProfile, role: Role): number {
  // Supports with real engage only need one opening, so being outranged costs them far less than it costs a solo laner.
  const damp = (victim: ChampionProfile) => (role === 'UTILITY' && victim.traits.engage >= 2 ? 0.5 : 1);
  const mine = exploits(a, b, damp(b)).score;
  const theirs = exploits(b, a, damp(a)).score;
  let edge = (mine - theirs) * 1.5;
  if (role !== 'JUNGLE') {
    edge += 0.07 * (a.power.early - b.power.early);
    if (RANGED(a) && !RANGED(b) && role !== 'UTILITY') edge += 0.06;
    if (!RANGED(a) && RANGED(b) && role !== 'UTILITY') edge -= 0.06;
  } else {
    edge += 0.04 * (a.power.early - b.power.early);
  }
  return clamp(edge, -1, 1);
}

export interface Verdict { label: MatchupBrief['verdict']['label']; score: number; basis: MatchupBrief['verdict']['basis']; winRate: number | null; games: number; raw: number }

/** Blend champion knowledge with sampled matchup results, weighting data by how much of it there is. */
export function matchupVerdict(a: ChampionProfile, b: ChampionProfile, aKey: number, bKey: number, role: Role, meta: MetaProvider): Verdict {
  const knowledge = laneEdge(a, b, role);
  const stat = meta.matchup(aKey, bKey, role);
  const usable = stat && stat.games >= 10;
  if ((a.generated || b.generated) && !usable) return { label: 'Unknown', score: 0, basis: 'none', winRate: null, games: 0, raw: 0 };
  let raw = knowledge;
  if (usable) {
    const fromData = clamp((stat.winRate - 0.5) / 0.07, -1, 1);
    const w = stat.games / (stat.games + 40);
    raw = (1 - w) * knowledge + w * fromData;
  }
  const label = raw >= 0.35 ? 'Favoured' : raw >= 0.12 ? 'Slightly favoured' : raw > -0.12 ? 'Even' : raw > -0.35 ? 'Slightly tough' : 'Tough';
  return { label, score: Math.round(raw * 100), basis: usable ? 'data+knowledge' : 'knowledge', winRate: usable ? stat.winRate : null, games: stat?.games ?? 0, raw };
}

function cooldownText(champ: ChampionStatic | undefined, slot: string): string {
  const cd = champ?.spells.find((s) => s.slot === slot)?.cooldown ?? [];
  if (!cd.length || cd.every((c) => c === 0)) return '';
  const first = cd[0]; const last = cd[cd.length - 1];
  return first === last ? `${first}s` : `${first}s at rank 1, ${last}s maxed`;
}

function abilityIcon(champ: ChampionStatic | undefined, slot: string): string {
  if (!champ) return '';
  return slot === 'P' ? champ.passive.icon : champ.spells.find((s) => s.slot === slot)?.icon ?? '';
}

export interface BriefInput {
  me: ChampionStatic;
  myProfile: ChampionProfile;
  role: Role;
  /** Direct lane opponent (same role), if shown. */
  opponent: { champ: ChampionStatic; profile: ChampionProfile } | null;
  /** Other enemy champions with inferred roles. */
  enemies: Array<{ champ: ChampionStatic; profile: ChampionProfile; role: Role | null }>;
  allies: ChampionProfile[];
  enemyComp: CompSide;
  winCondition: string;
  meta: MetaProvider;
  data: StaticData;
}

export function buildBrief(input: BriefInput): MatchupBrief {
  const { me, myProfile: a, role, opponent, enemies, meta, data } = input;
  const caveats: string[] = [];
  if (a.generated) caveats.push(`${me.name} has no hand-written profile yet, so advice for your own champion is generic.`);
  const stale = (p: ChampionProfile, name: string) => {
    const [maj, min] = p.reviewedPatch.split('.').map(Number);
    const [cMaj, cMin] = data.patch.split('.').map(Number);
    if (!p.generated && (cMaj > maj || cMin - min >= 6)) caveats.push(`${name}'s profile was last reviewed on patch ${p.reviewedPatch}; check recent changes.`);
  };
  stale(a, me.name);

  const build = meta.build(me.key, role);
  const buildNotes: Array<{ tone: Tone; text: string }> = [];
  const everyone = [...(opponent ? [opponent] : []), ...enemies];
  const names = (list: typeof everyone) => list.map((e) => e.champ.name).join(', ');
  const healers = everyone.filter((e) => e.profile.traits.sustain >= 2 || e.profile.vulnerableTo.includes('ANTI_HEAL'));
  if (healers.length >= 2 || healers.some((e) => e.profile.traits.sustain === 3)) buildNotes.push({ tone: 'warn', text: `Heavy healing on their side (${names(healers)}): buy anti-heal by your second item.` });
  if (input.enemyComp.count >= 3 && input.enemyComp.damage.ap >= 0.72) buildNotes.push({ tone: 'neutral', text: 'They deal mostly magic damage. Prioritise magic resist in your defensive slots.' });
  if (input.enemyComp.count >= 3 && input.enemyComp.damage.ad >= 0.78) buildNotes.push({ tone: 'neutral', text: 'They deal mostly physical damage. Armor is very efficient this game.' });
  const ccHeavy = everyone.filter((e) => e.profile.traits.hardCC >= 2);
  if (ccHeavy.length >= 3) buildNotes.push({ tone: 'warn', text: `A lot of crowd control (${names(ccHeavy)}): tenacity or a cleanse effect is worth a slot.` });
  const tanks = everyone.filter((e) => e.profile.traits.tankiness >= 2);
  if (tanks.length >= 2 && (a.traits.dps >= 2 || a.traits.burst >= 2)) buildNotes.push({ tone: 'neutral', text: `Tanky targets (${names(tanks)}): plan penetration or percent-health damage earlier than usual.` });
  const divers = everyone.filter((e) => capability('DIVE', e.profile) >= 0.6);
  if (divers.length >= 2 && a.traits.tankiness === 0) buildNotes.push({ tone: 'warn', text: `${names(divers)} will dive you. Consider a defensive item by your third slot and stand near your peel.` });

  const threats = enemies.map((e) => ({ championId: e.champ.key, role: e.role, text: inGameTips(e.profile.counterTips)[0] ?? e.profile.playstyle }));
  const base = {
    championId: me.key,
    role,
    yourTrade: a.laning.tradePattern,
    asYou: a.tips.slice(0, 3),
    threats,
    build: {
      keystones: build?.keystones.slice(0, 2) ?? [],
      items: build?.items.slice(0, 6) ?? [],
      summonerSpells: build?.summonerSpells[0]?.spells ?? null,
      sample: build?.games ?? 0,
      notes: buildNotes,
    },
    teamfight: a.teamfight,
  };

  if (!opponent) {
    return {
      ...base,
      opponentId: null,
      verdict: { label: 'Unknown', score: 0, basis: 'none', winRate: null, games: 0 },
      gist: `Your lane opponent has not been shown yet. ${a.playstyle}`,
      phases: [
        { label: 'Early', edge: a.power.early >= 4 ? 'you' : a.power.early <= 2 ? 'them' : 'even', text: a.power.early >= 4 ? `${me.name} is strong early. ${a.laning.goal}` : a.power.early <= 2 ? `${me.name} is weak early. ${a.laning.goal}` : a.laning.goal },
        { label: 'Mid game', edge: 'even', text: `Your spikes: ${a.spikes.join(', ')}.` },
        { label: 'Late game', edge: a.power.late >= 4 ? 'you' : a.power.late <= 2 ? 'them' : 'even', text: a.power.late >= 4 ? 'You scale well: an even game favours you later.' : a.power.late <= 2 ? 'You fall off late: use your early and mid game to build a lead.' : a.teamfight },
      ],
      theirTrade: '',
      respect: [],
      doThis: [],
      avoid: [],
      remember: [a.tips[0], `Spikes: ${a.spikes.join(', ')}`, input.winCondition || a.teamfight].filter(Boolean),
      caveats,
    };
  }

  const b = opponent.profile;
  const B = opponent.champ.name;
  if (b.generated) caveats.push(`${B} has no hand-written profile yet, so the matchup read is rough.`);
  stale(b, B);
  const v = matchupVerdict(a, b, me.key, opponent.champ.key, role, meta);
  if (v.basis === 'knowledge') caveats.push('No sampled results for this exact matchup yet; the verdict is from champion knowledge only.');

  const mine = exploits(a, b).tags.filter((t) => t.cap >= 0.5 && t.tag !== 'ANTI_HEAL');
  const theirs = exploits(b, a).tags.filter((t) => t.cap >= 0.5 && t.tag !== 'ANTI_HEAL');
  const jungle = role === 'JUNGLE';

  // Gist
  const opener = v.label === 'Favoured' ? `A good matchup for ${me.name}.`
    : v.label === 'Slightly favoured' ? `Slightly in ${me.name}'s favour.`
    : v.label === 'Even' ? 'An even matchup that comes down to who plays it better.'
    : v.label === 'Slightly tough' ? `A slightly uphill matchup for ${me.name}.`
    : v.label === 'Tough' ? `A hard matchup for ${me.name}: the goal is to lose as little as possible ${jungle ? 'early' : 'in lane'}.`
    : 'Not enough is known about this matchup yet.';
  const reasons: string[] = [];
  if (mine[0]) reasons.push(cap1(fill(YOU_EXPLOIT[mine[0].tag], B)));
  if (theirs[0]) reasons.push(`${mine[0] ? 'but ' : ''}${mine[0] ? fill(THEY_EXPLOIT[theirs[0].tag], B) : cap1(fill(THEY_EXPLOIT[theirs[0].tag], B))}`);
  const why = reasons.length ? `${reasons.join(', ')}.` : '';
  const data$ = v.winRate != null ? ` Sampled games agree: ${(v.winRate * 100).toFixed(0)}% for ${me.name} over ${v.games} games.` : '';
  const gist = `${opener} ${why}${data$} What ${B} wants: ${b.playstyle.charAt(0).toLowerCase()}${b.playstyle.slice(1)}`.replace(/\s+/g, ' ').trim();

  // Phases
  const edgeOf = (d: number): 'you' | 'them' | 'even' => (d >= 1 ? 'you' : d <= -1 ? 'them' : 'even');
  const rangeAdj = jungle ? 0 : RANGED(a) && !RANGED(b) ? 0.5 : !RANGED(a) && RANGED(b) ? -0.5 : 0;
  const early = edgeOf(a.power.early - b.power.early + rangeAdj);
  const mid = edgeOf(a.power.mid - b.power.mid);
  const late = edgeOf(a.power.late - b.power.late);
  const earlyText = jungle
    ? early === 'you' ? `You win early skirmishes against ${B}. Contest river and look to invade when your lanes have priority.`
      : early === 'them' ? `${B} is stronger in the early game. Track where they start, avoid 1v1s in the river and trade objectives across the map.`
      : `Even early. Whoever gets lane priority near the fight wins it, so path toward your stronger lanes.`
    : early === 'you' ? `You are stronger in the first levels. ${a.laning.goal}`
      : early === 'them' ? `${B} is stronger early (${b.spikes[0]}). Give up minions rather than health until your own spike: ${a.spikes[0]}.`
      : `Even in the first levels, so it comes down to trading around cooldowns${b.keyAbilities[0] ? `. Watch for ${b.keyAbilities[0].name} and trade when it is down.` : ' and wave position.'}`;
  const lead = a.traits.roam >= 2 ? 'use your roams to get other lanes ahead' : a.traits.splitpush >= 2 ? 'pressure a side lane so they cannot group for free' : 'play for early objectives with your jungler';
  const midText = mid === 'you' ? `Your mid game is stronger than ${B}'s. Look for ${a.traits.roam >= 2 ? 'roams and skirmishes' : 'fights around objectives'} once you hit ${a.spikes[a.spikes.length - 1]}.`
    : mid === 'them' ? `${B} spikes harder in the mid game. Avoid isolated fights against them and take objectives with your team instead.`
    : `Mid game is even. ${a.spikes.length > 1 ? `Time fights for your spike (${a.spikes[a.spikes.length - 1]}).` : 'Fight when your key cooldowns are up and theirs are not.'}`;
  const lateText = late === 'you' ? `You outscale ${B}. An even game at 25 minutes favours you, so do not force risky plays.`
    : late === 'them' ? `${B} outscales you. Build your lead before the late game: ${lead}.`
    : 'Neither of you outscales the other, so the late game comes down to teamfight execution.';

  // Abilities to respect: the opponent's, plus the other bot-lane enemy's main one.
  const respect: MatchupBrief['respect'] = b.keyAbilities.map((k) => ({
    championId: opponent.champ.key, slot: k.slot, name: k.name, icon: abilityIcon(opponent.champ, k.slot), cooldown: cooldownText(opponent.champ, k.slot), text: k.why,
  }));
  const partnerRole: Role | null = role === 'BOTTOM' ? 'UTILITY' : role === 'UTILITY' ? 'BOTTOM' : null;
  const partner = partnerRole ? enemies.find((e) => e.role === partnerRole) : enemies.find((e) => e.role === 'JUNGLE' && !jungle);
  if (partner?.profile.keyAbilities[0]) {
    const k = partner.profile.keyAbilities[0];
    respect.push({ championId: partner.champ.key, slot: k.slot, name: k.name, icon: abilityIcon(partner.champ, k.slot), cooldown: cooldownText(partner.champ, k.slot), text: k.why });
  }

  const avoid = theirs.slice(0, 3).map((t) => fill(AVOID[t.tag], B));
  if (!avoid.length && b.power.early > a.power.early) avoid.push(fill(AVOID.EARLY_PRESSURE, B));

  const key = b.keyAbilities[0];
  const keyCd = key ? cooldownText(opponent.champ, key.slot) : '';
  const tipsVs = inGameTips(b.counterTips);
  const window = early === 'them' && (mid === 'you' || late === 'you') ? `Survive early. Your game starts at ${a.spikes[a.spikes.length - 1]}.`
    : early === 'you' && late !== 'you' ? `Your window is early. Build a lead before ${B} catches up.`
    : late === 'them' ? `${B} outscales you, so play to get ahead before the late game.`
    : late === 'you' ? 'You outscale. Do not gamble a lead away; an even game is fine.'
    : a.tips[0];
  const remember = [
    tipsVs[0],
    key ? `Track ${B}'s ${key.name} (${key.slot})${keyCd ? `, ${keyCd.split(',')[0]} cooldown` : ''}. Trade when it is down.` : '',
    window,
  ].filter(Boolean);

  return {
    ...base,
    opponentId: opponent.champ.key,
    verdict: { label: v.label, score: v.score, basis: v.basis, winRate: v.winRate, games: v.games },
    gist,
    phases: [
      { label: jungle ? 'First clears' : 'Levels 1 to 5', edge: early, text: earlyText },
      { label: 'Mid game', edge: mid, text: midText },
      { label: 'Late game', edge: late, text: lateText },
    ],
    theirTrade: b.laning.tradePattern,
    respect,
    doThis: tipsVs.slice(0, 4),
    avoid,
    remember,
    caveats,
  };
}

/** Short reason phrases for pick suggestions. */
export function edgeReason(a: ChampionProfile, b: ChampionProfile, bName: string): { good: string | null; bad: string | null } {
  const mine = exploits(a, b).tags.find((t) => t.cap >= 0.5 && t.tag !== 'ANTI_HEAL');
  const theirs = exploits(b, a).tags.find((t) => t.cap >= 0.5 && t.tag !== 'ANTI_HEAL');
  return { good: mine ? fill(YOU_EXPLOIT[mine.tag], bName) : null, bad: theirs ? fill(THEY_EXPLOIT[theirs.tag], bName) : null };
}
