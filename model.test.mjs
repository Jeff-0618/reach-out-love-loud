import test from 'node:test';
import assert from 'node:assert/strict';
import { ASSIGNMENTS, GROUPS, STARS, holderOf, roundsFor, LOST_STEPS } from './model.mjs';

test('28 unique pieces are distributed once each, always to another group', () => {
  assert.equal(ASSIGNMENTS.length,28);
  assert.equal(new Set(ASSIGNMENTS.map(p => p.id)).size,28);
  assert.equal(new Set(ASSIGNMENTS.map(p => p.piece)).size,28);
  for (const group of GROUPS) {
    assert.equal(ASSIGNMENTS.filter(p => p.group === group).length,7);
    assert.equal(ASSIGNMENTS.filter(p => p.pieceGroup === group).length,7);
  }
  for (const person of ASSIGNMENTS) {
    assert.notEqual(person.group,person.pieceGroup);
    assert.equal(holderOf(person.piece).id,person.id);
    assert.ok(holderOf(person.id));
  }
  assert.equal(ASSIGNMENTS.find(p => p.id === 'A1').piece,'C1');
  assert.equal(holderOf('A1').id,'B3');
});
test('Darkness rounds admit all groups exactly once at each allowed capacity', () => {
  for(const capacity of [1,2,3]) {
    assert.deepEqual(roundsFor(capacity).flat(),GROUPS);
    assert.ok(roundsFor(capacity).every(round => round.length <= capacity));
  }
  assert.deepEqual(roundsFor(2),[['A','B'],['C','D']]);
  assert.throws(() => roundsFor(0),RangeError);
});
test('Each group has exactly seven numbered stars, all pointing to an existing holder', () => {
  assert.equal(STARS.length,28);
  for(const group of GROUPS) {
    const own = STARS.filter(s => s.group === group);
    assert.deepEqual(own.map(s => s.number).sort(),[1,2,3,4,5,6,7]);
    for (const star of own) assert.ok(holderOf(`${star.group}${star.number}`));
  }
});
test('Lost hands the pen through 0–7 back to blindfolded 0; sight and guides progress correctly', () => {
  assert.deepEqual(LOST_STEPS.map(s => s.holder),[0,1,2,3,4,5,6,7,0,0]);
  assert.deepEqual(LOST_STEPS.map(s => s.guide),[0,0,0,1,2,3,4,5,6,7]);
  assert.deepEqual(LOST_STEPS[0].visible,[0]);
  assert.deepEqual(LOST_STEPS[1].visible,[0]);
  for(let i=2;i<10;i++) assert.ok(!LOST_STEPS[i].visible.includes(0));
  assert.deepEqual(LOST_STEPS[8].visible,[1,2,3,4,5,6,7]);
  assert.equal(LOST_STEPS[9].guide,7);
});
