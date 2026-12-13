import test from 'node:test';
import assert from 'node:assert/strict';
import { runScenario, sharedSessions } from './rig.js';

const files = { 'data.md': 'Example note, not a symbol.\n', 'x.ts': 'export const one = 1;\n' };
const call = path => ({ name: 'read', args: { path: `${path}:raw` } });

test('two live OMP processes in distinct projects publish one shared union before a reader opens SQLite', async () => {
  const paths = ['x.ts', 'data.md'];
  const { daily, weekly, report, runs } = await sharedSessions(paths.map(path => ({ files, steps: [[[call(path)]]] })));
  for (const [i, run] of runs.entries()) {
    assert.equal(run.requests[1][0].content.trim(), files[paths[i]].trim());
    assert.equal(run.results.length, 1);
    assert.equal(run.results[0].isError, false);
  }
  for (const published of [daily, weekly, report]) {
    assert.equal(published.totals.calls, 2);
    assert.equal(published.byRole.main.read, 2);
    assert.equal(published.byMode.observe.calls, 2);
    assert.equal(published.sessions, 2);
    assert.equal(published.relevant, 1);
    assert.deepEqual(published.totals, report.totals);
    assert.doesNotMatch(JSON.stringify(published), /Example note|export const|data\.md|x\.ts|call_1|scripted/);
  }
});

test('linked package: simultaneous fresh OMP sessions publish actual daily and weekly data without commands', async t => {
  const runs = await Promise.all(['x.ts', 'data.md'].map(path => runScenario({
    withExtension: 'linked', files, readReport: true, steps: [[[call(path)]]],
  })));
  for (const [i, run] of runs.entries()) {
    assert.equal(run.notices.filter(s => s.includes('Nav Lens')).length, 0);
    assert.equal(run.requests.length, 2);
    assert.equal(run.results.length, 1);
    assert.equal(run.results[0].isError, false);
    assert.equal(run.requests[1][0].content.trim(), files[i ? 'data.md' : 'x.ts'].trim());
    assert.ok(run.reports.some(s => /^daily-\d{4}-\d\d-\d\d\.json$/.test(s)));
    assert.ok(run.reports.some(s => /^weekly-\d{4}-\d\d-\d\d\.json$/.test(s)));
    assert.equal(run.report.byMode.observe.calls, 1);
    assert.equal(run.report.byRole.main.read, 1);
    assert.equal(run.report.relevant, i ? 0 : 1);
    assert.equal(run.report.totals.savedBytes ?? 0, 0);
    for (const published of [run.daily, run.weekly]) {
      assert.deepEqual(published.totals, run.report.totals);
      assert.doesNotMatch(JSON.stringify(published), /Example note|export const|data\.md|x\.ts|call_1|scripted/);
      assert.equal(published.analysis.decision, 'observe');
      assert.equal(published.analysis.regression, false);
      assert.match(published.analysis.reason, /выборк/);
    }
    assert.doesNotMatch(JSON.stringify(run.report), /Example note|export const|data\.md|x\.ts|call_1|scripted/);
    t.diagnostic(`linked ${i ? 'document' : 'code'}: ${run.reports.join(', ')}; calls=${run.report.totals.calls}; role=main; mode=${run.weekly.analysis.decision}`);
  }
});
