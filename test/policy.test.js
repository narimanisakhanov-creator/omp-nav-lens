import test from 'node:test';
import assert from 'node:assert/strict';
import { assess } from '../src/policy.js';

const report = { relevant: 30, totals: { calls: 1100, code: 1000, hooks: 1200, hookUs: 80000, candidates: 100, possibleBytes: 30000, bytes: 1000000, folds: 100, savedBytes: 30000 }, mainByMode: { observe: { calls: 600, errors: 18 }, assist: { calls: 500, errors: 15 } } };
test('even strong byte signals cannot authorize changes without independent quality and semantic evidence', () => {
  const result = assess(report);
  assert.equal(result.decision, 'observe');
  assert.equal(result.regression, false);
  assert.match(result.reason, /качеств/i);
  assert.match(assess({ ...report, relevant: 29 }).reason, /выборк/i);
  assert.match(assess({ ...report, totals: { ...report.totals, possibleBytes: 100 } }).reason, /эффект/i);
});
test('observed faults, hook cost and deteriorating tool outcomes veto assist independently', () => {
  for (const changes of [{ faults: 1 }, { slowHooks: 30 }, { hookUs: 3000000 }]) {
    assert.equal(assess({ ...report, totals: { ...report.totals, ...changes } }).regression, true);
  }
  assert.equal(assess({ ...report, mainByMode: { ...report.mainByMode, assist: { calls: 500, errors: 16 } } }).regression, true);
  assert.equal(assess({ relevant: 0, totals: {} }).regression, false);
});
