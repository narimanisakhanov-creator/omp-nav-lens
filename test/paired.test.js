import assert from 'node:assert/strict';
import test from 'node:test';
import { assertDuplicate, assertPrivate, pairedScenarios } from './rig.js';

// Labels and links to the required originals are part of the workload. Neither the
// extension's decisions nor equality of observed strings assigns a positive label.
function corpus() {
  const files = {};
  const source = (key, version) => Array.from({ length: 16 }, (_, i) =>
    `export const row${i} = ${key}("product-${i}", "${version}", "price in cents");`);
  function searches(prefix, count, kind = 'code') {
    return Array.from({ length: count }, (_, n) => {
      const key = `${prefix}${n}`, path = `${key}.${kind === 'notes' ? 'md' : 'ts'}`;
      const lines = kind === 'notes' ? Array.from({ length: 16 }, (_, i) => `${key}: условие доставки товара ${i} со склада`)
        : kind === 'short' ? [`export const ${key} = 42;`] : source(key, 'initial');
      files[path] = lines.join('\n');
      return { name: 'grep', args: { path, pattern: kind === 'empty' ? 'absentWord' : key },
        label: 'first', lines: kind === 'empty' ? [] : lines };
    });
  }
  const repeat = (rows, label) => rows.map(original => ({ ...original, label, original }));
  const read = path => ({ name: 'read', args: { path: `${path}:raw` }, label: 'read' });
  const short = searches('limit', 5, 'short'), notes = searches('shipping', 4, 'notes');
  const empty = searches('noStock', 2, 'empty');
  files['first.ts'] = files['second.ts'] = source('readPrice', 'initial').join('\n');
  const stock = searches('checkStock', 8), fence = searches('warehouse', 4);
  const catalog = searches('catalogPrice', 12), handoff = searches('nextOrder', 2);
  const aliases = repeat(catalog.slice(0, 2), 'differentQuery').map(row => ({
    ...row, args: { ...row.args, pattern: `(?:${row.args.pattern})` },
  }));
  // Same lookup in a fresh session has no previous result to reuse.
  const next = handoff.map(row => ({ ...row })), order = searches('orderPrice', 6);
  const recheck = repeat(next, 'exact');
  recheck[0].args = { ...recheck[0].args, i: 'Checking order again' }; // intent only, same search
  const old = searches('taxBand', 4);
  const changed = repeat(old, 'changedOutput').map(row => ({ ...row, lines: source(row.args.pattern, 'revised') }));
  const edit = { rpc: 'mutate', files: Object.fromEntries(changed.map(row => [row.args.path, row.lines.join('\n')])) };
  const failure = { name: 'bash', args: { command: "printf 'inventory_probe_failed\\n'; (exit 17)" },
    label: 'error', signal: 'inventory_probe_failed' };

  // Each outer array is a new user task. Batches inside a task are separate assistant turns.
  const tasks = [
    [
      [...short, ...notes, ...empty, read('first.ts')],
      [...repeat(short, 'short'), ...repeat(notes, 'nonCode'), ...repeat(empty, 'empty'), read('second.ts')],
    ],
    [
      stock, [...repeat(stock, 'exact'), ...fence],
      [{ name: 'bash', args: { command: 'printf warehouse_boundary' }, label: 'boundary', signal: 'warehouse_boundary' }],
      repeat(fence, 'afterBoundary'),
    ],
    [[...catalog, ...handoff], [...repeat(catalog, 'exact'), ...aliases]],
    [
      [...next, ...order, ...old], edit,
      [...recheck, ...repeat(order, 'exact'), ...changed],
      // Bash is a projection boundary. Keep both failures out of the labelled grep batches.
      [failure], [{ ...failure, original: failure }],
    ],
  ];
  // The carry-over control deliberately retains a prior task, including its folds.
  // Use distinct call objects: each pair has its own IDs, labels and execution ledger.
  const before = handoff.map(row => ({ ...row })), moved = repeat(before, 'newTask');
  return {
    independent: tasks.map(task => plan(files, [task])),
    transition: plan(files, [[before, repeat(before, 'exact')], [moved, repeat(moved, 'exact')]]),
  };
}

function plan(fixtures, steps) {
  // Include each initial request, all resends and the request eliciting each final answer.
  const calls = [], lengths = [], labels = {}, files = {};
  for (const task of steps) {
    lengths.push(calls.length);
    for (const batch of task) {
      if (!Array.isArray(batch)) continue; // fixture mutation between requests
      for (const row of batch) {
        if (row.name === 'grep') files[row.args.path] = fixtures[row.args.path];
        if (row.label === 'read') {
          const path = row.args.path.slice(0, -4);
          files[path] = fixtures[path];
        }
        row.id = `call_${calls.length + 1}`;
        calls.push(row);
        labels[row.label] = (labels[row.label] ?? 0) + 1;
      }
      lengths.push(calls.length);
    }
  }
  const consentRequests = steps[0].filter(Array.isArray).length + 1;
  const consentCalls = lengths[consentRequests - 1];
  const consentPairs = calls.slice(0, consentCalls).filter(row => row.label === 'exact').length;
  return { files, steps, calls, lengths, labels, consentRequests, consentCalls, consentPairs };
}

