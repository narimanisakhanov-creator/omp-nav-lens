import assert from 'node:assert/strict';
import test from 'node:test';
import { assertDuplicate, assertPrivate, pairedScenarios, runScenario } from './rig.js';

const enable = '/nav-lens adaptive', status = '/nav-lens';
const read = path => ({ name: 'read', args: { path } });
const source = 'export const subtotal = 41;\nexport const total = subtotal + 1;';
const files = { 'calc.ts': source }, calc = read('calc.ts');
const pathHint = 'Nav Lens: check the path and working directory before retrying.';
const readHint = n => `Nav Lens: read result #${n} is still visible and unchanged. Reuse it unless a fresh check is required.`;
const text = frame => frame.result.content[0].text;
const stats = run => run.weekly.adaptive.byMode.adaptive;
const users = messages => messages.filter(m => m.role === 'user').map(m => m.content);
const prompts = n => Array.from({ length: n }, (_, i) => [{ type: 'text', text: `Scenario ${i + 1}` }]);

function modes(run, expected) {
  const notices = run.notices.filter(s => s.startsWith('Nav Lens · '));
  assert.deepEqual(notices.map(s => s.split(' · ')[1]), expected);
  assert.ok(notices.every(s => !s.includes('Мониторинг: ошибка')));
}

// The saved transcript is authoritative even when OMP itself prunes an earlier read on the wire.
function history(run, calls, tasks) {
  assert.deepEqual(users(run.messages), prompts(tasks));
  assert.ok(!JSON.stringify(run.messages).includes('Nav Lens:'), 'no hint or marker in saved history');
  const saved = run.messages.filter(m => m.role === 'toolResult');
  assert.equal(saved.length, calls.length);
  assert.equal(run.results.length, calls.length);
  const frames = new Map(run.results.map(f => [f.toolCallId, f]));
  return calls.map(({ name }, i) => {
    const id = `call_${i + 1}`, frame = frames.get(id), result = saved[i];
    assert.ok(frame && !frame.parentToolCallId && frame.toolName === name, id);
    assert.equal(result.toolCallId, id);
    assert.equal(result.toolName, name);
    assert.equal(result.isError, frame.isError);
    // get_messages can prune an old read at turn end. The paired run below
    // requires the identical host mutation at the identical message index.
    if (name === 'read' && result.content[0]?.text === '[Superseded by a newer read of this file]') {
      assert.ok(saved.slice(i + 1).some((later, j) => later.toolName === 'read' &&
        calls[i + j + 1].args.path === calls[i].args.path));
      assert.deepEqual(result.content, [{ type: 'text', text: '[Superseded by a newer read of this file]' }]);
    } else assert.deepEqual(result.content, frame.result.content);
    return frame;
  });
}

function delivery(run, expected, strategy) {
  assert.equal(run.measurements.length, expected.length);
  let actions = 0, bytes = 0;
  for (const [i, hint] of expected.entries()) {
    const m = run.measurements[i], where = `model request ${i + 1}`;
    assert.equal(m.hints, Number(Boolean(hint)), where);
    if (!hint) continue;
    if (hint.startsWith('Nav Lens: read result #')) {
      const ordinal = s => /^Nav Lens: read result #(\d+)\b/.exec(s)?.[1];
      assert.equal(ordinal(m.advisory), ordinal(hint), `${where}: original position differs from host`);
    }
    assert.ok(m.advisory === hint, `${where}: unexpected advisory`);
    bytes += Buffer.byteLength(m.advisory);
    actions++;
  }
  assert.equal(run.weekly.totals.hints ?? 0, actions);
  if (strategy) {
    assert.equal(stats(run)[`${strategy}_actions`] ?? 0, actions);
    assert.equal(stats(run)[`${strategy}_hintBytes`] ?? 0, bytes);
  }
}

