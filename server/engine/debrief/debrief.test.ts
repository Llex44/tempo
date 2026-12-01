import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Debrief } from '../../../shared/types.ts';
import { BENCHMARK_METRICS, ROLES } from '../../../shared/types.ts';
import { buildDebrief, defaultBenchmarks, ENGINE_VERSION } from './index.ts';
import { normalizeBenchmarks } from './benchmarks.ts';
import { fmtTime } from './format.ts';
import { allStrings, buildGame, fakeProfile, kill, makeCtx, MIN, objective, pidFor, POS, SUBJECT, tower, type BuildOpts } from './testkit.ts';

const ME = pidFor('MIDDLE');
const OPP = pidFor('MIDDLE', 'red');
const RED_JG = pidFor('JUNGLE', 'red');

function debrief(o: BuildOpts = {}, ctx = makeCtx()): Debrief {
  const d = buildDebrief(buildGame(o), SUBJECT, ctx);
  assert.ok(d, 'expected a debrief');
  return d;
}

const ids = (list: Array<{ id: string }>) => list.map((i) => i.id);
const find = (d: Debrief, id: string) => [...d.toImprove, ...d.wentWell].find((i) => i.id === id);

function assertWording(d: Debrief) {
  for (const s of allStrings(d)) {
    assert.ok(!/[–—]/.test(s), `dash in: ${s}`);
    assert.ok(!/undefined|NaN|null|\[object/.test(s), `bad interpolation in: ${s}`);
  }
  for (const i of [...d.wentWell, ...d.toImprove]) {
    assert.ok(i.title.length <= 64, `title too long: ${i.title}`);
  }
  for (const i of d.toImprove) assert.ok(i.tip.length > 20, `missing tip on ${i.id}`);
}

/** A busy, realistic game used for shape checks. */
function busyGame(): BuildOpts {
  return {
    durationMin: 32,
    win: false,
    events: [
      kill(3.2, OPP, ME),
      kill(6.5, ME, OPP, [pidFor('JUNGLE')]),
      kill(9.1, RED_JG, ME, [OPP], [7000, 7000]),
      objective(9.5, 200, 'DRAGON', RED_JG),
      tower(12, 100, 'MID', OPP),
      kill(14, ME, pidFor('TOP', 'red'), [], POS.redJungleTop),
      objective(15, 100, 'HERALD', pidFor('JUNGLE'), [ME]),
      objective(18, 100, 'DRAGON', pidFor('JUNGLE'), [ME, pidFor('BOTTOM')]),
      kill(20, ME, pidFor('BOTTOM', 'red'), [pidFor('UTILITY')]),
      kill(23.5, OPP, ME, [], POS.redJungle),
      objective(24.2, 200, 'BARON', RED_JG, [OPP]),
      kill(27, ME, OPP, []),
      objective(29, 200, 'DRAGON', RED_JG),
      { type: 'ITEM', t: 11 * MIN, participantId: ME, itemId: 3100, action: 'BUY' },
    ],
  };
}

describe('buildDebrief basics', () => {
  it('returns null for remakes, short games and players not in the game', () => {
    assert.equal(buildDebrief(buildGame({ remake: true }), SUBJECT, makeCtx()), null);
    assert.equal(buildDebrief(buildGame({ durationMin: 3.5 }), SUBJECT, makeCtx()), null);
    assert.equal(buildDebrief(buildGame(), 'someone-else', makeCtx()), null);
  });

  it('fills the full shape for a busy game', () => {
    const d = debrief(busyGame());
    assert.equal(d.engineVersion, ENGINE_VERSION);
    assert.equal(d.subject.participantId, ME);
    assert.equal(d.opponent?.participantId, OPP);
    assert.equal(d.opponent?.championName, 'Champ8');
    assert.equal(d.categories.length, 6);
    assert.ok(d.stats.length >= 8 && d.stats.length <= 12, `stats: ${d.stats.length}`);
    assert.ok(d.stats.some((s) => s.opponent !== null && s.benchmark !== null));
    assert.ok(d.moments.length >= 8 && d.moments.length <= 16, `moments: ${d.moments.length}`);
    for (let i = 1; i < d.moments.length; i++) assert.ok(d.moments[i].t >= d.moments[i - 1].t);
    assert.ok(d.moments.some((m) => m.kind === 'LANE'));
    assert.ok(d.moments.some((m) => m.kind === 'ITEM' && m.title.includes('Item3100')));
    assert.equal(d.charts.goldDiff.length, 33);
    assert.equal(d.charts.cs.length, 33);
    assert.ok(d.wentWell.length <= 4 && d.toImprove.length <= 4);
    assert.ok(d.focus && ids(d.toImprove).includes(d.focus.id));
    assert.ok(d.summary.split('. ').length >= 2);
    assertWording(d);
  });

  it('keeps one insight per topic', () => {
    const d = debrief({
      csRate: { [ME]: 4.5, [OPP]: 8 },
      events: [kill(4, OPP, ME), kill(8, OPP, ME), kill(12, OPP, ME)],
    });
    const all = [...d.toImprove, ...d.wentWell];
    // lane_cs_deficit and cs_at_10_low share a topic; only one may appear
    assert.ok(!(ids(all).includes('lane_cs_deficit') && ids(all).includes('cs_at_10_low')));
    assert.ok(!(ids(all).includes('early_solo_deaths') && ids(all).includes('clean_lane')));
  });
});

describe('laning rules', () => {
  it('flags early solo deaths and makes them the focus', () => {
    const d = debrief({ events: [kill(4, OPP, ME), kill(9.5, OPP, ME)] });
    const i = find(d, 'early_solo_deaths');
    assert.ok(i);
    assert.equal(i.impact, 3);
    assert.deepEqual(i.at, [4 * MIN, 9.5 * MIN]);
    assert.ok(i.detail.includes('4:00') && i.detail.includes('9:30'));
    assert.equal(d.focus?.id, 'early_solo_deaths');
    assert.ok(d.focus?.drill);
  });

  it('uses the opponent profile for a matchup-specific tip', () => {
    const ctx = makeCtx({ profile: (k) => (k === 100 + OPP ? fakeProfile('Stand behind your minions.') : null) });
    const d = debrief({ events: [kill(5, OPP, ME)] }, ctx);
    assert.match(find(d, 'early_solo_deaths')!.tip, /Against Champ8: Stand behind your minions\./);
  });

  it('separates ganks from solo deaths', () => {
    const d = debrief({ events: [kill(6, RED_JG, ME, [OPP], [7200, 7200]), kill(11, RED_JG, ME, [], [7200, 7200])] });
    assert.ok(find(d, 'early_gank_deaths'));
    assert.equal(find(d, 'early_solo_deaths'), undefined);
  });

  it('flags a lost CS lead with the gap at 15:00', () => {
    const d = debrief({ csRate: { [ME]: 5, [OPP]: 7.5 } });
    const i = d.toImprove.find((x) => x.id === 'lane_cs_deficit');
    assert.ok(i, ids(d.toImprove).join(','));
    assert.match(i.title, /Down 3\d CS to Champ8 at 15:00/);
    const csStat = d.stats.find((s) => s.id === 'csPerMin');
    assert.equal(csStat?.verdict, 'bad');
  });

  it('praises a CS and gold lead and a clean lane', () => {
    const d = debrief({ csRate: { [ME]: 9, [OPP]: 6 }, goldRate: { [ME]: 520, [OPP]: 380 } });
    assert.ok(ids(d.wentWell).includes('lane_cs_lead'));
    assert.ok(ids(d.wentWell).includes('lane_gold_lead'));
    const quiet = debrief({ events: [kill(20, OPP, ME)] });
    assert.ok(ids(quiet.wentWell).includes('clean_lane'));
  });

  it('notices the outer tower falling early', () => {
    const d = debrief({ events: [tower(11, 100, 'MID', OPP)] });
    assert.ok(find(d, 'lost_lane_tower_early'));
  });
});

describe('survival rules', () => {
  it('flags a death right before an enemy Baron', () => {
    const d = debrief({ events: [kill(24, OPP, ME, [], POS.redJungle), objective(24.67, 200, 'BARON', RED_JG)] });
    const i = find(d, 'death_before_objective');
    assert.ok(i);
    assert.equal(i.impact, 3);
    assert.match(i.title, /Died 40s before the enemy took Baron/);
    assert.ok(find(d, 'isolated_deaths'), 'death alone in the enemy jungle');
  });

  it('flags repeated deaths in a short window', () => {
    const d = debrief({ events: [kill(20, OPP, ME), kill(21.5, OPP, ME), kill(23.8, RED_JG, ME)] });
    const i = find(d, 'tilt_deaths');
    assert.ok(i);
    assert.equal(i.at?.length, 3);
  });

  it('flags dying with a lot of unspent gold', () => {
    const d = debrief({
      events: [kill(18.5, OPP, ME)],
      frameHook: (m, f) => { if (m === 18) f.p[ME].currentGold = 2200; },
    });
    const i = find(d, 'died_with_gold');
    assert.ok(i);
    assert.match(i.title, /2\.2k gold at 18:30/);
  });

  it('flags giving up a shutdown', () => {
    const d = debrief({ events: [kill(22, OPP, ME, [], POS.blueMid, { shutdown: 600 })] });
    assert.ok(find(d, 'shutdown_given'));
  });

  it('flags many deaths and praises few', () => {
    const many = debrief({ events: Array.from({ length: 10 }, (_, i) => kill(3 + i * 2.6, OPP, ME)) });
    assert.ok(ids(many.toImprove).includes('many_deaths'));
    const few = debrief({ events: [kill(25, OPP, ME)] });
    assert.ok(ids(few.wentWell).includes('few_deaths'));
  });
});

describe('vision and objectives', () => {
  it('always calls out zero control wards in a long game', () => {
    const d = debrief({ participants: { [ME]: { controlWardsBought: 0 } } });
    const i = find(d, 'no_control_wards');
    assert.ok(i);
    assert.equal(i.impact, 2);
  });

  it('notes missed team objectives', () => {
    const jg = pidFor('JUNGLE');
    const d = debrief({
      role: 'MIDDLE',
      events: [objective(8, 100, 'DRAGON', jg), objective(14, 100, 'HERALD', jg), objective(20, 100, 'DRAGON', jg), objective(26, 100, 'BARON', jg)],
    });
    assert.ok(find(d, 'missed_objectives'));
    const o = d.moments.find((m) => m.kind === 'OBJECTIVE');
    assert.equal(o?.detail, 'You were not there.');
  });
});

describe('roles', () => {
  it('does not judge a support on CS and focuses on vision', () => {
    const SUP = pidFor('UTILITY');
    const d = debrief({
      role: 'UTILITY',
      csRate: { [SUP]: 0.5 },
      participants: { [SUP]: { visionScore: 25, controlWardsBought: 0, wardsKilled: 0 } },
    });
    const all = ids([...d.toImprove, ...d.wentWell]);
    for (const id of ['cs_per_min_low', 'cs_at_10_low', 'lane_cs_deficit', 'midgame_farm_drop']) assert.ok(!all.includes(id), id);
    assert.ok(all.includes('vision_low'));
    assert.ok(all.includes('no_control_wards'));
    assert.equal(find(d, 'no_control_wards')?.impact, 3);
    assert.ok(d.focus && ['vision_low', 'no_control_wards'].includes(d.focus.id));
    assert.ok(!d.stats.some((s) => s.id === 'csPerMin'));
  });

  it('reviews a support on income, not farming', () => {
    const SUP = pidFor('UTILITY');
    const OPP = pidFor('UTILITY', 'red');
    const ward = (tMin: number, creatorId: number, wardType = 'SIGHT_WARD') => ({ type: 'WARD_PLACED' as const, t: tMin * MIN, creatorId, wardType });
    const slow = debrief({
      role: 'UTILITY',
      goldRate: { [SUP]: 200, [OPP]: 290 },
      events: [ward(2, SUP, 'YELLOW_TRINKET'), ward(11.5, SUP), ward(8, OPP)],
      frameHook: (min, f) => { if (min >= 8 && min <= 20) f.p[SUP].currentGold = 1600; },
    });
    const cat = slow.categories.find((c) => c.id === 'farming')!;
    assert.equal(cat.label, 'Income');
    assert.match(cat.note, /gold per minute, support item wards at 11:30/);
    assert.ok(cat.score < 40, `income score ${cat.score}`);
    const all = ids([...slow.toImprove, ...slow.wentWell]);
    assert.ok(all.includes('support_income_low'));
    assert.ok(all.includes('support_item_slow'));
    assert.match(find(slow, 'support_item_slow')!.detail, /11:30.*8:00/);
    const stat = slow.stats.find((s) => s.id === 'supportItemWards')!;
    assert.deepEqual([stat.you, stat.opponent, stat.unit, stat.verdict], [690, 480, 'time', 'bad']);
    assert.ok(slow.stats.some((s) => s.id === 'goldAt10'));

    const idle = debrief({ role: 'UTILITY', frameHook: (min, f) => { if (min >= 8 && min <= 20) f.p[SUP].currentGold = 1600; } });
    assert.match(find(idle, 'gold_sitting')!.title, /13 minutes/);

    const strong = debrief({ role: 'UTILITY', goldRate: { [SUP]: 340, [OPP]: 250 }, events: [ward(7, SUP), ward(8.5, OPP)] });
    const good = ids(strong.wentWell);
    assert.ok(good.includes('support_income_strong'));
    assert.equal(strong.stats.find((s) => s.id === 'supportItemWards')!.verdict, 'good');
    assert.ok(strong.categories.find((c) => c.id === 'farming')!.score >= 70);

    // Other roles keep the farming label and never get the support rules.
    const mid = debrief({ frameHook: (min, f) => { if (min >= 8 && min <= 20) f.p[pidFor('MIDDLE')].currentGold = 1600; } });
    assert.equal(mid.categories.find((c) => c.id === 'farming')!.label, 'Farming');
    assert.ok(!ids([...mid.toImprove, ...mid.wentWell]).some((id) => ['gold_sitting', 'support_income_low', 'support_item_slow'].includes(id)));
    assert.ok(!mid.stats.some((s) => s.id === 'supportItemWards' || s.id === 'goldAt10'));
  });

  it('judges a jungler on early kill involvement, not lane CS', () => {
    const JG = pidFor('JUNGLE');
    const d = debrief({
      role: 'JUNGLE',
      csRate: { [JG]: 5.5, [RED_JG]: 7 },
      events: [
        kill(4, pidFor('TOP'), pidFor('TOP', 'red')),
        kill(6, pidFor('MIDDLE'), pidFor('MIDDLE', 'red')),
        kill(8, pidFor('BOTTOM'), pidFor('BOTTOM', 'red'), [pidFor('UTILITY')]),
        kill(11, pidFor('TOP'), pidFor('TOP', 'red')),
        kill(13, pidFor('BOTTOM'), pidFor('UTILITY', 'red')),
      ],
    });
    assert.ok(find(d, 'low_early_impact'));
    assert.equal(find(d, 'lane_cs_deficit'), undefined);
    assert.equal(d.opponent?.participantId, RED_JG);
  });

  it('counts a jungler killed by the enemy jungler as a solo death, not a gank', () => {
    const JG = pidFor('JUNGLE');
    const d = debrief({ role: 'JUNGLE', events: [kill(5, RED_JG, JG, [], POS.redJungle)] });
    assert.ok(find(d, 'early_solo_deaths'));
  });
});

describe('scoring and story', () => {
  it('does not let the result dominate: a strong game in a loss grades well', () => {
    const strong: BuildOpts = {
      win: false,
      csRate: { [ME]: 9, [OPP]: 6.5 },
      goldRate: { [ME]: 500, [OPP]: 380 },
      events: [
        kill(5, ME, OPP), kill(9, ME, OPP), kill(13, ME, RED_JG, [pidFor('JUNGLE')]), kill(17, ME, OPP),
        kill(22, pidFor('TOP'), pidFor('TOP', 'red'), [ME]), kill(26, ME, pidFor('BOTTOM', 'red')),
        kill(28, OPP, ME),
      ],
      participants: { [ME]: { damageToChampions: 32000, visionScore: 28, wardsKilled: 5, turretTakedowns: 4 } },
    };
    const loss = debrief(strong);
    const win = debrief({ ...strong, win: true });
    assert.ok(loss.overall.score >= 65, `score ${loss.overall.score}`);
    assert.ok(['S', 'A', 'B'].includes(loss.overall.grade));
    assert.equal(loss.overall.score, win.overall.score);
    assert.ok(loss.wentWell.length >= 3);
    // the team led only through this player's lead, so the story is a lead that did not hold
    assert.equal(loss.headline, 'Led by 3.6k gold, lost the game');
  });

  it('a weak game scores low', () => {
    const d = debrief({
      csRate: { [ME]: 4.5, [OPP]: 8 },
      goldRate: { [ME]: 300, [OPP]: 470 },
      events: [kill(3, OPP, ME), kill(7, OPP, ME), kill(12, RED_JG, ME, [OPP]), kill(18, OPP, ME), kill(22, OPP, ME), kill(26, OPP, ME), kill(28, OPP, ME)],
      participants: { [ME]: { damageToChampions: 9000, visionScore: 8, controlWardsBought: 0 } },
    });
    assert.ok(d.overall.score < 40, `score ${d.overall.score}`);
    assert.equal(d.overall.grade, 'D');
    assert.equal(d.toImprove.length, 4);
    assert.ok(ids(d.toImprove).includes('no_control_wards'), 'zero control wards is always called out');
    for (let i = 1; i < d.toImprove.length; i++) assert.ok(d.toImprove[i].impact <= d.toImprove[i - 1].impact);
  });

  it('recognises a thrown lead', () => {
    const d = debrief({
      win: false,
      frameHook: (m, f) => {
        const swing = m <= 18 ? m * 300 : 5400 - (m - 18) * 900;
        for (let pid = 1; pid <= 5; pid++) f.p[pid].gold += Math.round(swing / 5);
      },
    });
    assert.match(d.headline, /^Led by 5\.4k gold, lost the game$/);
    assert.ok(d.summary.includes('lead slipped away'));
    assert.ok(d.moments.some((m) => m.kind === 'SWING' && m.tone === 'bad'));
  });

  it('recognises a comeback', () => {
    const d = debrief({
      win: true,
      frameHook: (m, f) => {
        const diff = m <= 15 ? -m * 300 : -4500 + (m - 15) * 600;
        for (let pid = 1; pid <= 5; pid++) f.p[pid].gold += Math.round(diff / 5);
      },
    });
    assert.match(d.headline, /^Came back from 4\.5k gold down$/);
  });
});

describe('degraded data', () => {
  it('works without a timeline and says so', () => {
    const d = debrief({ timeline: false, participants: { [ME]: { csAt10: 45 } } });
    assert.equal(d.dataQuality.hasTimeline, false);
    assert.ok(d.dataQuality.notes.some((n) => n.includes('No timeline')));
    assert.ok(find(d, 'cs_at_10_low'));
    assert.equal(d.moments.length, 0);
    assert.deepEqual(d.charts.goldDiff, []);
    assert.equal(find(d, 'early_solo_deaths'), undefined);
    assertWording(d);
  });

  it('handles missing roles (no lane opponent)', () => {
    const d = debrief({ noRoles: true, events: [kill(5, OPP, ME)] });
    assert.equal(d.opponent, null);
    assert.ok(d.dataQuality.notes.some((n) => n.includes('role is unknown')));
    assert.ok(d.charts.goldDiff.every((p) => p.lane === null));
    assertWording(d);
  });

  it('notes missing LCU fields', () => {
    const d = debrief({ source: 'lcu', timeline: false });
    assert.ok(d.dataQuality.notes.some((n) => n.includes('League client')));
  });

  it('evaluates active goals only', () => {
    const goals = [
      { id: 'g1', metric: 'deaths' as const, comparator: 'lte' as const, target: 3, label: '3 or fewer deaths', createdAt: 0, active: true },
      { id: 'g2', metric: 'csPerMin' as const, comparator: 'gte' as const, target: 8, label: '8+ CS per minute', createdAt: 0, active: false },
    ];
    const d = debrief({ events: [kill(10, OPP, ME)] }, makeCtx({ goals }));
    assert.equal(d.goalResults.length, 1);
    assert.equal(d.goalResults[0].met, true);
    assert.equal(d.goalResults[0].value, 1);
  });
});

describe('benchmarks', () => {
  it('defines every metric for every role', () => {
    for (const r of ROLES) {
      const b = defaultBenchmarks(r);
      assert.equal(b.sample, 0);
      for (const k of BENCHMARK_METRICS) assert.ok(b.metrics[k].sd > 0, `${r} ${k}`);
    }
  });

  it('normalises percentage shares', () => {
    const b = defaultBenchmarks('MIDDLE');
    const n = normalizeBenchmarks({ ...b, sample: 500, metrics: { ...b.metrics, killParticipation: { mean: 55, sd: 12 } } });
    assert.equal(n.metrics.killParticipation.mean, 0.55);
  });
});

describe('format', () => {
  it('formats times as m:ss', () => {
    assert.equal(fmtTime(0), '0:00');
    assert.equal(fmtTime(65_000), '1:05');
    assert.equal(fmtTime(24 * MIN + 40_000), '24:40');
  });
});
