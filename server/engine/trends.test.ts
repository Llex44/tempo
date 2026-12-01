import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Debrief, GameRecord } from '../../shared/types.ts';
import { buildDebrief } from './debrief/index.ts';
import { buildGame, kill, makeCtx, pidFor, SUBJECT, type BuildOpts } from './debrief/testkit.ts';
import { buildTrends, nextTarget, recurringThreshold } from './trends.ts';

const ME = pidFor('MIDDLE');
const OPP = pidFor('MIDDLE', 'red');

function entry(i: number, o: BuildOpts): { game: GameRecord; debrief: Debrief } {
  const game = buildGame({ id: `NA1_${i}`, startedAt: 1_700_000_000_000 - i * 3_600_000, ...o });
  const debrief = buildDebrief(game, SUBJECT, makeCtx());
  assert.ok(debrief);
  return { game, debrief };
}

describe('recurring thresholds', () => {
  it('scales with sample size', () => {
    assert.equal(recurringThreshold(1), Infinity);
    assert.equal(recurringThreshold(3), 2);
    assert.equal(recurringThreshold(5), 3);
    assert.equal(recurringThreshold(10), 3);
    assert.equal(recurringThreshold(20), 6);
  });

  it('suggests targets slightly better than the average', () => {
    assert.equal(nextTarget('csAt10', 58), 65);
    assert.equal(nextTarget('csPerMin', 6.1), 6.5);
    assert.equal(nextTarget('deaths', 7.2), 7);
    assert.equal(nextTarget('soloDeaths', 1.4), 1);
    assert.equal(nextTarget('controlWards', 0.4), 1);
  });
});

describe('buildTrends', () => {
  // Newest first. Games 0..3 are clean, games 4..9 have two early solo deaths each.
  const entries = Array.from({ length: 10 }, (_, i) =>
    entry(i, i < 4
      ? { win: i % 2 === 0, events: [kill(8, ME, OPP)] }
      : { win: false, events: [kill(4, OPP, ME), kill(9, OPP, ME)], participants: { [ME]: { controlWardsBought: 0 } } }));
  const report = buildTrends(entries, SUBJECT);

  it('summarises games', () => {
    assert.equal(report.games, 10);
    assert.equal(report.wins, 2);
    assert.equal(report.series.length, 10);
    assert.equal(report.series[0].gameId, 'NA1_9', 'series is oldest first');
    assert.equal(report.byChampion.length, 1);
    assert.equal(report.byChampion[0].games, 10);
    assert.equal(report.byRole[0].role, 'MIDDLE');
    assert.ok(report.categoryAverages.survival > 0);
    assert.equal(report.series[9].deathsBefore15, 0);
    assert.equal(report.series[0].deathsBefore15, 2);
  });

  it('finds recurring weaknesses with a trend', () => {
    const solo = report.recurring.find((r) => r.insightId === 'early_solo_deaths');
    assert.ok(solo, report.recurring.map((r) => r.insightId).join(','));
    assert.equal(solo.count, 6);
    assert.equal(solo.share, 0.6);
    assert.equal(solo.trend, 'improving');
    assert.equal(solo.title, 'Dying in lane before 15:00 without a gank');
    assert.ok(solo.tip.length > 20);
    assert.ok(report.recurring.some((r) => r.insightId === 'no_control_wards'));
  });

  it('finds strengths', () => {
    assert.ok(report.strengths.every((s) => s.count >= 3));
  });

  it('suggests up to three goals tied to recurring weaknesses', () => {
    assert.ok(report.suggestedGoals.length >= 1 && report.suggestedGoals.length <= 3);
    const solo = report.suggestedGoals.find((g) => g.metric === 'soloDeaths');
    assert.ok(solo);
    assert.equal(solo.comparator, 'lte');
    assert.equal(solo.target, 1); // average 1.2 solo deaths
    assert.match(solo.reason, /6 of your last 10 games/);
    const cw = report.suggestedGoals.find((g) => g.metric === 'controlWards');
    assert.ok(cw);
    assert.equal(cw.comparator, 'gte');
    assert.ok(cw.target >= 1);
    assert.equal(new Set(report.suggestedGoals.map((g) => g.metric)).size, report.suggestedGoals.length);
  });

  it('handles an empty list', () => {
    const r = buildTrends([], SUBJECT);
    assert.equal(r.games, 0);
    assert.deepEqual(r.recurring, []);
    assert.deepEqual(r.suggestedGoals, []);
  });

  it('marks a weakness that appears only in newer games as worsening', () => {
    const es = Array.from({ length: 6 }, (_, i) => entry(i, i < 3 ? { events: [kill(4, OPP, ME)] } : {}));
    const r = buildTrends(es, SUBJECT);
    const solo = r.recurring.find((x) => x.insightId === 'early_solo_deaths');
    assert.ok(solo);
    assert.equal(solo.trend, 'worsening');
  });
});
