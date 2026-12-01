import { ROLE_LABEL } from '../../shared/types.ts';
import type {
  BanSuggestion, ChampionProfile, ChampionStatic, DraftAdvice, DraftGuide, DraftIdea, DraftState, MatchupStat, MetaProvider,
  PickSuggestion, PickTag, PlayerChampionStat, Role, Tone,
} from '../../shared/types.ts';
import type { StaticData } from '../static/ddragon.ts';
import { profileFor } from '../knowledge/index.ts';
import { assignRoles, rolePrior, viableFromPrior } from '../static/roles.ts';
import { analyzeComp, analyzeSide, exploits } from './comp.ts';
import { buildBrief, edgeReason, laneEdge, matchupVerdict, type Verdict } from './matchup.ts';
import { teamSynergy, type Member, type SynergyRead } from './synergy.ts';

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const RANGE_RANK = { MELEE: 0, SHORT: 1, MEDIUM: 2, LONG: 3 } as const;
const pct = (v: number, digits = 0) => `${(v * 100).toFixed(digits)}%`;

export interface DraftContext {
  data: StaticData;
  meta: MetaProvider;
  /** The player's own champion history (comfort). */
  player: PlayerChampionStat[];
  /** Champions the player keeps losing lane/games against. */
  nemesis: Array<{ championId: number; games: number; wins: number }>;
}

/** 0–1: how well the player knows this champion. */
export function comfort(stat: PlayerChampionStat | undefined): number {
  if (!stat) return 0;
  let c = 0.8 * (1 - Math.exp(-stat.games / 5)) + 0.3 * Math.min(1, Math.log10(1 + stat.masteryPoints) / 5.3);
  if (stat.games >= 5) c += clamp(((stat.wins + 1) / (stat.games + 2) - 0.5) * 0.6, -0.15, 0.15);
  return clamp(c, 0, 1);
}

/**
 * Comfort on a champion for one role. Games on it in another role only count for part: twelve support
 * games on a champion do not make it a comfortable mid pick.
 */
export function comfortIn(stat: PlayerChampionStat | undefined, role: Role): number {
  const base = comfort(stat);
  if (!stat?.roleGames || !stat.games) return base;
  const here = (stat.roleGames[role] ?? 0) / stat.games;
  return base * (0.45 + 0.55 * here);
}

/**
 * −1…1: how hard the champion is to punish when picked before the opponent shows. A laner is safe when it can
 * farm from range, clear the wave and get away. A support does not farm: it is safe when it is useful next to any
 * carry and against any lane, which means peel and crowd control first, then range and durability.
 */
export function blindSafety(p: ChampionProfile, role: Role | null = null): number {
  const t = p.traits;
  const range = RANGE_RANK[p.range] / 3;
  const s = role === 'UTILITY'
    ? range * 0.25 + (t.peel / 3) * 0.25 + (t.hardCC / 3) * 0.15 + (t.tankiness / 3) * 0.15 + (t.mobility / 3) * 0.1 + (t.sustain / 3) * 0.1
    : range * 0.3 + (t.waveclear / 3) * 0.3 + (t.mobility / 3) * 0.2 + (t.sustain / 3) * 0.2;
  const weakEarly = role === 'UTILITY' && p.power.early <= 2 ? -0.15 : 0;
  return clamp(2 * s - 1 + (3 - p.vulnerableTo.length) * 0.12 + 0.25 + weakEarly, -1, 1);
}

/**
 * The same question asked of sampled games: how much of a champion's play time is spent in losing matchups.
 * Null until the champion has enough sampled lanes for the answer to mean something.
 */
export function blindSpread(list: MatchupStat[]): { score: number; badShare: number; worst: MatchupStat[] } | null {
  const usable = list.filter((m) => m.games >= 8);
  const total = usable.reduce((n, m) => n + m.games, 0);
  if (total < 60) return null;
  const bad = usable.filter((m) => m.winRate <= 0.46).sort((x, y) => x.winRate - y.winRate);
  const badShare = bad.reduce((n, m) => n + m.games, 0) / total;
  return { score: clamp(1 - badShare / 0.2, -1, 1), badShare, worst: bad };
}

