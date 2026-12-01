/**
 * Validates every champion profile in server/knowledge/profiles against the ChampionProfile contract.
 * Usage: node scripts/validate-profiles.ts [--missing]   (exit code 1 on any error)
 */
import fs from 'node:fs';
import path from 'node:path';
import { PROFILES_DIR } from '../server/paths.ts';
import { getStatic } from '../server/static/ddragon.ts';
import { ARCHETYPES, COUNTER_TAGS, ROLES, TRAIT_KEYS } from '../shared/types.ts';

const data = await getStatic();
const errors: string[] = [];
const seen = new Set<string>();
const str = (v: unknown, min = 8, max = 400) => typeof v === 'string' && v.trim().length >= min && v.length <= max;
const list = (v: unknown, min: number, max: number, itemMin = 8, itemMax = 260) => Array.isArray(v) && v.length >= min && v.length <= max && v.every((s) => str(s, itemMin, itemMax));

for (const file of fs.readdirSync(PROFILES_DIR).filter((f) => f.endsWith('.json'))) {
  const id = file.replace(/\.json$/, '');
  const err = (m: string) => errors.push(`${file}: ${m}`);
  let p: any;
  try { p = JSON.parse(fs.readFileSync(path.join(PROFILES_DIR, file), 'utf8')); } catch (e) { err(`invalid JSON (${(e as Error).message})`); continue; }
  seen.add(id);
  const champ = data.byId.get(id);
  if (!champ) err(`no champion with Data Dragon id "${id}"`);
  if (p.id !== id) err(`id "${p.id}" does not match file name`);
  if (!Array.isArray(p.roles) || !p.roles.length || p.roles.length > 4 || p.roles.some((r: string) => !ROLES.includes(r as any))) err('roles must be 1–4 of ' + ROLES.join('/'));
  if (!Array.isArray(p.archetypes) || !p.archetypes.length || p.archetypes.length > 3 || p.archetypes.some((a: string) => !ARCHETYPES.includes(a as any))) err('archetypes must be 1–3 valid archetypes');
  if (!['AD', 'AP', 'MIXED'].includes(p.damageType)) err('damageType must be AD/AP/MIXED');
  if (!['MELEE', 'SHORT', 'MEDIUM', 'LONG'].includes(p.range)) err('range must be MELEE/SHORT/MEDIUM/LONG');
  for (const k of ['early', 'mid', 'late']) if (!Number.isInteger(p.power?.[k]) || p.power[k] < 1 || p.power[k] > 5) err(`power.${k} must be an integer 1–5`);
  for (const k of TRAIT_KEYS) if (!Number.isInteger(p.traits?.[k]) || p.traits[k] < 0 || p.traits[k] > 3) err(`traits.${k} must be an integer 0–3`);
  const extra = Object.keys(p.traits ?? {}).filter((k) => !TRAIT_KEYS.includes(k as any));
  if (extra.length) err(`unknown traits: ${extra.join(', ')}`);
  if (!list(p.spikes, 1, 4, 4, 80)) err('spikes must be 1–4 short strings');
  if (!str(p.playstyle, 20, 220)) err('playstyle must be one sentence (20–220 chars)');
  if (!list(p.strengths, 2, 4, 6, 120)) err('strengths must be 2–4 short phrases');
  if (!list(p.weaknesses, 2, 4, 6, 120)) err('weaknesses must be 2–4 short phrases');
  if (!str(p.laning?.goal, 15, 220)) err('laning.goal missing or too long');
  if (!str(p.laning?.tradePattern, 30, 360)) err('laning.tradePattern missing or too long');
  if (!Array.isArray(p.keyAbilities) || p.keyAbilities.length < 1 || p.keyAbilities.length > 3) err('keyAbilities must have 1–3 entries');
  else for (const a of p.keyAbilities) {
    if (!['P', 'Q', 'W', 'E', 'R'].includes(a.slot)) err(`keyAbilities slot "${a.slot}" invalid`);
    if (!str(a.name, 2, 60) || !str(a.why, 25, 300)) err(`keyAbilities ${a.slot}: name/why missing or wrong length`);
    if (champ && typeof a.name === 'string') {
      const real = a.slot === 'P' ? champ.passive.name : champ.spells.find((s) => s.slot === a.slot)?.name;
      const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (real && !real.split('/').some((part) => norm(part) === norm(a.name)) && norm(real) !== norm(a.name)) err(`keyAbilities ${a.slot} is named "${a.name}" but the game data says "${real}"`);
    }
  }
  if (!list(p.tips, 2, 4, 20)) err('tips must be 2–4 sentences');
  if (!list(p.counterTips, 2, 4, 20)) err('counterTips must be 2–4 sentences');
  if (!str(p.teamfight, 20, 240)) err('teamfight must be one sentence');
  if (!Array.isArray(p.vulnerableTo) || p.vulnerableTo.length < 2 || p.vulnerableTo.length > 5 || p.vulnerableTo.some((t: string) => !COUNTER_TAGS.includes(t as any))) err('vulnerableTo must be 2–5 valid counter tags');
  if (!/^\d+\.\d+$/.test(p.reviewedPatch ?? '')) err('reviewedPatch must look like "16.23"');
  const text = JSON.stringify(p);
  if (/[—–]/.test(text)) err('use plain hyphens/commas, no em or en dashes');
}

const missing = data.champions.filter((c) => !seen.has(c.id)).map((c) => c.id);
console.log(`${seen.size}/${data.champions.length} profiles present, ${errors.length} error(s).`);
if (process.argv.includes('--missing') && missing.length) console.log('Missing: ' + missing.join(', '));
for (const e of errors) console.log('  ✗ ' + e);
process.exit(errors.length ? 1 : 0);
