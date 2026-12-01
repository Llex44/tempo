import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { classifyZone, isEnemySide, relativeZone, zonePhrase } from './geometry.ts';

describe('map zones', () => {
  it('classifies bases', () => {
    assert.deepEqual(classifyZone(500, 500), { kind: 'base', side: 'blue' });
    assert.deepEqual(classifyZone(14300, 14300), { kind: 'base', side: 'red' });
    assert.deepEqual(classifyZone(3500, 3500), { kind: 'base', side: 'blue' });
  });

  it('classifies lanes', () => {
    assert.deepEqual(classifyZone(1200, 9000), { kind: 'lane', lane: 'TOP' });
    assert.deepEqual(classifyZone(5000, 13800), { kind: 'lane', lane: 'TOP' });
    assert.deepEqual(classifyZone(9000, 1200), { kind: 'lane', lane: 'BOT' });
    assert.deepEqual(classifyZone(13800, 6000), { kind: 'lane', lane: 'BOT' });
    assert.deepEqual(classifyZone(7400, 7500), { kind: 'lane', lane: 'MID' });
  });

  it('classifies river and jungles', () => {
    assert.deepEqual(classifyZone(9800, 4400), { kind: 'river' }); // dragon pit
    assert.deepEqual(classifyZone(5000, 10400), { kind: 'river' }); // baron pit
    assert.deepEqual(classifyZone(3800, 7000), { kind: 'jungle', side: 'blue' });
    assert.deepEqual(classifyZone(11000, 7500), { kind: 'jungle', side: 'red' });
  });

  it('is relative to the team', () => {
    assert.equal(relativeZone(11000, 7500, 100), 'enemy_jungle');
    assert.equal(relativeZone(11000, 7500, 200), 'own_jungle');
    assert.equal(relativeZone(500, 500, 200), 'enemy_base');
    assert.equal(relativeZone(9800, 4400, 100), 'river');
    assert.equal(zonePhrase(11000, 7500, 100), 'in the enemy jungle');
    assert.equal(zonePhrase(1200, 9000, 100), 'in top lane');
  });

  it('knows which half of the map is the enemy side', () => {
    assert.equal(isEnemySide(11000, 7500, 100), true);
    assert.equal(isEnemySide(11000, 7500, 200), false);
    assert.equal(isEnemySide(7500, 7500, 100), false);
    assert.equal(isEnemySide(3000, 4000, 200), true);
  });
});
