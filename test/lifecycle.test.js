import assert from 'node:assert/strict';
import test from 'node:test';
import { runScenario } from './rig.js';

const model = 'nav-lens-rig/scripted';
const modelRoles = { default: model, smol: model, slow: model, tiny: model, task: model, judge: model, widget: model };
const prices = Array.from({ length: 24 }, (_, i) => `export const unitPrice${i} = lookUpPrice("product-${i}");`).join('\n');
const grep = { name: 'grep', args: { pattern: 'lookUpPrice', path: 'prices.ts' } };
const read = path => ({ name: 'read', args: { path: `${path}:raw` } });

function statuses(run) {
  return run.notices.filter(text => text.startsWith('Nav Lens · '));
}

function checkStatus(text, mode, count) {
  assert.match(text, new RegExp(`^Nav Lens · ${mode}\\b`));
  assert.match(text, new RegExp(`\\bgrep: ${count}\\b`));
}

test('real OMP: fork, new, switch and process resume isolate counters without rewriting saved grep results', async () => {
  const run = await runScenario({
    persistent: true, readReport: true, config: { modelRoles },
    files: {
      'prices.ts': prices, 'fork.ts': 'export const forkOnly = 1;',
      'new.ts': 'export const newOnly = 2;', 'restored.ts': 'export const restoredOnly = 3;',
    },
    steps: [
      '/nav-lens assist', [[grep], [grep]], '/nav-lens', { rpc: 'remember' },
      { rpc: 'fork' }, '/nav-lens', [[read('fork.ts')]], '/nav-lens assist',
      { rpc: 'new_session' }, '/nav-lens', [[read('new.ts')]], '/nav-lens assist',
      { rpc: 'restore' }, '/nav-lens', [[read('restored.ts')]], '/nav-lens assist',
      { rpc: 'restart' }, '/nav-lens', [[grep]], '/nav-lens',
    ],
  });
  for (const { rpc, success, data } of run.rpcResults) {
    assert.equal(success, true, rpc);
    assert.notEqual(data?.cancelled, true, rpc);
  }
  const notices = statuses(run);
  checkStatus(notices[1], 'assist', 2);
  assert.match(notices[1], /свёрнуто: [1-9]\d* Б/);
  for (const index of [2, 4, 6, 8]) {
    checkStatus(notices[index], 'observe', 0);
    assert.doesNotMatch(notices[index], /дубли:/);
  }
  checkStatus(notices.at(-1), 'observe', 1);

  assert.deepEqual(run.results.map(frame => [frame.toolName, frame.isError]), [
    ['grep', false], ['grep', false], ['read', false], ['read', false], ['read', false], ['grep', false],
  ]);
  const [first, second, fork, fresh, restored, resumed] = run.results;
  const full = first.result.content[0].text;
  assert.match(full, /unitPrice23/);
  assert.equal(first.result.details.matchCount, 24);
  assert.equal(second.result.content[0].text, full);
  assert.notEqual(first.toolCallId, second.toolCallId);
  const wireThrough = frame => run.requests.find(tools => tools.at(-1)?.tool_call_id === frame.toolCallId);
  const projected = wireThrough(second);
  assert.equal(projected[0].content, full);
  assert.ok(projected[1].content.length < full.length);
  const ids = frames => frames.map(frame => frame.toolCallId);
  for (const branch of [[first, second, fork], [fresh], [first, second, restored], [first, second, restored, resumed]]) {
    const tools = wireThrough(branch.at(-1));
    assert.deepEqual(tools.map(m => m.tool_call_id), ids(branch));
    assert.deepEqual(tools.map(m => m.content), branch.map(frame => frame.result.content[0].text));
  }
  for (const [messages, expected] of [
    [run.beforeRestart, [first, second, restored]], [run.messages, [first, second, restored, resumed]],
  ]) {
    const results = messages.filter(m => m.role === 'toolResult');
    assert.deepEqual(ids(results), ids(expected));
    assert.deepEqual(results.map(m => m.content), expected.map(frame => frame.result.content));
  }
  assert.equal(run.report.sessions, 3);
  assert.equal(run.report.relevant, 3);
  assert.equal(run.report.totals.calls, 6, 'neither copied history nor resume counts as new execution');
  assert.equal(run.report.byMode.assist.calls, 2);
  assert.equal(run.report.byMode.observe.calls, 4);
});