// Check the actual model input after each batch, not merely invocation of the context hook.
function transcript(run, tasks, folds = {}) {
  const calls = tasks.flat(2), frames = history(run, calls, tasks.length);
  let request = 0, count = 0;
  for (const task of tasks) {
    for (let turn = 0; turn <= task.length; turn++, request++) {
      const batch = turn ? task[turn - 1] : [];
      count += batch.length;
      const tools = run.requests[request], sent = run.measurements[request].calls;
      const ids = tools.map(m => m.tool_call_id);
      assert.deepEqual(sent.map(c => c.id), ids);
      const visible = frames.slice(0, count).map(f => f.toolCallId);
      // Earlier host evictions are checked against the exact no-extension request below.
      assert.deepEqual(ids, visible.filter(id => ids.includes(id)));
      assert.deepEqual(ids.slice(ids.length - batch.length), visible.slice(count - batch.length));
      for (const [i, id] of ids.entries()) {
        const index = visible.indexOf(id), call = calls[index];
        assert.deepEqual(sent[i], { id, name: call.name, args: call.args });
        const original = folds[request]?.[id];
        if (original) {
          const first = ids.indexOf(original), full = text(frames[index]);
          assert.ok(first >= 0 && first < i && tools[first].content === full);
          assertDuplicate(tools[i].content, call.args, id);
          assert.ok(Buffer.byteLength(tools[i].content) < Buffer.byteLength(full));
        } else if (call.name === 'read' && tools[i].content === '[Superseded by a newer read of this file]') {
          assert.ok(index < count - batch.length && run.hostPruned[request].includes(id));
        } else assert.ok(tools[i].content === text(frames[index]), `request ${request + 1} ${id}`);
      }
    }
  }
  assert.equal(run.requests.length, request);
  return frames;
}

function checkReport(run, files) {
  assert.equal(run.weekly.totals.calls, run.results.length);
  assert.equal(run.weekly.totals.faults ?? 0, 0);
  assertPrivate('adaptive', run, Object.keys(files));
}

// Only the explicitly scheduled extension commands differ. Measure real host pruning,
// including on resends after a hint, rather than permitting an arbitrary subsequence.
async function adaptive(files, steps, { persistent = false, folds = {} } = {}) {
  return pairedScenarios({ files, steps: steps.filter(step => typeof step !== 'string'), adaptiveSteps: steps,
    modes: ['baseline', 'adaptive'], tokenize: false, persistent }, ({ baseline, adaptive: run }) => {
    checkReport(run, files);
    assert.deepEqual(baseline.reports, []);
    assert.equal(baseline.measurements.length, run.measurements.length);
    assert.equal(baseline.results.length, run.results.length);
    assert.deepEqual(run.rpcResults.map(r => [r.rpc, r.success]), baseline.rpcResults.map(r => [r.rpc, r.success]));
    assert.equal(baseline.messages.length, run.messages.length);
    for (const [i, saved] of baseline.messages.entries()) {
      const actual = run.messages[i];
      assert.ok(actual.role === saved.role && JSON.stringify(actual.content) === JSON.stringify(saved.content),
        `saved message ${i + 1} differs from host`);
    }
    for (const [i, control] of baseline.measurements.entries()) {
      const where = `model request ${i + 1}`;
      assert.equal(control.hints, 0, where);
      assert.equal(run.measurements[i].envelopeHash, control.envelopeHash, `${where}: envelope differs from host`);
      const original = baseline.requests[i], actual = run.requests[i];
      assert.equal(actual.length, original.length, `${where}: different eviction count`);
      for (const [j, tool] of original.entries()) {
        const id = tool.tool_call_id;
        assert.equal(actual[j].tool_call_id, id, `${where}: different eviction`);
        if (folds[i]?.[id]) {
          const first = original.findIndex(row => row.tool_call_id === folds[i][id]);
          assert.ok(first >= 0 && first < j && original[first].content === tool.content, `${where}: no original in host request`);
        } else assert.ok(actual[j].content === tool.content, `${where}: ${id} differs from host`);
      }
    }
    // Expose only the verified tool IDs for independently deriving hint references.
    run.hostIds = baseline.requests.map(tools => tools.map(m => m.tool_call_id));
    run.hostPruned = baseline.requests.map(tools => tools.filter(m =>
      m.content === '[Superseded by a newer read of this file]').map(m => m.tool_call_id));
    const results = new Map(run.results.map(frame => [frame.toolCallId, frame.result.content]));
    assert.equal(results.size, baseline.results.length);
    for (const frame of baseline.results) assert.deepEqual(results.get(frame.toolCallId), frame.result.content);
    return run;
  });
}

