import test from 'node:test';
import assert from 'node:assert/strict';
import { changedPatchKeys, varsValuesEqual } from '../src/core/graph/varsDelta.ts';

test('changedPatchKeys 过滤与旧值相同的 live/commit 重复补丁，避免伪造 varsChanged', () => {
  const prev = { valA: 25, valB: 8, sum: 33, nested: { x: 1 } };
  assert.deepEqual(changedPatchKeys(prev, { ...prev, valA: 25 }, ['valA']), []);
  assert.deepEqual(changedPatchKeys(prev, { ...prev, valA: 50 }, ['valA']), ['valA']);
  assert.deepEqual(changedPatchKeys(prev, { ...prev, nested: { x: 1 } }, ['nested']), []);
  assert.deepEqual(changedPatchKeys(prev, { ...prev, nested: { x: 2 } }, ['nested']), ['nested']);
  assert.equal(varsValuesEqual(NaN, NaN), true);
  assert.equal(varsValuesEqual('1', 1), false);
});