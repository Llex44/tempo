import { clean } from '../format.ts';
import { farmingRules } from './farming.ts';
import { fightingRules } from './fighting.ts';
import { incomeRules } from './income.ts';
import { laningRules } from './laning.ts';
import { objectiveRules } from './objectives.ts';
import { survivalRules } from './survival.ts';
import type { Candidate, Rule, RuleEnv } from './types.ts';
import { visionRules } from './vision.ts';

export const ALL_RULES: Rule[] = [
  ...laningRules, ...farmingRules, ...incomeRules, ...fightingRules, ...survivalRules, ...visionRules, ...objectiveRules,
];

export function runRules(env: RuleEnv, rules: Rule[] = ALL_RULES): Candidate[] {
  const out: Candidate[] = [];
  for (const rule of rules) {
    const r = rule(env);
    if (!r) continue;
    for (const c of Array.isArray(r) ? r : [r]) {
      out.push({
        ...c,
        title: clean(c.title),
        detail: clean(c.detail),
        tip: clean(c.tip),
        ...(c.drill ? { drill: clean(c.drill) } : {}),
      });
    }
  }
  return out;
}

export type { Candidate, Rule, RuleEnv } from './types.ts';
