import type { ChampionProfile, CompReport, CompSide, CounterTag, Tone } from '../../shared/types.ts';

const RANGE_RANK = { MELEE: 0, SHORT: 1, MEDIUM: 2, LONG: 3 } as const;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const has = (p: ChampionProfile, ...a: string[]) => p.archetypes.some((x) => a.includes(x));

/** How much of a counter tag a champion brings, 0–1. */
export function capability(tag: CounterTag, p: ChampionProfile): number {
  const t = p.traits;
  switch (tag) {
    case 'HARD_CC': return t.hardCC / 3;
    case 'POKE': return clamp(t.poke / 3 + (RANGE_RANK[p.range] >= 3 ? 0.15 : 0), 0, 1);
    case 'BURST': return t.burst / 3;
    case 'LONG_RANGE': return RANGE_RANK[p.range] === 3 ? 1 : RANGE_RANK[p.range] === 2 ? 0.55 : 0;
    case 'DIVE': return clamp((t.engage + t.mobility + t.allIn) / 8 + (has(p, 'DIVER', 'ASSASSIN', 'VANGUARD') ? 0.2 : 0), 0, 1);
    case 'EARLY_PRESSURE': return (p.power.early - 1) / 4;
    case 'SUSTAINED_DPS': return t.dps / 3;
    case 'ANTI_HEAL': return 0.25;
    case 'MOBILITY': return t.mobility / 3;
    case 'TANKS': return t.tankiness / 3;
    case 'SPLIT_PUSH': return t.splitpush / 3;
    case 'KITING': return clamp((RANGE_RANK[p.range] >= 2 ? 0.3 : 0) + t.mobility / 4 + t.peel / 6, 0, 1);
    case 'ALL_IN': return t.allIn / 3;
    case 'PERCENT_HP': return t.antiTank / 3;
    case 'WAVECLEAR': return t.waveclear / 3;
    case 'ROAMS': return t.roam / 3;
    case 'SCALING': return (p.power.late - 1) / 4;
    case 'DISENGAGE': return t.peel / 3;
  }
}

/** Tags that describe the same weakness. A melee champion listed as weak to poke, kiting and long range has one problem, not three. */
const TAG_GROUP: Partial<Record<CounterTag, string>> = { POKE: 'range', KITING: 'range', LONG_RANGE: 'range', DIVE: 'engage', ALL_IN: 'engage' };

/**
 * How well `a` exploits what beats `b`, 0–1, with the tags that matter most.
 * `rangeDamp` scales the range group down (bot lane: an engage support does not need to farm inside poke range).
 */
export function exploits(a: ChampionProfile, b: ChampionProfile, rangeDamp = 1): { score: number; tags: Array<{ tag: CounterTag; cap: number }> } {
  // Scaling and early pressure only count when `a` is actually stronger than `b` in that phase.
  const rel = (mine: number, theirs: number) => clamp((mine - theirs + 1) / 3, 0, 1);
  const tags = b.vulnerableTo.map((tag) => ({
    tag,
    cap: tag === 'SCALING' ? rel(a.power.late, b.power.late) : tag === 'EARLY_PRESSURE' ? rel(a.power.early, b.power.early) : capability(tag, a),
  })).sort((x, y) => y.cap - x.cap);
  const groups = new Map<string, number>();
  for (const { tag, cap } of tags) {
    const g = TAG_GROUP[tag] ?? tag;
    groups.set(g, Math.max(groups.get(g) ?? 0, g === 'range' ? cap * rangeDamp : cap));
  }
  const score = groups.size ? [...groups.values()].reduce((s, v) => s + v, 0) / groups.size : 0;
  return { score, tags };
}

const teamRating = (values: number[]) => {
  const sorted = [...values].sort((a, b) => b - a);
  return clamp((sorted[0] ?? 0) + 0.5 * Math.max(0, (sorted[1] ?? 0) - 1), 0, 3);
};

export function analyzeSide(profiles: ChampionProfile[]): CompSide {
  const n = profiles.length;
  let ad = 0; let total = 0;
  for (const p of profiles) {
    const w = Math.max(1, p.traits.burst + p.traits.dps);
    total += w;
    ad += w * (p.damageType === 'AD' ? 1 : p.damageType === 'MIXED' ? 0.5 : 0);
  }
  const avg = (f: (p: ChampionProfile) => number) => (n ? profiles.reduce((s, p) => s + f(p), 0) / n : 3);
  const side: CompSide = {
    damage: total ? { ad: ad / total, ap: 1 - ad / total } : { ad: 0.5, ap: 0.5 },
    frontline: clamp(profiles.reduce((s, p) => s + Math.max(0, p.traits.tankiness - 1), 0), 0, 3),
    engage: teamRating(profiles.map((p) => p.traits.engage)),
    peel: teamRating(profiles.map((p) => p.traits.peel)),
    waveclear: teamRating(profiles.map((p) => p.traits.waveclear)),
    power: { early: avg((p) => p.power.early), mid: avg((p) => p.power.mid), late: avg((p) => p.power.late) },
    identity: 'Forming',
    count: n,
  };
  if (n >= 3) {
    const count = (f: (p: ChampionProfile) => boolean) => profiles.filter(f).length;
    const scores: Array<[string, number]> = [
      ['Dive', count((p) => has(p, 'DIVER', 'ASSASSIN', 'VANGUARD')) + side.engage * 0.5],
      ['Poke', count((p) => p.traits.poke >= 2) * 1.2 + count((p) => p.range === 'LONG') * 0.5],
      ['Pick', count((p) => has(p, 'CATCHER', 'ASSASSIN') || (p.traits.hardCC >= 2 && p.traits.burst >= 2)) * 1.1],
      ['Front to back', side.frontline * 0.6 + count((p) => has(p, 'MARKSMAN') || p.traits.dps === 3) * 0.7 + side.peel * 0.4],
      ['Split push', count((p) => p.traits.splitpush === 3) * 1.6],
      ['Skirmish', count((p) => has(p, 'SKIRMISHER', 'BATTLE_MAGE', 'JUGGERNAUT')) * 0.9],
    ];
    scores.sort((a, b) => b[1] - a[1]);
    side.identity = scores[0][0];
  }
  return side;
}