function singleText(content, where) {
  assert.ok(Array.isArray(content) && content.length === 1 && content[0].type === 'text' &&
    typeof content[0].text === 'string' && content[0].text.length > 0, where);
  return content[0].text;
}

function originals(mode, run, { calls, files }) {
  const frames = new Map(run.results.map(frame => [frame.toolCallId, frame]));
  const history = run.messages.filter(m => m.role === 'toolResult');
  assert.equal(run.results.length, calls.length);
  assert.equal(frames.size, calls.length);
  assert.equal(history.length, calls.length);
  const output = new Map();
  let errors = 0;
  for (const [i, row] of calls.entries()) {
    const where = `${mode} execution ${i + 1} (${row.label})`;
    const frame = frames.get(row.id), saved = history[i];
    assert.ok(frame && !frame.parentToolCallId && frame.toolName === row.name, where);
    assert.equal(frame.isError, row.label === 'error', where);
    if (frame.isError) errors++;
    const text = singleText(frame.result.content, where);
    assert.ok(saved.toolCallId === row.id && saved.toolName === row.name && saved.isError === frame.isError &&
      singleText(saved.content, where) === text, `${where}: original history`);
    if (row.name === 'grep') {
      if (row.lines.length) {
        assert.ok(frame.result.details?.matchCount === row.lines.length && frame.result.details.truncated === false &&
          row.lines.every(line => text.includes(line)), where);
        const bytes = Buffer.byteLength(text);
        assert.ok(row.lines.length === 1 ? bytes < 768 : bytes >= 768 && bytes <= 16384, where);
      } else assert.ok(/No matches found/i.test(text), where);
    } else if (row.label === 'read') assert.ok(text.trim() === files[row.args.path.slice(0, -4)], where);
    else {
      assert.ok(text.includes(row.signal), where);
      if (row.label === 'error') {
        assert.ok(frame.result.details?.exitCode === 17 || /(?:exit|code|status)[:= ]+17\b/i.test(text),
          `${where}: expected exit code 17`);
      }
    }
    if (row.original) assert.equal(text === output.get(row.original), row.label !== 'changedOutput', where);
    output.set(row, text);
  }
  return { output, errors, history: history.length };
}

function checkPrivacy(mode, run, { calls, files }) {
  const controls = new Set(Object.keys(files));
  for (const text of Object.values(files)) for (const line of text.split('\n')) controls.add(line);
  for (const { name, args, lines, signal } of calls) {
    if (name === 'read') controls.add(args.path.slice(0, -4));
    if (signal) controls.add(signal);
    for (const value of Object.values(args)) controls.add(value);
    for (const line of lines ?? []) controls.add(line); // includes post-mutation text
  }
  assertPrivate(mode, run, controls);
}

const modes = ['baseline', 'observe', 'assist', 'adaptive'];
const statusHint = 'Nav Lens: check the actual status and new evidence before retrying.';

