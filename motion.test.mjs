import test from 'node:test';
import assert from 'node:assert/strict';
import {relayMotion,routePoint,blocked,START_POSITIONS} from './motion.mjs';
test('Relay movement avoids obstacles and reaches the intended destination at all ten steps',()=>{
  for(let step=1;step<=9;step++){
    const {positions,action}=relayMotion(step);
    assert.ok(action.route.length>=2);
    assert.deepEqual(routePoint(action.route,0),action.route[0]);
    const end=routePoint(action.route,1);
    assert.ok(Math.hypot(end[0]-positions[action.mover][0],end[1]-positions[action.mover][1])<1e-8);
    for(let i=0;i<=200;i++)assert.equal(blocked(...routePoint(action.route,i/200)),false,`step ${step}, sample ${i}`);
  }
  assert.deepEqual(relayMotion(0).positions,START_POSITIONS);
  assert.deepEqual(relayMotion(9).positions[0],[4.05,-2.55]);
});