/** Why a champion is hard to punish, in the words of its kit: its two strongest safety features. */
function blindWhy(p: ChampionProfile, role: Role): string {
  const t = p.traits;
  const bits: Array<[number, string]> = [];
  const add = (value: number, text: string) => { if (value >= 2) bits.push([value, text]); };
  if (role === 'UTILITY') {
    add(t.peel, 'peel for whichever carry you get');
    add(t.hardCC, 'crowd control that is useful in any lane');
  } else {
    add(t.waveclear, 'the waveclear to push a bad lane back');
  }
  add(RANGE_RANK[p.range], 'the range to stay out of trouble');
  add(t.mobility, 'an escape');
  add(t.sustain, 'sustain against poke');
  add(t.tankiness, 'the health to survive a bad trade');
  if (!bits.length) return 'Few champions are a natural answer to it.';
  const best = bits.sort((x, y) => y[0] - x[0]).slice(0, 2).map((b) => b[1]);
  return `Has ${best.join(' and ')}, so no single pick shuts it down.`;
}

const cap1 = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
const nameList = (names: string[]) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** What the engine worked out about one candidate, kept for the draft guide. */
interface Assessment {
  champ: ChampionStatic;
  profile: ChampionProfile;
  comfort: number;
  /** A regular pick for this role (or one you play there), not a fringe flex. Only these are put forward as ideas. */
  established: boolean;
  blind: number;
  spread: ReturnType<typeof blindSpread>;
  matchup: number | null;
  verdict: Verdict | null;
  /** Knowledge edge against the other enemy in the bot lane. */
  duoEdge: number | null;
  synergy: SynergyRead;
}

