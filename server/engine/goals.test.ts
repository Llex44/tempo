import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Goal } from '../../shared/types.ts';
import { GOAL_METRICS, ROLES } from '../../shared/types.ts';
import { evaluateGoal, extractGoalMetrics, GOAL_TEMPLATES, goalLabel, type GoalMetrics } from './goals.ts';
import { buildGame, kill, pidFor, SUBJECT } from './debrief/testkit.ts';

const goal = (o: Partial<Goal>): Goal => ({
  id: 'g', metric: 'csAt10', comparator: 'gte', target: 70, label: '70+ CS at 10 minutes', createdAt: 0, active: true, ...o,
});

const metrics = (o: Partial<GoalMetrics>): GoalMetrics => ({
  csAt10: null, csPerMin: null, deaths: null, deathsBefore15: null, visionPerMin: null, controlWards: null, killParticipation: null, soloDeaths: null, ...o,
});

describe('goal templates', () => {
  it('covers every metric and role, with readable labels', () => {
    for (const m of GOAL_METRICS) for (const r of ROLES) {
      const t = GOAL_TEMPLATES[m][r];
      if (t) { assert.equal(t.metric, m); assert.ok(t.label.length > 5); }
    }
    assert.equal(GOAL_TEMPLATES.csAt10.TOP?.label, '70+ CS at 10 minutes');
    assert.equal(GOAL_TEMPLATES.csAt10.UTILITY, null);
    assert.equal(GOAL_TEMPLATES.deaths.MIDDLE?.label, '5 or fewer deaths');
    assert.equal(GOAL_TEMPLATES.soloDeaths.TOP?.label, 'No solo deaths before 15:00');
    assert.equal(goalLabel('killParticipation', 'gte', 60), '60%+ kill participation');
  });
});

describe('evaluateGoal', () => {
  it('handles gte, lte and missing values', () => {
    assert.equal(evaluateGoal(goal({}), metrics({ csAt10: 72 })).met, true);
    assert.equal(evaluateGoal(goal({}), metrics({ csAt10: 69 })).met, false);
    const lte = goal({ metric: 'deaths', comparator: 'lte', target: 4 });
    assert.equal(evaluateGoal(lte, metrics({ deaths: 4 })).met, true);
    assert.equal(evaluateGoal(lte, metrics({ deaths: 5 })).met, false);
    const r = evaluateGoal(goal({}), metrics({}));
    assert.equal(r.met, null);
    assert.equal(r.value, null);
    assert.equal(r.goalId, 'g');
  });
});

describe('extractGoalMetrics', () => {
  it('reads metrics from a game', () => {
    const me = pidFor('MIDDLE');
    const opp = pidFor('MIDDLE', 'red');
    const g = buildGame({ csRate: { [me]: 7 }, events: [kill(5, opp, me), kill(20, opp, me), kill(8, me, opp)] });
    const m = extractGoalMetrics(g, SUBJECT);
    assert.ok(m);
    assert.equal(m.csAt10, 70);
    assert.equal(m.csPerMin, 7);
    assert.equal(m.deaths, 2);
    assert.equal(m.deathsBefore15, 1);
    assert.equal(m.soloDeaths, 1);
    assert.equal(m.killParticipation, 100);
    assert.equal(extractGoalMetrics(g, 'nobody'), null);
    const noTl = extractGoalMetrics(buildGame({ timeline: false }), SUBJECT);
    assert.equal(noTl?.deathsBefore15, null);
    assert.equal(noTl?.csAt10, null);
  });
});