function audit(mode, run, plan, baseline) {
  const { calls, lengths, consentRequests, consentCalls, consentPairs } = plan;
  const { output, errors, history } = originals(mode, run, plan);
  assert.deepEqual(run.messages.filter(m => m.role === 'user').map(m => m.content),
    plan.steps.map((_, i) => [{ type: 'text', text: `Scenario ${i + 1}` }]));
  assert.ok(!JSON.stringify(run.messages).includes('Nav Lens:'), `${mode}: history injection`);
  if (run !== baseline) {
    // Compare the entire saved conversation, excluding volatile per-message timing/usage.
    assert.equal(run.messages.length, baseline.messages.length);
    for (const [i, message] of run.messages.entries()) {
      const other = baseline.messages[i];
      assert.ok(message.role === other.role && JSON.stringify(message.content) === JSON.stringify(other.content),
        `saved message ${i + 1} differs between modes`);
    }
  }
  if (mode === 'baseline') {
    assert.deepEqual(run.reports, []);
    assert.ok(!run.notices.some(s => s.includes('Nav Lens')));
  } else {
    checkPrivacy(mode, run, plan);
    const statuses = run.notices.filter(message => message.startsWith('Nav Lens · '));
    const end = mode === 'adaptive' ? 'observe' : mode;
    assert.equal(statuses.length, 2);
    assert.ok(statuses.every((s, i) => s.startsWith(`Nav Lens · ${i ? end : mode} ·`) && !s.includes('Мониторинг: ошибка')),
      `${mode}: unexpected consent state before or after the tasks`);
    assert.ok(run.weekly?.mainByMode?.[mode], `${mode}: no published main-agent totals`);
    const stats = run.weekly.mainByMode[mode];
    assert.equal(run.weekly.totals.calls, run.results.length);
    assert.equal(stats.calls, mode === 'adaptive' ? consentCalls : run.results.length);
    if (mode === 'adaptive') {
      assert.equal(run.weekly.mainByMode.observe?.calls ?? 0, calls.length - consentCalls);
      assert.equal(stats.candidates ?? 0, consentPairs);
    }
    assert.equal(run.weekly.sessions, 1);
    assert.equal(stats.errors ?? 0, errors);
    assert.equal(run.weekly.totals.errors ?? 0, errors);
    assert.equal(run.weekly.totals.faults ?? 0, 0);
  }
  assert.equal(run.requests.length, lengths.length);
  assert.equal(run.measurements.length, lengths.length);
  assert.equal(run.toolMs.length, calls.length);
  assert.ok(run.rpcMs > 0);
  const marked = new Set(), tokens = {};
  const encodings = Object.keys(baseline.measurements[0].encodings);
  let payloadBytes = 0, presentations = 0, markers = 0, falseFolds = 0, missed = 0, losses = 0, hints = 0, hintBytes = 0;
  for (const [i, count] of lengths.entries()) {
    const m = run.measurements[i], tools = run.requests[i], reference = baseline.measurements[i];
    const where = `${mode} request ${i + 1}`;
    const active = mode === 'adaptive' && i < consentRequests;
    if (m.hints) {
      // Only a one-shot advisory on the second intentional failure can be outside the envelope.
      assert.ok(active && i === lengths.length - 1 && calls.at(-1).original?.label === 'error', where);
      assert.equal(m.hints, 1, where);
      assert.ok(m.advisory === statusHint, `${where}: unexpected advisory or scenario data`);
      hints++;
      hintBytes += Buffer.byteLength(statusHint);
    } else assert.equal(m.hints, 0, where);
    assert.equal(tools.length, count, where);
    assert.equal(m.calls.length, count, where);
    assert.ok(m.envelopeHash === reference.envelopeHash, `${where}: request changed outside audited content`);
    assert.ok(m.payloadBytes > 0 && m.payloadBytes <= reference.payloadBytes * 1.1, `${where}: request bytes`);
    assert.deepEqual(Object.keys(m.encodings).sort(), encodings.slice().sort(), where);
    payloadBytes += m.payloadBytes;
    for (const name of encodings) {
      assert.ok(m.encodings[name] > 0 && m.encodings[name] <= reference.encodings[name] * 1.1, `${where}: ${name}`);
      tokens[name] = (tokens[name] ?? 0) + m.encodings[name];
    }
    const before = markers;
    const shown = new Map();
    for (const [j, tool] of tools.entries()) {
      const row = calls[j], call = m.calls[j], text = output.get(row);
      const at = `${where} result ${j + 1} (${row.label})`;
      assert.ok(call.id === row.id && tool.tool_call_id === row.id && call.name === row.name, at);
      assert.deepEqual(call.args, row.args, at);
      const expected = (mode === 'assist' || active) && row.label === 'exact';
      const folded = typeof tool.content === 'string' && tool.content.startsWith('[Nav Lens: exact duplicate');
      if (folded) {
        markers++;
        marked.add(row.id);
        if (!expected) falseFolds++;
        else assertDuplicate(tool.content, row.original.args, at);
        // A matching original in history or in some other request is not sufficient.
        if (shown.get(row.original) !== text || text !== baseline.requests[i][j].content ||
            Buffer.byteLength(tool.content) >= Buffer.byteLength(text)) losses++;
      } else {
        if (expected) missed++;
        if (tool.content !== text || tool.content !== baseline.requests[i][j].content) losses++;
      }
      shown.set(row, tool.content);
      presentations++;
    }
    if (before === markers && !m.hints) assert.equal(m.payloadHash, reference.payloadHash, `${where}: changed full body`);
  }
  const totals = run.weekly?.totals, ledger = run.weekly?.adaptive?.byMode[mode];
  if (mode !== 'baseline') {
    assert.equal(totals.candidates ?? 0, plan.labels.exact ?? 0, `${mode}: eligible calls`);
    assert.equal(totals.folds ?? 0, marked.size, `${mode}: recorded folds`);
    assert.equal(totals.hints ?? 0, hints, `${mode}: recorded advisories`);
    assert.ok(ledger, `${mode}: no strategy counters`);
    if (mode === 'adaptive') {
      assert.equal(ledger.grep_candidates ?? 0, consentPairs);
      assert.equal(ledger.grep_actions ?? 0, marked.size);
      assert.equal(ledger.retry_actions ?? 0, hints);
      assert.equal(ledger.retry_hintBytes ?? 0, hintBytes);
      assert.equal(ledger.retry_unknown ?? 0, hints, 'no successful recovery inferred from silence');
      assert.equal(ledger.retry_improved ?? 0, 0);
    }
  }
  const batchMs = run.measurements.flatMap(m => m.batchMs == null ? [] : [m.batchMs]);
  assert.equal(batchMs.length, lengths.length - plan.steps.length);
  return { calls: run.results.length, intendedErrors: errors, history, requests: run.requests.length, presentations,
    ...(totals && { sessions: run.weekly.sessions, modeCalls: run.weekly.mainByMode[mode].calls,
      candidates: totals.candidates ?? 0, folds: totals.folds ?? 0, grepGuards: ledger.grep_guards ?? 0,
      retryGuards: ledger.retry_guards ?? 0 }),
    markedCalls: marked.size, markers, falseFolds, missed, losses, hints, hintBytes, payloadBytes, tokens,
    timing: { toolMs: run.toolMs, batchMs, rpcMs: [run.rpcMs] } };
}