test('real OMP: one grep pair stays whole, two qualify together, withdrawing consent restores the entire request', async () => {
  const rows = Array.from({ length: 24 }, (_, i) => `export const quantity${i} = calculateAmount(${i});`).join('\n');
  const [a, b] = ['cart.ts', 'stock.ts'].map(path => ({ name: 'grep', args: { pattern: 'calculateAmount', path } }));
  const first = [[a, b], [a], [b]], next = [[a, b], [a, b]];
  const folds = { 3: { call_3: 'call_1', call_4: 'call_2' } };
  const run = await adaptive({ 'cart.ts': rows, 'stock.ts': rows },
    [enable, first, status, enable, '/nav-lens observe', next, status], { folds });
  modes(run, ['adaptive', 'observe', 'adaptive', 'observe', 'observe']);
  const frames = transcript(run, [first, next], folds);
  assert.ok(frames.every(f => !f.isError && f.result.details.matchCount === 24 && text(f).includes('quantity23')));
  delivery(run, [null, null, null, null, null, null, null]);
  assert.equal(stats(run).grep_candidates, 2);
  assert.equal(stats(run).grep_guards, 1, 'guard the first pair before admitting the complete request');
  assert.equal(stats(run).grep_actions, 2);
  assert.equal(run.weekly.mainByMode.observe.calls, 4);
});

test('real OMP B: an exact full read is still present, yields one advisory and cannot prompt again for that fact', async () => {
  const task = [[calc], [calc], [calc]], next = [[calc], [calc]];
  const run = await adaptive(files, [enable, task, status, next, status, enable, next, status]);
  modes(run, ['adaptive', 'observe', 'observe', 'adaptive', 'observe']);
  const frames = transcript(run, [task, next, next]);
  assert.ok(frames.every(f => !f.isError && f.result.details.displayContent.text === source &&
    (text(f) === source || text(f).startsWith(`${source}\n\n[You have received this identical output `))));
  assert.equal(frames[0].result.details.totalLines, 2);
  // Evidence cannot cross user tasks; ordinals count all tool results still on the wire.
  assert.deepEqual(run.hostIds[2], ['call_1', 'call_2']);
  const position = run.hostIds[9].indexOf('call_6') + 1;
  assert.ok(position > 0, 'fresh original absent from host request');
  delivery(run, [null, null, readHint(1), null, null, null, null, null, null, readHint(position)], 'read');
  assert.equal(stats(run).read_repeated, 1);
  assert.equal(stats(run).read_unknown, 1);
  assert.equal(stats(run).read_improved ?? 0, 0);
  assert.equal(run.weekly.mainByMode.observe.calls, 2);
});

test('real OMP C: two missing reads deliver path guidance; ending the task is not a successful retry', async () => {
  const missing = read('absent-price-fixture.ts'), task = [[missing], [missing]];
  const run = await adaptive({}, [enable, task, status]);
  modes(run, ['adaptive', 'observe']);
  const frames = transcript(run, [task]);
  assert.ok(frames.every(f => f.isError && /not found|does not exist|ENOENT/i.test(text(f))));
  delivery(run, [null, null, pathHint], 'retry');
  assert.equal(stats(run).outcome_failure, 2);
  assert.equal(stats(run).retry_unknown, 1);
  assert.equal(stats(run).retry_improved ?? 0, 0);
  assertPrivate('missing', run, [missing.args.path]);
});

test('real OMP D: a known Python source and wrong symbol line give a verified location, then a successful reference', {
  skip: process.env.NAV_LENS_PYTHON !== '1' && 'set NAV_LENS_PYTHON=1 with pyright on PATH',
}, async () => {
  const code = 'import prices\nprice = prices.look_up_price()\nquantity = 2';
  const reference = line => ({ name: 'lsp', args: { action: 'references', file: 'order.py', line, symbol: 'look_up_price' } });
  const task = [[read('order.py:raw')], [reference(3)], [reference(2)]];
  const run = await adaptive({ 'pyrightconfig.json': '{}', 'prices.py': 'def look_up_price():\n    return 32', 'order.py': code },
    [enable, task, status]);
  const [opened, wrong, fixed] = transcript(run, [task]);
  assert.equal(text(opened).trim(), code);
  assert.equal(wrong.result.details.success, false);
  assert.match(text(wrong), /Symbol "look_up_price" not found on line 3/);
  assert.equal(fixed.result.details.success, true);
  assert.match(text(fixed), /order\.py:2:/);
  delivery(run, [null, null, 'Nav Lens: verify line 2, occurrence 1 against the current source before a new read-only LSP lookup.', null], 'lsp');
  assert.equal(stats(run).lsp_improved, 1);
  assert.equal(stats(run).outcome_failure, 1);
  assert.equal(run.weekly.totals.lspErrors, 1);
  assertPrivate('python', run, [code, 'look_up_price']);
});

