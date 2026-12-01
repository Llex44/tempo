import fs from 'node:fs';
import path from 'node:path';
import { PROFILES_DIR } from '../paths.ts';
import { TRAIT_KEYS } from '../../shared/types.ts';
import type { Archetype, ChampionProfile, ChampionStatic, CounterTag, TraitKey } from '../../shared/types.ts';

/**
 * Champion knowledge base. Hand-authored profiles live in ./profiles/<Id>.json. Champions without one
 * (a brand-new release) get a conservative profile generated from static game data, flagged `generated`.
 */
const profiles = new Map<string, ChampionProfile>();
let loaded = false;

export function loadProfiles(): number {
  profiles.clear();
  for (const file of fs.readdirSync(PROFILES_DIR)) {
    if (!file.endsWith('.json')) continue;
    try {
      const p = JSON.parse(fs.readFileSync(path.join(PROFILES_DIR, file), 'utf8')) as ChampionProfile;
      if (p?.id) profiles.set(p.id, p);
    } catch { /* a broken file must not take the app down; the champion falls back to a generated profile */ }
  }
  loaded = true;
  return profiles.size;
}

export function getProfile(championId: string): ChampionProfile | null {
  if (!loaded) loadProfiles();
  return profiles.get(championId) ?? null;
}

const generatedCache = new Map<string, ChampionProfile>();

/** Authored profile, or a generated stand-in built from tags, range and abilities. Never null. */
export function profileFor(champ: ChampionStatic, patch: string): ChampionProfile {
  const authored = getProfile(champ.id);
  if (authored) return authored;
  const cached = generatedCache.get(champ.id + patch);
  if (cached) return cached;

  const tag = (t: string) => champ.tags.includes(t);
  const ranged = champ.attackRange >= 400;
  const archetype: Archetype = tag('Marksman') ? 'MARKSMAN' : tag('Assassin') ? 'ASSASSIN' : tag('Mage') ? 'BURST_MAGE'
    : tag('Support') ? (ranged ? 'ENCHANTER' : 'VANGUARD') : tag('Tank') ? 'VANGUARD' : tag('Fighter') ? 'DIVER' : 'SPECIALIST';
  const traits = Object.fromEntries(TRAIT_KEYS.map((k) => [k, 1])) as Record<TraitKey, number>;
  const bump = (k: TraitKey, v: number) => { traits[k] = v; };
  if (archetype === 'MARKSMAN') { bump('dps', 3); bump('tankiness', 0); bump('objective', 2); bump('hardCC', 0); bump('engage', 0); }
  if (archetype === 'ASSASSIN') { bump('burst', 3); bump('mobility', 2); bump('roam', 2); bump('tankiness', 0); bump('allIn', 2); }
  if (archetype === 'BURST_MAGE') { bump('burst', 2); bump('waveclear', 2); bump('poke', 2); bump('tankiness', 0); }
  if (archetype === 'VANGUARD') { bump('tankiness', 3); bump('engage', 2); bump('hardCC', 2); bump('burst', 0); }
  if (archetype === 'ENCHANTER') { bump('peel', 3); bump('tankiness', 0); bump('burst', 0); bump('sustain', 2); }
  if (archetype === 'DIVER') { bump('allIn', 2); bump('tankiness', 2); bump('dps', 2); bump('mobility', 2); }
  const vulnerableTo: CounterTag[] = archetype === 'MARKSMAN' ? ['DIVE', 'BURST', 'HARD_CC'] : archetype === 'ASSASSIN' ? ['HARD_CC', 'TANKS']
    : archetype === 'BURST_MAGE' ? ['DIVE', 'MOBILITY'] : archetype === 'VANGUARD' ? ['PERCENT_HP', 'KITING'] : archetype === 'ENCHANTER' ? ['DIVE', 'BURST'] : ['KITING', 'HARD_CC'];
  const ult = champ.spells.find((s) => s.slot === 'R');
  const profile: ChampionProfile = {
    id: champ.id,
    roles: [],
    archetypes: [archetype],
    damageType: tag('Mage') || (tag('Support') && ranged) ? 'AP' : 'AD',
    range: !ranged ? 'MELEE' : champ.attackRange >= 600 ? 'LONG' : champ.attackRange >= 525 ? 'MEDIUM' : 'SHORT',
    power: { early: 3, mid: 3, late: 3 },
    traits,
    spikes: ['Level 6'],
    playstyle: `${champ.name} does not have a hand-written profile yet, so this is a rough read from game data.`,
    strengths: ['Kit details not reviewed yet', 'Read the ability tooltips before the game'],
    weaknesses: ['Unknown: play the first levels carefully', 'Advice here is generic until reviewed'],
    laning: { goal: 'Learn the trading range in the first few waves before committing.', tradePattern: 'Not reviewed yet. Check the ability descriptions and watch which spell they open trades with.' },
    keyAbilities: ult ? [{ slot: 'R', name: ult.name, why: ult.description.slice(0, 280) }] : [],
    tips: ['Play the first levels safely and learn the ability ranges.', 'Trade when the main damage ability is on cooldown.'],
    counterTips: [`Hover ${champ.name}'s abilities in the loading screen and note the main crowd control spell.`, 'Trade right after they use their main ability, and track their ultimate from level 6.'],
    teamfight: 'Role in fights not reviewed yet.',
    vulnerableTo,
    reviewedPatch: patch,
    generated: true,
  };
  generatedCache.set(champ.id + patch, profile);
  return profile;
}

export function profileCount(): number {
  if (!loaded) loadProfiles();
  return profiles.size;
}
