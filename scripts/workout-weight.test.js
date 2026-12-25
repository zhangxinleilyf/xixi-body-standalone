import test from 'node:test';
import assert from 'node:assert/strict';
import { KG_PER_LB, weightToKg, weightInput, changeWeightInput, shownWeight } from '../web/workout-weight.js';

test('lb inputs preserve the exact canonical kilogram value', () => {
  const entered = changeWeightInput('100', 'lb');
  assert.equal(entered.kg, 100 * KG_PER_LB);
  assert.equal(shownWeight(entered, 'lb'), '100');
  assert.equal(shownWeight(entered, 'kg'), '45.359');
  assert.equal(weightToKg('0', 'lb'), 0);
  assert.equal(weightToKg('30.5', 'kg'), 30.5);
  assert.equal(weightToKg('', 'lb'), '');
});

test('toggling units or copying a recorded set preserves kg instead of reinterpreting it', () => {
  const existing = weightInput(100, 'kg');
  assert.equal(shownWeight(existing, 'lb'), '220.462');
  assert.equal(shownWeight(existing, 'kg'), '100');
  assert.equal(existing.kg, 100);
  const copied = weightInput(weightToKg('135', 'lb'), 'lb');
  assert.equal(shownWeight(copied, 'lb'), '135');
  assert.equal(copied.kg, 135 * KG_PER_LB);
});