test('real OMP D: fresh references in nested TS, TSX and JS projects use only the current file', {
  skip: process.env.NAV_LENS_TYPESCRIPT !== '1' && 'set NAV_LENS_TYPESCRIPT=1 with typescript-language-server on PATH',
}, async () => {
  const inputs = {}, steps = [];
  for (const ext of ['ts', 'tsx', 'js']) {
    const file = `${ext}/order.${ext}`;
    inputs[`${ext}/tsconfig.json`] = JSON.stringify({ compilerOptions: { allowJs: true, jsx: 'preserve' } });
    inputs[`${ext}/prices.ts`] = 'export function lookUpPrice() { return 32; }';
    inputs[file] = "import * as prices from './prices';\nconst price = prices.lookUpPrice();\nconst count = 2;";
    const reference = line => ({ name: 'lsp', args: { action: 'references', file, line, symbol: 'lookUpPrice' } });
    steps.push(enable, [[read(`${file}:raw`)], [reference(3)], [reference(2)]], status);
  }
  const run = await adaptive(inputs, steps);
  const frames = transcript(run, steps.filter(Array.isArray));
  for (const [index, ext] of ['ts', 'tsx', 'js'].entries()) {
    const [opened, wrong, fixed] = frames.slice(index * 3, index * 3 + 3);
    assert.equal(text(opened).trim(), inputs[`${ext}/order.${ext}`]);
    assert.equal(wrong.result.details.success, false);
    assert.match(text(wrong), /Symbol "lookUpPrice" not found on line 3/);
    assert.equal(fixed.result.details.success, true);
    assert.ok(text(fixed).includes(`order.${ext}:2:`));
  }
  const advice = 'Nav Lens: verify line 2, occurrence 1 against the current source before a new read-only LSP lookup.';
  delivery(run, Array(3).fill([null, null, advice, null]).flat(), 'lsp');
  assert.equal(stats(run).lsp_improved, 3);
});
test('real OMP: a truncated read needs all missing ranges, not a reuse hint', async () => {
  const lines = Array.from({ length: 2200 }, (_, i) => `export const amount${i} = ${i};`);
  const task = [[read('long.ts:raw')]];
  for (let start = 301; start <= lines.length; start += 300) {
    task.push([read(`long.ts:${start}-${Math.min(start + 299, lines.length)}:raw`)]);
  }
  const run = await adaptive({ 'long.ts': lines.join('\n') }, [enable, task, status]);
  const frames = transcript(run, [task]);
  assert.ok(frames[0].result.details.truncation);
  assert.match(text(frames[0]), /Showing lines 1-300 of 2200/);
  for (const [i, frame] of frames.entries()) {
    assert.equal(frame.isError, false);
    const expected = lines.slice(i * 300, (i + 1) * 300).join('\n');
    assert.ok(i === 0 ? text(frame).includes(expected) : text(frame).trimEnd() === expected, `source chunk ${i + 1}`);
  }
  delivery(run, Array(task.length + 1).fill(null), 'read');
  assert.ok(stats(run).outcome_partial >= 1);
});

test('real OMP #23834: after shortening the source EOF is a failure, and only the host may evict an older read', async () => {
  const path = 'shrinking.ts', range = read(`${path}:3-5`);
  const initial = Array.from({ length: 8 }, (_, i) => `export const quantity${i} = ${i};`).join('\n');
  const task = [[range], [range], [range]], mutation = { rpc: 'mutate', files: { [path]: 'export const quantity0 = 0;' } };
  const run = await adaptive({ [path]: initial }, [enable, [task[0], mutation, ...task.slice(1)], status]);
  const [before, ...after] = transcript(run, [task]);
  assert.equal(run.rpcResults.filter(r => r.rpc === 'mutate' && r.success).length, 1);
  assert.match(text(before), /quantity4/);
  for (const frame of after) {
    assert.equal(frame.isError, false, 'host EOF is a semantic failure, not a transport error');
    assert.match(text(frame), /Line 3 is beyond end of file \(1 lines? total\)/i);
  }
  const both = ['call_2', 'call_3'].every(id => run.hostIds.at(-1).includes(id));
  delivery(run, [null, null, null, both ? pathHint : null], 'retry');
  assert.equal(stats(run).outcome_failure, 2);
  assert.equal(stats(run).retry_improved ?? 0, 0);
  assert.equal(stats(run).retry_unknown ?? 0, Number(both));
});