function add(totals, values) {
  for (const [name, n] of Object.entries(values)) totals[name] = (totals[name] ?? 0) + n;
}

function latency(samples, reference) {
  assert.ok(samples.length && samples.every(n => Number.isFinite(n) && n >= 0));
  samples.sort((a, b) => a - b);
  const percentile = p => Number(samples[Math.ceil(samples.length * p) - 1].toFixed(3));
  const p95 = percentile(0.95);
  if (reference) assert.equal(samples.length, reference.n);
  // External wall time includes host scheduling; it is not extension CPU time.
  const disposition = !reference ? 'baseline' : samples.length < 3 ? 'insufficient'
    : p95 > reference.p95 * 1.25 && p95 > reference.p95 + 5 ? 'review' : 'within';
  return { n: samples.length, p50: percentile(0.5), p95, total: Math.round(samples.reduce((a, b) => a + b)), disposition };
}

async function measure(t, group, plans) {
  const result = { scope: 'full-request-json', group, pairs: plans.length, tasks: 0, labels: {} };
  for (const mode of modes) result[mode] = { tokens: {}, timing: { toolMs: [], batchMs: [], rpcMs: [] } };
  for (const [index, task] of plans.entries()) {
    const pair = await pairedScenarios(task, runs => Object.fromEntries(modes.map(mode =>
      [mode, audit(mode, runs[mode], task, runs.baseline)])));
    result.tasks += task.steps.length;
    add(result.labels, task.labels);
    for (const mode of modes) {
      const { tokens, timing, ...counts } = pair[mode], total = result[mode];
      if (total.calls) assert.deepEqual(Object.keys(tokens).sort(), Object.keys(total.tokens).sort());
      add(total.tokens, tokens);
      add(total, counts);
      for (const [name, values] of Object.entries(timing)) total.timing[name].push(...values);
      assert.equal(counts.intendedErrors, task.labels.error ?? 0, `${group} pair ${index + 1} ${mode}: tool errors`);
    }
  }
  for (const mode of modes) {
    const run = result[mode];
    for (const [name, samples] of Object.entries(run.timing)) {
      run.timing[name] = latency(samples, mode === 'baseline' ? null : result.baseline.timing[name]);
    }
    assert.equal(run.falseFolds, 0);
    assert.equal(run.missed, 0);
    assert.equal(run.losses, 0);
    assert.equal(run.calls, result.baseline.calls);
  }
  assert.equal(result.baseline.markedCalls, 0);
  assert.equal(result.observe.markedCalls, 0);
  assert.equal(result.assist.markedCalls, result.labels.exact);
  assert.equal(result.adaptive.markedCalls, plans.reduce((sum, p) => sum + p.consentPairs, 0));
  assert.ok(result.assist.markers > result.assist.markedCalls, 'check replayed as well as first presentations');
  t.diagnostic(JSON.stringify(result));
  return result;
}

const { independent, transition } = corpus();

test('real OMP: independent pairs preserve all results or their exact originals in each full request', async t => {
  const result = await measure(t, 'independent', independent);
  for (const mode of modes) {
    assert.equal(result[mode].calls, 103);
    assert.equal(result[mode].intendedErrors, 2, 'include repeated real tool failures');
  }
  assert.equal(result.adaptive.markedCalls, result.labels.exact);
  assert.ok(result.adaptive.markers > result.adaptive.markedCalls, 'replayed adaptive folds');
});

test('real OMP: a new user task cannot reuse older originals even when they are still visible', async t => {
  const { assist, adaptive } = await measure(t, 'transition', [transition]);
  assert.equal(assist.markedCalls, 4);
  assert.equal(adaptive.markedCalls, 2);
  assert.equal(adaptive.markers, 2, 'the second user task must see every previous original');
});