export function adviseDraft(state: DraftState, ctx: DraftContext): DraftAdvice {
  const { data, meta } = ctx;
  const snapshot = meta.snapshot();
  const notes: string[] = [];
  const prof = (c: ChampionStatic) => profileFor(c, data.patch);
  const champ = (key: number) => data.byKey.get(key);
  // Where each champion is played: looked up once per update, since every lookup reads the meta sample.
  const priors = new Map<number, Record<Role, number>>();
  const priorOf = (c: ChampionStatic) => {
    let p = priors.get(c.key);
    if (!p) { p = rolePrior(c.key, c.id, meta); priors.set(c.key, p); }
    return p;
  };
  const viable = (c: ChampionStatic) => viableFromPrior(priorOf(c), c.id);

  const me = state.allies.find((s) => s.isMe) ?? null;
  const role: Role | null = state.myRole ?? me?.role ?? null;
  const myKey = me ? me.championId || me.intentId : 0;
  const myChamp = myKey ? champ(myKey) : undefined;
  const stage: DraftAdvice['stage'] = state.myAction === 'BANNING' ? 'BAN' : state.myAction === 'DONE' || me?.locked ? 'LOCKED' : 'PICK';

  // Teams as profiles. Hovers count as soft information for teammates.
  const allyOthers = state.allies.filter((s) => !s.isMe).map((s) => champ(s.championId || s.intentId)).filter((c): c is ChampionStatic => !!c);
  const enemyChamps = state.enemies.map((s) => champ(s.championId)).filter((c): c is ChampionStatic => !!c);
  const enemyRoleMap = assignRoles(
    state.enemies.filter((s) => s.championId && champ(s.championId)).map((s) => ({ key: s.championId, id: champ(s.championId)!.id, fixed: s.role })),
    meta,
  );
  const enemyRoles = [...enemyRoleMap].map(([championId, r]) => ({ championId, role: r }));
  const enemyLaner = role ? enemyChamps.find((c) => enemyRoleMap.get(c.key) === role) : undefined;

  const allyProfiles = allyOthers.map(prof);
  const allyMembers: Member[] = state.allies.filter((s) => !s.isMe)
    .map((s) => ({ c: champ(s.championId || s.intentId), role: s.role }))
    .filter((x): x is { c: ChampionStatic; role: Role | null } => !!x.c)
    .map((x) => ({ champ: x.c, profile: prof(x.c), role: x.role }));
  // Bot lane is a 2v2: the other enemy in the lane matters to the pick as well.
  const duoRole: Role | null = role === 'BOTTOM' ? 'UTILITY' : role === 'UTILITY' ? 'BOTTOM' : null;
  const enemyDuo = duoRole ? enemyChamps.find((c) => enemyRoleMap.get(c.key) === duoRole) : undefined;
  const enemyProfiles = enemyChamps.map(prof);
  const comp = analyzeComp(myChamp ? [...allyProfiles, prof(myChamp)] : allyProfiles, enemyProfiles, stage !== 'LOCKED');

  if (snapshot.matches < 200) notes.push('Win rates are not synced yet, so suggestions lean on champion knowledge and your own history. Add a Riot API key in Settings to sample current-patch results.');
  if (!ctx.player.some((p) => p.games > 0 || p.masteryPoints > 0)) notes.push('No match history loaded yet, so comfort picks cannot be ranked. Open the League client or add your Riot ID in Settings.');

  const unavailable = new Set<number>([
    ...state.bans.ally, ...state.bans.enemy,
    ...state.allies.filter((s) => !s.isMe).flatMap((s) => [s.championId, s.intentId]),
    ...state.enemies.map((s) => s.championId),
  ].filter(Boolean));

  const playerBy = new Map(ctx.player.map((p) => [p.championId, p]));
  const allySide = analyzeSide(allyProfiles);

  // ── Pick suggestions ──
  let picks: PickSuggestion[] = [];
  const laner = enemyLaner ? { champ: enemyLaner, profile: prof(enemyLaner) } : null;
  const duoEnemy = enemyDuo ? { champ: enemyDuo, profile: prof(enemyDuo) } : null;
  const assessed = new Map<number, Assessment>();
  if (role && stage !== 'LOCKED') {
    const scored: PickSuggestion[] = [];
    for (const c of data.champions) {
      if (unavailable.has(c.key)) continue;
      const mine = playerBy.get(c.key);
      const hereGames = mine?.roleGames?.[role] ?? 0;
      // Offered if the champion is really played in this role, or you have played it there yourself.
      if (hereGames < 2 && !viable(c).includes(role)) continue;
      const p = prof(c);
      const reasons: Array<{ tone: Tone; text: string }> = [];

      const comfort01 = comfortIn(mine, role);
      if (mine && mine.games > 0) {
        const elsewhere = mine.roleGames && hereGames === 0 ? `, none of them as ${ROLE_LABEL[role]}` : mine.roleGames && hereGames < mine.games ? `, ${hereGames} as ${ROLE_LABEL[role]}` : '';
        reasons.push({ tone: comfort01 >= 0.5 ? 'good' : 'neutral', text: `You have ${mine.games} recent game${mine.games === 1 ? '' : 's'} on ${c.name} (${mine.wins} won${elsewhere})${mine.avgScore != null ? `, average debrief score ${Math.round(mine.avgScore)}` : ''}.` });
      } else if (mine && mine.masteryPoints >= 20000) {
        reasons.push({ tone: 'neutral', text: `You know ${c.name} (${Math.round(mine.masteryPoints / 1000)}k mastery) but have not played it recently.` });
      } else if (ctx.player.length) {
        reasons.push({ tone: 'warn', text: 'New to you. A counter-pick only works if you can pilot it, so expect a learning curve.' });
      }

      const stat = meta.championStat(c.key, role);
      const metaPart = stat && stat.games >= 15 ? clamp((stat.winRate - 0.5) / 0.04, -1, 1) : null;
      if (stat && stat.games >= 15) {
        reasons.push({ tone: stat.winRate >= 0.515 ? 'good' : stat.winRate <= 0.485 ? 'warn' : 'neutral', text: `${pct(stat.winRate, 1)} win rate as ${ROLE_LABEL[role]} this patch (${stat.games} games sampled).` });
      }

      let matchupPart: number | null = null;
      let verdict: Verdict | null = null;
      if (laner) {
        const v = matchupVerdict(p, laner.profile, c.key, laner.champ.key, role, meta);
        verdict = v;
        if (v.basis !== 'none') {
          matchupPart = v.raw;
          const why = edgeReason(p, laner.profile, laner.champ.name);
          const sample = v.winRate != null ? ` (${pct(v.winRate)} over ${v.games} games)` : '';
          if (v.raw >= 0.12) reasons.push({ tone: 'good', text: `Good into ${laner.champ.name}${why.good ? `: ${why.good}` : ''}${sample}.` });
          else if (v.raw <= -0.12) reasons.push({ tone: 'warn', text: `Tough into ${laner.champ.name}${why.bad ? `: ${why.bad}` : ''}${sample}.` });
          else reasons.push({ tone: 'neutral', text: `Even lane against ${laner.champ.name}${sample}.` });
        }
      }
      let duoEdge: number | null = null;
      if (duoEnemy && !p.generated && !duoEnemy.profile.generated) {
        duoEdge = laneEdge(p, duoEnemy.profile, role);
        // Your own counterpart decides most of the lane; the other enemy still shapes every trade.
        matchupPart = matchupPart == null ? duoEdge * 0.6 : 0.65 * matchupPart + 0.35 * duoEdge;
        const why = edgeReason(p, duoEnemy.profile, duoEnemy.champ.name);
        if (duoEdge >= 0.2) reasons.push({ tone: 'good', text: `Good against ${duoEnemy.champ.name} in the 2v2${why.good ? `: ${why.good}` : ''}.` });
        else if (duoEdge <= -0.2) reasons.push({ tone: 'warn', text: `${duoEnemy.champ.name} makes the 2v2 harder${why.bad ? `: ${why.bad}` : ''}.` });
      }

      // Synergy: the lane partner first, then the jungler, then the rest of the team.
      const synergy = teamSynergy({ champ: c, profile: p, role }, allyMembers, meta);
      const lead = synergy.pairs[0];
      if (lead && Math.abs(lead.score) >= 0.2) reasons.push({ tone: lead.score > 0 ? 'good' : 'warn', text: lead.text });

      // Team fit: fill gaps on your side, and how the pick fares against their whole team.
      let team = 0;
      if (allyProfiles.length >= 2) {
        if (allySide.damage.ad >= 0.7) { if (p.damageType === 'AP') { team += 0.45; reasons.push({ tone: 'good', text: 'Adds the magic damage your team is missing.' }); } else if (p.damageType === 'AD') team -= 0.3; }
        if (allySide.damage.ap >= 0.7) { if (p.damageType === 'AD') { team += 0.45; reasons.push({ tone: 'good', text: 'Adds the physical damage your team is missing.' }); } else if (p.damageType === 'AP') team -= 0.3; }
        if (allySide.frontline < 1 && p.traits.tankiness >= 2) { team += 0.15 * p.traits.tankiness; reasons.push({ tone: 'good', text: 'Gives your team a frontline.' }); }
        if (allySide.engage < 2 && p.traits.engage >= 2) { team += 0.12 * p.traits.engage; reasons.push({ tone: 'good', text: 'Brings the engage your team lacks.' }); }
        if (allySide.peel < 1.5 && p.traits.peel >= 2 && allyProfiles.some((x) => x.archetypes.includes('MARKSMAN'))) { team += 0.1 * p.traits.peel; reasons.push({ tone: 'good', text: 'Protects your carry.' }); }
      }
      if (enemyProfiles.length) {
        const forMe = enemyProfiles.reduce((s, e) => s + exploits(p, e).score, 0) / enemyProfiles.length;
        const vsMe = enemyProfiles.reduce((s, e) => s + exploits(e, p).score, 0) / enemyProfiles.length;
        team += (forMe - vsMe) * 1.1;
        if (enemyProfiles.length >= 3 && forMe - vsMe >= 0.2) reasons.push({ tone: 'good', text: 'Their team as a whole struggles against this pick.' });
        if (enemyProfiles.length >= 3 && forMe - vsMe <= -0.2) reasons.push({ tone: 'warn', text: 'Their team has several good answers to this pick.' });
      }
      team = clamp(team, -1, 1);

      // Blind safety: the kit read, and once enough lanes are sampled, how often the champion actually lands in a losing one.
      const spread = blindSpread(meta.matchups(c.key, role));
      const blind = spread ? 0.5 * blindSafety(p, role) + 0.5 * spread.score : blindSafety(p, role);
      const established = hereGames >= 2 || p.roles[0] === role || priorOf(c)[role] >= 0.25;
      assessed.set(c.key, { champ: c, profile: p, comfort: comfort01, established, blind, spread, matchup: matchupPart, verdict, duoEdge, synergy });
      if (!laner) {
        if (blind >= 0.3) reasons.push({ tone: 'good', text: 'Safe to pick before your lane opponent shows.' });
        else if (blind <= -0.25) reasons.push({ tone: 'warn', text: 'Easy to counter. Better picked after you see your lane opponent.' });
      }

      // Weighted blend. Missing parts hand their weight to the others.
      const w = laner ? { c: 0.3, m: 0.16, u: 0.27, t: 0.12, s: 0.1, b: 0.05 }
        : duoEnemy ? { c: 0.33, m: 0.17, u: 0.14, t: 0.12, s: 0.1, b: 0.14 }
        : { c: 0.34, m: 0.18, u: 0, t: 0.14, s: 0.12, b: 0.22 };
      let total = 0; let weight = 0;
      const addPart = (wt: number, v01: number | null) => { if (v01 == null || wt === 0) return; total += wt * v01; weight += wt; };
      addPart(w.c, comfort01);
      addPart(w.m, metaPart == null ? null : (metaPart + 1) / 2);
      addPart(w.u, matchupPart == null ? null : (matchupPart + 1) / 2);
      addPart(w.t, (team + 1) / 2);
      addPart(w.s, synergy.score == null ? null : (synergy.score + 1) / 2);
      addPart(w.b, (blind + 1) / 2);
      // Shown as 35–100: a pick on this list is never a terrible idea, and the spread between options is what matters.
      const score = Math.round(35 + 65 * (weight ? total / weight : 0.5));

      const tags: PickTag[] = [];
      if (comfort01 >= 0.5) tags.push('COMFORT');
      if (matchupPart != null && matchupPart >= 0.25) tags.push('COUNTER');
      if (metaPart != null && metaPart >= 0.45 && stat!.games >= 30) tags.push('META');
      if (!laner && blind >= 0.3) tags.push('SAFE_BLIND');
      if (team >= 0.35) tags.push('TEAM_FIT');
      if (synergy.score != null && synergy.score >= 0.4 && lead && lead.score > 0) tags.push('SYNERGY');
      const headline = tags.includes('COMFORT') && tags.includes('COUNTER') ? 'Your champion, and a good matchup'
        : tags.includes('COMFORT') && (matchupPart ?? 0) <= -0.25 ? 'Comfortable for you, but a hard lane here'
        : tags.includes('COMFORT') ? 'One of your most practiced picks'
        : tags.includes('COUNTER') ? `Strong answer to ${(laner ?? duoEnemy)!.champ.name}`
        : tags.includes('SYNERGY') ? `Pairs well with ${lead!.partner.name}`
        : tags.includes('TEAM_FIT') ? 'Fits what your team needs'
        : tags.includes('META') ? 'Winning a lot on this patch'
        : tags.includes('SAFE_BLIND') ? 'Safe early pick'
        : 'Solid option';

      scored.push({
        championId: c.key, score, tags, headline, reasons: reasons.slice(0, 6),
        parts: { comfort: comfort01 * 2 - 1, meta: metaPart, matchup: matchupPart, team, blind, synergy: synergy.score },
        winRate: stat && stat.games >= 15 ? stat.winRate : null, sampleGames: stat?.games ?? 0,
        personal: mine && mine.games ? { games: mine.games, wins: mine.wins } : null,
      });
    }
    scored.sort((x, y) => y.score - x.score);
    // Riot asks tools to offer choices, not a single answer; also keep the list varied so it teaches trade-offs.
    const chosen = new Map<number, PickSuggestion>();
    const take = (list: PickSuggestion[], n: number) => { for (const s of list.slice(0, n)) chosen.set(s.championId, s); };
    take(scored, 7);
    take(scored.filter((s) => s.tags.includes('COMFORT')), 3);
    take(scored.filter((s) => s.tags.includes('COUNTER')), 2);
    take(scored.filter((s) => s.tags.includes('META')), 2);
    take(scored.filter((s) => s.tags.includes('TEAM_FIT')), 1);
    take(scored.filter((s) => s.tags.includes('SYNERGY')), 2);
    take(scored.filter((s) => s.tags.includes('SAFE_BLIND')), 2);
    picks = [...chosen.values()].sort((x, y) => y.score - x.score).slice(0, 14);
  } else if (!role) {
    notes.push('Choose your role to get pick suggestions.');
  }

  // ── Ban suggestions ──
  const bans: BanSuggestion[] = [];
  if (stage !== 'LOCKED') {
    const banned = new Set([...state.bans.ally, ...state.bans.enemy]);
    const protectedIds = new Set(state.allies.flatMap((s) => [s.championId, s.intentId]).filter(Boolean));
    const myPool: ChampionStatic[] = myChamp ? [myChamp] : role
      ? ctx.player.filter((p) => comfortIn(p, role) >= 0.4).sort((x, y) => comfortIn(y, role) - comfortIn(x, role)).map((p) => champ(p.championId))
        .filter((c): c is ChampionStatic => !!c && ((playerBy.get(c.key)?.roleGames?.[role] ?? 0) >= 2 || viable(c).includes(role))).slice(0, 3)
      : [];
    const nemesis = new Map(ctx.nemesis.map((n) => [n.championId, n]));
    for (const c of data.champions) {
      if (banned.has(c.key) || protectedIds.has(c.key) || (role && comfortIn(playerBy.get(c.key), role) >= 0.4)) continue;
      const p = prof(c);
      let score = 0;
      const why: Array<[number, string]> = [];
      const roles = viable(c);
      for (const r of roles) {
        const s = meta.championStat(c.key, r);
        if (!s || s.games < 30) continue;
        const strength = clamp((s.winRate - 0.5) / 0.04, 0, 1) * clamp(s.pickRate / 0.08, 0.2, 1) * (r === role ? 1 : 0.7);
        if (strength > 0.25) { why.push([strength, `Strong this patch: ${pct(s.winRate, 1)} win rate as ${ROLE_LABEL[r]}, picked in ${pct(s.pickRate)} of games.`]); score = Math.max(score, strength); }
      }
      if (role && roles.includes(role)) {
        for (const mineChamp of myPool) {
          const v = matchupVerdict(prof(mineChamp), p, mineChamp.key, c.key, role, meta);
          if (v.basis !== 'none' && v.raw <= -0.3) {
            const s = Math.min(1, -v.raw) * 0.9;
            const bad = edgeReason(prof(mineChamp), p, c.name).bad;
            why.push([s, `Hard lane for your ${mineChamp.name}${bad ? `: ${bad}` : ''}.`]);
            score += s * (mineChamp === myPool[0] ? 1 : 0.5);
          }
        }
      }
      const n = nemesis.get(c.key);
      if (n && n.games >= 3 && n.wins / n.games <= 0.34) { score += 0.5; why.push([0.5, `You are ${n.wins} and ${n.games - n.wins} against ${c.name} in your recent games.`]); }
      if (!why.length) continue;
      why.sort((x, y) => y[0] - x[0]);
      bans.push({ championId: c.key, score: Math.round(score * 100), reason: why[0][1] });
    }
    bans.sort((x, y) => y.score - x.score);
    bans.splice(6);
    if (!bans.length && role) {
      // No data and no pool: fall back to the lane bullies of the role, which are the hardest to face unprepared.
      const bullies = data.champions.filter((c) => !banned.has(c.key) && !protectedIds.has(c.key) && (prof(c).roles[0] === role) && !prof(c).generated)
        .sort((x, y) => (prof(y).power.early + prof(y).traits.allIn) - (prof(x).power.early + prof(x).traits.allIn)).slice(0, 4);
      for (const c of bullies) bans.push({ championId: c.key, score: 40, reason: `Punishing to lane against unprepared: ${prof(c).playstyle.charAt(0).toLowerCase()}${prof(c).playstyle.slice(1)}` });
    }
  }

  // ── Draft guide: blind picks, counters and synergies for this point in the draft ──
  let guide: DraftGuide | null = null;
  if (role) {
    const all = [...assessed.values()];
    const yours = (a: Assessment) => a.comfort >= 0.5;
    /**
     * Up to `n` ideas: your own champions first (at most two, so the list still shows alternatives), then the best
     * of the rest, with no more than two per `kind` so one pattern does not fill the list.
     */
    const choose = (list: Assessment[], quality: (a: Assessment) => number, kind: (a: Assessment) => string, n = 4): Assessment[] => {
      const ranked = list.filter((a) => a.established).sort((x, y) => quality(y) + 0.3 * y.comfort - quality(x) - 0.3 * x.comfort);
      const out: Assessment[] = [];
      const perKind = new Map<string, number>();
      const take = (a: Assessment) => {
        const k = kind(a);
        if (out.includes(a) || out.length >= n || (perKind.get(k) ?? 0) >= 2) return;
        perKind.set(k, (perKind.get(k) ?? 0) + 1);
        out.push(a);
      };
      for (const a of ranked.filter(yours).slice(0, 2)) take(a);
      for (const a of ranked) take(a);
      return out.sort((x, y) => Number(yours(y)) - Number(yours(x)) || quality(y) - quality(x));
    };
    const top = (list: Assessment[], rank: (a: Assessment) => number, n: number) => [...list].sort((x, y) => rank(y) - rank(x)).slice(0, n);
    const them = role === 'JUNGLE' ? 'the enemy jungler' : 'your lane opponent';
    /** Champions still open that are a hard lane for `a`, worst first. */
    const openAnswers = (a: Assessment): string[] => {
      const fromData = (a.spread?.worst ?? []).filter((m) => assessed.has(m.opponentId)).slice(0, 2).map((m) => champ(m.opponentId)!.name);
      if (fromData.length) return fromData;
      if (a.profile.generated) return [];
      return all.filter((o) => o !== a && o.established && !o.profile.generated)
        .map((o) => ({ o, e: laneEdge(a.profile, o.profile, role) }))
        .filter((x) => x.e <= -0.3).sort((x, y) => x.e - y.e).slice(0, 2).map((x) => x.o.champ.name);
    };

    const blind: DraftIdea[] = [];
    const risky: DraftIdea[] = [];
    const counters: DraftIdea[] = [];
    const synergies: DraftIdea[] = [];
    if (stage !== 'LOCKED') {
      // Junglers do not share a lane with their opponent, so picking first costs them little: no blind list for them.
      if (!laner && role !== 'JUNGLE') {
        for (const a of choose(all.filter((x) => x.blind >= 0.2 && !x.profile.generated), (x) => x.blind, (x) => blindWhy(x.profile, role))) {
          const sampled = a.spread ? (a.spread.badShare < 0.05 ? ' No common losing matchup in the sampled games.' : ` About ${pct(a.spread.badShare)} of its sampled lanes are losing matchups.`) : '';
          blind.push({ championId: a.champ.key, label: a.spread && a.spread.badShare < 0.05 ? 'No bad matchups' : 'Hard to punish', reason: `${blindWhy(a.profile, role)}${sampled}`, tone: 'good', with: [], yours: yours(a) });
        }
        // Only your own champions are worth a warning, and only when something still open really is a hard lane for them.
        for (const a of top(all.filter((x) => yours(x) && x.blind <= -0.25), (x) => x.comfort, 2)) {
          const answers = openAnswers(a);
          if (!answers.length) continue;
          risky.push({
            championId: a.champ.key, label: 'Better picked later', tone: 'warn', with: [], yours: true,
            reason: `Easy to answer while ${nameList(answers)} ${answers.length === 1 ? 'is' : 'are'} still open. Stronger once you can see who you face.`,
          });
        }
      }
      if (laner || duoEnemy) {
        const into = [laner?.champ, duoEnemy?.champ].filter((c): c is ChampionStatic => !!c);
        const main = laner ?? duoEnemy!;
        const whyOf = (a: Assessment) => edgeReason(a.profile, main.profile, main.champ.name).good;
        for (const a of choose(all.filter((x) => (x.matchup ?? 0) >= 0.15), (x) => x.matchup ?? 0, (x) => whyOf(x) ?? '')) {
          const why = whyOf(a);
          const sample = laner && a.verdict?.winRate != null ? ` ${pct(a.verdict.winRate)} over ${a.verdict.games} sampled games.` : '';
          const second = laner && duoEnemy && a.duoEdge != null && a.duoEdge >= 0.2 ? ` Also good against ${duoEnemy.champ.name}.` : '';
          counters.push({
            championId: a.champ.key, tone: 'good', with: into.map((c) => c.key), yours: yours(a),
            label: (a.matchup ?? 0) >= 0.35 ? 'Strong answer' : 'Good matchup',
            reason: `${why ? `${cap1(why)}.` : `Favoured against ${main.champ.name}.`}${sample}${second}`,
          });
        }
      }
      for (const a of choose(all.filter((x) => (x.synergy.score ?? 0) >= 0.25 && (x.synergy.pairs[0]?.score ?? 0) > 0), (x) => x.synergy.score ?? 0, (x) => `${x.synergy.pairs[0].label}|${x.synergy.pairs[0].partner.key}`)) {
        const good = a.synergy.pairs.filter((r) => r.score > 0);
        synergies.push({
          championId: a.champ.key, label: good[0].label, reason: good[0].text, tone: 'good',
          with: good.slice(0, 2).map((r) => r.partner.key), yours: yours(a),
        });
      }
    }

    // How the champion you are hovering or have locked fits.
    const fit: DraftGuide['fit'] = [];
    if (myChamp) {
      const p = prof(myChamp);
      const mine = assessed.get(myChamp.key);
      const syn = mine?.synergy ?? teamSynergy({ champ: myChamp, profile: p, role }, allyMembers, meta);
      for (const r of syn.pairs.slice(0, 3)) if (Math.abs(r.score) >= 0.15) fit.push({ tone: r.score > 0 ? 'good' : 'warn', text: r.text });
      if (duoEnemy && !p.generated && !duoEnemy.profile.generated) {
        const e = laneEdge(p, duoEnemy.profile, role);
        const why = edgeReason(p, duoEnemy.profile, duoEnemy.champ.name);
        if (e >= 0.2) fit.push({ tone: 'good', text: `Good against ${duoEnemy.champ.name} in the 2v2${why.good ? `: ${why.good}` : ''}.` });
        else if (e <= -0.2) fit.push({ tone: 'warn', text: `${duoEnemy.champ.name} makes the 2v2 harder${why.bad ? `: ${why.bad}` : ''}.` });
      }
      if (!laner && stage !== 'LOCKED' && mine && role !== 'JUNGLE') {
        if (mine.blind >= 0.3) fit.push({ tone: 'good', text: `${myChamp.name} is safe to pick before ${them} shows. ${blindWhy(p, role)}` });
        else if (mine.blind <= -0.25) {
          const answers = openAnswers(mine);
          if (answers.length) fit.push({ tone: 'warn', text: `${myChamp.name} is easy to answer when picked blind: ${nameList(answers)} ${answers.length === 1 ? 'is' : 'are'} still open.` });
        }
      }
    }

    const left = 5 - enemyChamps.length;
    const situation: DraftGuide['situation'] = stage === 'LOCKED' ? 'LOCKED' : !laner ? 'BLIND' : left <= 0 ? 'LAST_PICK' : 'COUNTER';
    const headline = situation === 'LOCKED' ? 'You are locked in'
      : situation === 'BLIND' ? `${cap1(them)} has not picked yet`
      : situation === 'LAST_PICK' ? 'Their whole team is showing'
      : `${laner!.champ.name} is showing as ${them}`;
    const text = situation === 'LOCKED' ? ''
      : situation === 'BLIND' && role === 'JUNGLE'
        ? 'Junglers do not share a lane, so the matchup matters less than it does for your laners and there is little to fear from picking first. Take what you play well and what your lanes can work with.'
      : situation === 'BLIND'
        ? `Whatever you take now can still be answered${duoEnemy ? `, although ${duoEnemy.champ.name} is already showing in your lane` : ''}. A champion you play well with few bad matchups is worth more here than a clever pick; keep easily countered champions for when you can see who you face.`
      : situation === 'LAST_PICK'
        ? 'Nothing you pick can be answered any more. Take the best matchup you can actually play, or the pick your team is missing.'
        : `You can pick into ${laner!.champ.name}. A counter only pays off if you can pilot it, so the ones you already play are worth more than the rest. ${left} enemy ${left === 1 ? 'pick is' : 'picks are'} still to come.`;
    if (stage !== 'LOCKED' || fit.length) guide = { situation, headline, text, blind, risky, counters, synergies, fit };
  }

  // ── Briefing for the champion you have locked or are hovering ──
  let brief = null;
  if (myChamp && role) {
    brief = buildBrief({
      me: myChamp, myProfile: prof(myChamp), role,
      opponent: enemyLaner ? { champ: enemyLaner, profile: prof(enemyLaner) } : null,
      enemies: enemyChamps.filter((c) => c !== enemyLaner).map((c) => ({ champ: c, profile: prof(c), role: enemyRoleMap.get(c.key) ?? null })),
      allies: allyProfiles,
      enemyComp: comp.enemy,
      winCondition: comp.winCondition,
      meta, data,
    });
  }

  return { state, stage, role, enemyLanerId: enemyLaner?.key ?? 0, enemyRoles, picks, bans, guide, comp, brief, notes, meta: snapshot };
}