test('real OMP: a failed append may already have taken effect; inspect the disposable file without replaying it', async () => {
  const append = { name: 'bash', args: { command: "printf 'x' >> disposable.txt; (exit 17)" } };
  const task = [[append], [read('disposable.txt:raw')]];
  const run = await adaptive({ 'disposable.txt': '' }, [enable, task, status]);
  const [failed, checked] = transcript(run, [task]);
  assert.equal(failed.isError, true);
  assert.ok(failed.result.details?.exitCode === 17 || /(?:exit|code|status)[:= ]+17\b/i.test(text(failed)));
  assert.equal(checked.isError, false);
  assert.equal(text(checked).trim(), 'x');
  delivery(run, [null, 'Nav Lens: verify the effect and final status before attempting another change.', null], 'retry');
  assert.equal(stats(run).outcome_unknown, 1);
  assert.equal(stats(run).outcome_success, 1);
  assert.equal(stats(run).retry_unknown, 1);
  assert.equal(stats(run).retry_improved ?? 0, 0);
  assertPrivate('append', run, [append.args.command]);
});

test('real OMP: process restart/resume restores original messages, never pending consent or old guidance', async () => {
  const task = [[calc], [calc]];
  const run = await adaptive(files, [enable, task, status, enable, { rpc: 'remember' }, { rpc: 'restart' }, status, task, status],
    { persistent: true });
  modes(run, ['adaptive', 'observe', 'adaptive', 'observe', 'observe']);
  const [remember, restart] = run.rpcResults;
  assert.equal(remember.rpc, 'remember');
  assert.equal(restart.rpc, 'restart');
  assert.equal(restart.data.sessionId, remember.data.sessionId);
  assert.deepEqual(users(run.beforeRestart), prompts(1));
  assert.ok(!JSON.stringify(run.beforeRestart).includes('Nav Lens:'));
  assert.ok(transcript(run, [task, task]).every(f => !f.isError));
  assert.deepEqual(run.hostIds[2], ['call_1', 'call_2']);
  delivery(run, [null, null, readHint(1), null, null, null], 'read');
  assert.equal(run.weekly.sessions, 1);
  assert.equal(run.weekly.mainByMode.observe.calls, 2);
});

test('real OMP: committed soft compaction invalidates unspent adaptive consent before the next task', async () => {
  const model = 'nav-lens-rig/scripted';
  const modelRoles = { default: model, smol: model, slow: model, tiny: model, task: model, judge: model, widget: model };
  const large = name => Array.from({ length: 260 }, (_, i) =>
    `export const ${name}${i} = [${Array.from({ length: 24 }, (_, j) => i * 24 + j).join(', ')}];`).join('\n');
  const inputs = { ...files, 'old.ts': large('prior'), 'recent.ts': large('recent') };
  const run = await runScenario({ files: inputs, persistent: true, readReport: 'published', steps: [
    [[read('old.ts:raw')]], [[read('recent.ts:raw')]], enable, { rpc: 'compact' }, status, [[calc], [calc]], status,
  ], config: { modelRoles, compaction: { methodOrder: ['soft'], keepRecentTokens: 4096, autoContinue: false } } });
  checkReport(run, inputs);
  modes(run, ['adaptive', 'observe', 'observe']);
  const [compact] = run.rpcResults;
  assert.ok(compact.rpc === 'compact' && compact.success && compact.data.summary.trim() && compact.data.firstKeptEntryId);
  assert.equal(run.results.length, 4);
  assert.ok(run.results.every(f => !f.isError));
  assert.ok(run.requests.some(tools => tools.some(m => m.tool_call_id === 'call_1')));
  assert.ok(!run.requests.at(-1).some(m => m.tool_call_id === 'call_1'));
  assert.deepEqual(run.requests.at(-1).slice(-2).map(m => m.content), run.results.slice(-2).map(text));
  assert.deepEqual(users(run.messages).at(-1), prompts(3).at(-1));
  assert.ok(!JSON.stringify(run.messages).includes('Nav Lens:'));
  assert.ok(run.measurements.every(m => !m.hints));
  assert.equal(run.weekly.mainByMode.observe.calls, 4);
});