test('real OMP: consent expires at compaction and cannot survive restart or a fork', async () => {
  const long = Array.from({ length: 270 }, (_, i) => `export const price${i} = '${'item '.repeat(30)}';`).join('\n');
  const run = await runScenario({
    persistent: true, readReport: true,
    config: { modelRoles, compaction: { methodOrder: ['soft'], keepRecentTokens: 4096, autoContinue: false } },
    files: { 'first.ts': long, 'recent.ts': long, 'prices.ts': prices },
    steps: [[[read('first.ts')]], [[read('recent.ts')]], '/nav-lens adaptive', { rpc: 'compact' }, '/nav-lens',
      '/nav-lens adaptive', { rpc: 'fork' }, '/nav-lens', { rpc: 'remember' }, '/nav-lens adaptive',
      { rpc: 'restart' }, '/nav-lens', [[grep], [grep], [grep]], '/nav-lens week'],
  });
  const compact = run.rpcResults.find(r => r.rpc === 'compact');
  assert.ok(compact.success && compact.data.summary.trim() && compact.data.firstKeptEntryId);
  assert.ok(run.rpcResults.every(r => r.success && !r.data?.cancelled));
  assert.deepEqual(statuses(run).map(text => text.split(' · ')[1]),
    ['adaptive', 'observe', 'adaptive', 'observe', 'adaptive', 'observe', 'observe']);
  assert.equal(run.report.byMode.observe.calls, 5);
  assert.equal(run.report.totals.folds ?? 0, 0);
  assert.equal(run.report.totals.hints ?? 0, 0);
  for (const result of run.requests.at(-1).slice(-3)) assert.match(result.content, /unitPrice23/);
});

test('real OMP: committed soft compaction clears the projection snapshot, not mode or counters', async () => {
  // Separate turns and distinct paths keep the older turn eligible for summarization, not superseded-read pruning.
  const source = name => Array.from({ length: 260 }, (_, i) =>
    `export const ${name}${i} = [${Array.from({ length: 24 }, (_, j) => i * 24 + j).join(', ')}];`).join('\n');
  const run = await runScenario({
    persistent: true, readReport: true,
    config: { modelRoles, compaction: { methodOrder: ['soft'], keepRecentTokens: 4096, autoContinue: false } },
    files: { 'old.ts': source('oldItem'), 'recent.ts': source('recentItem'), 'prices.ts': prices },
    steps: [
      '/nav-lens assist', [[read('old.ts')]], [[read('recent.ts')]], [[grep], [grep]], '/nav-lens',
      { rpc: 'compact' }, '/nav-lens', [[grep]], '/nav-lens',
    ],
  });
  const compact = run.rpcResults.find(step => step.rpc === 'compact');
  assert.equal(compact.success, true);
  assert.ok(compact.data.summary.trim());
  assert.ok(compact.data.firstKeptEntryId);
  assert.ok(run.results.every(frame => !frame.isError));
  const oldId = run.results[0].toolCallId;
  assert.ok(run.requests.some(tools => tools.some(m => m.tool_call_id === oldId)));
  assert.ok(!run.requests.at(-1).some(m => m.tool_call_id === oldId), 'old turn is outside the live context');
  assert.match(run.requests.at(-1).at(-1).content, /unitPrice23/);
  const [, before, after, continued] = statuses(run);
  checkStatus(before, 'assist', 2);
  assert.match(before, /дубли: 1/);
  checkStatus(after, 'assist', 2);
  assert.doesNotMatch(after, /дубли:/);
  checkStatus(continued, 'assist', 3);
  assert.equal(run.report.sessions, 1);
  assert.equal(run.report.totals.read, 2);
  assert.equal(run.report.byMode.assist.grep, 3);
});