const IDENTITY_PLAN: Record<string, string> = {
  'Dive': 'pick a flank, wait for the key defensive cooldown, and go in together on one squishy target',
  'Poke': 'chip them down before objectives and never take the first full fight at even health',
  'Pick': 'set up vision, catch one player out of position, then turn the numbers advantage into an objective',
  'Front to back': 'stay grouped behind your frontline, hit the closest target and protect your carries',
  'Split push': 'keep your side-lane duelist pushing and avoid 5v5 fights while they draw pressure',
  'Skirmish': 'take small fights in the river and jungle rather than slow, grouped sieges',
  'Forming': 'play around your strongest player',
};
const IDENTITY_COUNTER: Record<string, string> = {
  'Dive': 'They want to jump on your backline: keep your carries behind peel and save disengage for their entry.',
  'Poke': 'They want to wear you down from range: do not stand in front of objectives, either engage fast or stay out of range.',
  'Pick': 'They look for catches: move as a group, keep vision ahead of you and never face-check alone.',
  'Front to back': 'They want a clean front-to-back fight: flank their carries or force fights before they are set up.',
  'Split push': 'They will split-push: answer with someone who can hold the lane, and force a fight or objective with the numbers.',
  'Skirmish': 'They win messy small fights: group properly and fight on your terms around vision.',
  'Forming': '',
};

/** Composition read for both sides. `pending` = you have not locked yet, so gaps are phrased as things your pick could fix. */
export function analyzeComp(ally: ChampionProfile[], enemy: ChampionProfile[], pending: boolean): CompReport {
  const a = analyzeSide(ally);
  const e = analyzeSide(enemy);
  const notes: Array<{ tone: Tone; text: string }> = [];
  const add = (tone: Tone, text: string) => notes.push({ tone, text });
  const fix = (gap: string, ask: string) => (pending ? `${gap} ${ask}` : gap);

  if (a.count >= 3 || (a.count >= 2 && pending)) {
    if (a.damage.ad >= 0.8) add('warn', fix('Your team is almost all physical damage, so the enemy can stack armor.', 'A magic damage pick would help.'));
    else if (a.damage.ap >= 0.8) add('warn', fix('Your team is almost all magic damage, so the enemy can stack magic resist.', 'A physical damage pick would help.'));
    if (a.frontline < 1) add('warn', fix('Your team has no real frontline.', 'A tank or bruiser makes fights much easier.'));
    if (a.engage < 2) add('neutral', fix('No reliable way to start fights.', 'Engage would help; otherwise play for picks and counter-engage.'));
    if (a.peel < 1.5 && ally.some((p) => has(p, 'MARKSMAN'))) add('neutral', fix('Your carry has little protection.', 'Peel would help keep them alive.'));
  }
  if (e.count >= 3) {
    if (e.damage.ap >= 0.72) add('good', 'The enemy deals mostly magic damage: magic resist is worth more than armor this game.');
    if (e.damage.ad >= 0.78) add('good', 'The enemy deals mostly physical damage: armor is very efficient this game.');
    if (e.frontline < 1) add('good', 'The enemy has no frontline: whoever lands the first engage usually wins the fight.');
    if (IDENTITY_COUNTER[e.identity]) add('neutral', IDENTITY_COUNTER[e.identity]);
  }

  let winCondition = '';
  if (a.count >= 3 && e.count >= 3) {
    const early = a.power.early - e.power.early;
    const late = a.power.late - e.power.late;
    const timing = late >= 0.5 && early <= 0 ? 'You outscale them. Do not coin-flip early fights; trade objectives, keep farming, and win the game after 25 minutes.'
      : early >= 0.5 && late <= 0 ? 'You are stronger early and they outscale you. Fight for the first objectives, snowball the lead, and close the game before they catch up.'
      : late >= 0.5 ? 'You are at least as strong early and better late: play clean, the game comes to you.'
      : early <= -0.5 && late <= -0.2 ? 'They are stronger at most stages on paper. Play for their mistakes: punish overextension and fight only with a numbers advantage.'
      : 'The teams are close in power at every stage, so execution around objectives decides it.';
    winCondition = `${timing} In fights, ${IDENTITY_PLAN[a.identity] ?? IDENTITY_PLAN.Forming}.`;
  }
  return { ally: a, enemy: e, notes: notes.slice(0, 6), winCondition };
}