test('real OMP: Eval bridge reads a fixture without counting its output as a second direct result', async () => {
  const run = await runScenario({
    readReport: true, config: { modelRoles, eval: { js: true, py: false } },
    files: { 'nested.ts': 'export const вложеннаяЦена = 137;' },
    steps: [[[{ name: 'eval', args: {
      language: 'js', code: 'const r = await tool.read({path:"nested.ts:raw"}); print(typeof r === "string" ? r : r.text);',
    } }]]],
  });
  const cell = run.results.find(frame => frame.toolName === 'eval');
  assert.equal(cell.isError, false);
  assert.match(run.requests.at(-1).at(-1).content, /вложеннаяЦена = 137/);
  const { totals } = run.report;
  assert.equal(totals.calls, 1);
  assert.equal(totals.eval, 1);
  assert.equal(totals.nested, 1);
  assert.equal(totals.nestedErrors ?? 0, 0);
  assert.equal(totals.read ?? 0, 0);
  assert.equal(totals.bytes, Buffer.byteLength(cell.result.content[0].text));
});

test('real OMP: clear keeps mode but drops counters, off excludes subsequent work from both reports', async () => {
  const run = await runScenario({ files: { 'prices.ts': prices }, readReport: true, persistent: true,
    steps: ['/nav-lens assist', [[grep]], { rpc: 'clear_context' }, '/nav-lens', [[grep]],
      '/nav-lens off', [[grep], [grep]], '/nav-lens'] });
  assert.equal(run.results.length, 4);
  const notices = statuses(run);
  checkStatus(notices[1], 'assist', 0);
  checkStatus(notices.at(-1), 'off', 1);
  assert.equal(run.report.totals.grep, 2);
  assert.equal(run.report.sessions, 1);
  assert.equal(run.weekly.totals.grep, 2);
  assert.equal(run.daily.totals.folds ?? 0, 0);
});

for (const disabled of [false, true]) test(`real OMP: child read separated from parent; telemetry disabled=${disabled}`, async () => {
  // A blocking, unstructured project agent returns its answer before the parent resumes the same script.
  const task = { name: 'task', args: { context: 'Local fixture only.', tasks: [{
    agent: 'fixture', name: 'FixtureReader', task: 'Read child.ts and report the exported value.',
    solutionSpace: 'One literal value in one file.',
  }] } };
  const run = await runScenario({
    persistent: true, readReport: !disabled, disabled, config: { modelRoles, task: { structured: false } },
    files: {
      '.omp/agents/fixture.md': `---
name: fixture
description: Read a local fixture.
model: "@task"
blocking: true
tools: [read]
mcp: none
---
Use read on the assigned fixture and return its value.`,
      'main.ts': 'export const mainValue = 41;', 'child.ts': 'export const childValue = 73;',
    },
    steps: ['/nav-lens assist', [[read('main.ts')], [task], [read('child.ts')], 'The exported value is 73.']],
  });
  const delegation = run.results.find(frame => frame.toolName === 'task');
  assert.equal(delegation.isError, false);
  const [child] = delegation.result.details.results;
  assert.equal(child.exitCode, 0);
  assert.match(child.output, /The exported value is 73/);
  assert.ok(run.requests.some(tools => tools.some(m => m.content.includes('childValue = 73'))));
  assert.match(run.requests.at(-1).at(-1).content, /The exported value is 73/);
  if (disabled) {
    assert.match(statuses(run)[0], /NAV_LENS_DISABLED=1/);
    assert.deepEqual(run.reports, []);
    return;
  }
  const { byRole, byMode, totals, relevant } = run.report;
  assert.equal(byRole.main.calls, 2);
  assert.equal(byRole.main.read, 1);
  assert.equal(byRole.sub.calls, 1);
  assert.equal(byRole.sub.read, 1);
  assert.equal(byRole.sub.code, 1);
  assert.equal(byMode.assist.calls, 2);
  assert.equal(byMode.observe.read, 1);
  assert.equal(totals.calls, 3);
  assert.equal(totals.errors ?? 0, 0);
  assert.equal(relevant, 1, 'a subagent cannot qualify as an additional independent main session');
});
