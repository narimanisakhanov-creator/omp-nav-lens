import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { controller } from '../src/controller.js';
import { feedback } from '../src/feedback.js';
import { allowsIndexRetry, createAdaptive } from '../src/adaptive.js';
import { fileRevision } from '../src/revision.js';

const grepText = 'export const item = itemPrice(1);\n'.repeat(48);
const step = (id, name = 'grep', input = { path: 'example.ts', pattern: 'itemPrice' }, text = grepText, details = {
  files: ['example.ts'], matchCount: 48, truncated: false,
}, isError = false) => [
  { role: 'assistant', timestamp: id, content: [{ type: 'toolCall', id: 'tool' + id, name, arguments: input }] },
  { role: 'toolResult', toolName: name, toolCallId: 'tool' + id, input, content: [{ type: 'text', text }], details, isError },
];
async function fixture(t, version = '19.8.8') {
  const cwd = await mkdtemp(join(tmpdir(), 'nav-adaptive-'));
  const ctx = { cwd, sessionManager: { getSessionId: () => 'synthetic' }, agent: { kind: 'main', id: 'main' },
    model: { id: 'local', api: 'openai-completions' } };
  const app = controller({ dir: join(cwd, 'store'), host: async () => ({ compatible: true, version }),
    activeTools: () => ['grep', 'read', 'bash', 'lsp', 'task'] });
  t.after(async () => { await app.close(); await rm(cwd, { force: true, recursive: true, maxRetries: 3 }); });
  await writeFile(join(cwd, 'example.ts'), grepText);
  await app.start(ctx);
  const history = [{ role: 'user', content: 'synthetic only', timestamp: 0 }];
  const feed = ([call, row]) => {
    const { input, ...result } = row;
    history.push(call, result);
    app.message(call, ctx);
    app.call(row, ctx);
    app.result(row, ctx);
  };
  return { app, ctx, history, feed, project: () => app.context(history, ctx)?.messages ?? history,
    command: name => app.command(name, ctx, 'en') };
}

test('adaptive is explicit and two distinct pairs are needed before the projection can act', async t => {
  const { app, ctx, history, feed, project, command } = await fixture(t);
  assert.equal((await command('status')).mode, 'observe');
  assert.equal((await command('adaptive')).mode, 'adaptive');
  feed(step(1)); feed(step(2));
  assert.equal(project(), history);
  assert.equal(project(), history, 'a context replay is not a second candidate');
  feed(step(3));
  const sent = project();
  assert.equal(sent[2].content[0].text, grepText);
  assert.match(sent.at(-1).content[0].text, /^\[Nav Lens: exact duplicate grep /);
  assert.equal(history.at(-1).content[0].text, grepText);
  assert.equal(app.context(history.slice(-2), ctx), undefined, 'no original in this request');
  const state = await command('week');
  assert.equal(state.adaptive.strategies.grep.candidates, 2);
  assert.ok(state.report.byMode.adaptive.folds > 0);
  assert.equal(state.report.adaptive.byMode.adaptive.grep_actions, state.report.byMode.adaptive.folds);
  assert.equal((await command('observe')).mode, 'observe');
  assert.equal(project(), history);
});

for (const outcome of ['failure', 'empty', 'cancelled']) {
  test(`grep ${outcome} after a fold pauses on errors without folding the outcome`, async t => {
    const { feed, project, command, history } = await fixture(t);
    await command('adaptive');
    let id = 0;
    for (const pattern of ['itemPrice', 'const', 'export']) {
      const input = { path: 'example.ts', pattern };
      for (let i = 0; i < 3; i++) feed(step(++id, 'grep', input));
      assert.match(project().at(-1).content[0].text, /^\[Nav Lens: exact duplicate grep /);
      if (pattern === 'export') {
        feed(step(++id, 'grep', { ...input, case: true }, 'No matches found', { matchCount: 0 }));
        assert.notEqual((await command('status')).adaptive.strategies.grep.state, 'paused');
      }
      const failure = outcome !== 'empty';
      const text = outcome === 'cancelled' ? 'Operation cancelled' : failure ? 'Search failed' : 'No matches found';
      feed(step(++id, 'grep', { ...input, i: 'Checking again', skip: null }, text, failure ? {} : { matchCount: 0 }, failure));
      assert.equal(project().at(-1), history.at(-1));
    }
    const { grep } = (await command('status')).adaptive.strategies;
    assert.equal(grep.state, 'paused');
    assert.equal(grep.reason, 'errors');
    assert.equal(grep.repeated, 0);
  });
}

for (const mounted of [false, true]) {
  test(`${mounted ? 'mounted' : 'direct'} LSP hint pairs with success only for the same operation`, async t => {
    const { feed, project, command } = await fixture(t);
    await command('adaptive');
    function lookup(id, action, success) {
      const args = { action, file: 'example.ts', symbol: 'itemPrice', line: 1 };
      const text = success ? 'example.ts:1' : 'No language servers configured';
      if (!mounted) return feed(step(id, 'lsp', args, text, { success }, !success));
      const inner = { success, content: [{ type: 'text', text }] };
      feed(step(id, 'bash', { command: `lsp ${action}` }, text,
        { toolCommands: [{ tool: 'lsp', mode: 'execute', args, inner }] }, !success));
    }
    lookup(1, 'references', false);
    assert.equal(project().at(-1).customType, 'nav-lens:hint');
    lookup(2, 'definition', true);
    assert.equal((await command('status')).adaptive.strategies.lsp.improved, 0);
    lookup(3, 'references', true);
    const state = await command('status');
    assert.equal(state.adaptive.strategies.lsp.improved, 1);
    assert.equal(state.totals.lspLangTS, 1);
    assert.equal(state.totals.lspOp_references, 1);
    assert.equal(state.totals.lspOp_definition, undefined);
  });
}

test('adaptive sends a single current-step recovery hint, not a result or a history entry', async t => {
  const { history, feed, project, command } = await fixture(t);
  await command('adaptive');
  const missing = id => step(id, 'read', { path: 'hidden-fixture.ts' }, "Path 'hidden-fixture.ts' not found", {}, true);
  feed(missing(1));
  assert.equal(project(), history);
  feed(missing(2));
  const original = structuredClone(history);
  const sent = project();
  assert.deepEqual(history, original);
  assert.equal(sent.at(-1).display, false);
  assert.equal(sent.at(-1).customType, 'nav-lens:hint');
  assert.equal(sent.at(-1).attribution, 'agent');
  assert.equal(sent.length, history.length + 1);
  assert.deepEqual(sent.slice(0, -1), history);
  assert.equal(sent.at(-1).role, 'custom');
  assert.match(sent.at(-1).content, /Nav Lens: .*path/i);
  assert.doesNotMatch(sent.at(-1).content, /fixture/);
  assert.equal(project(), history);
  feed(missing(3));
  assert.equal(project(), history);
  const state = await command('report');
  assert.equal(state.adaptive.strategies.retry.actions, 1);
  assert.equal(state.adaptive.strategies.retry.repeated, 1);
  assert.equal(state.report.totals.hints, 1);
  assert.doesNotMatch(JSON.stringify(state), /hidden-fixture|synthetic only/);
  assert.equal((await command('off')).mode, 'off');
  assert.equal(project(), history);
});

test('no adaptive replacement after an unseen disk change, a task boundary or failed handler', async t => {
  const { app, ctx, history, feed, project, command } = await fixture(t);
  await command('adaptive');
  app.begin(ctx);
  feed(step(1)); feed(step(2)); feed(step(3));
  await writeFile(join(ctx.cwd, 'example.ts'), grepText.replace('itemPrice', 'itemValue'));
  assert.equal(project(), history);
  assert.equal(fileRevision(ctx.cwd, { files: ['example.ts'] }, grepText), undefined);
  app.end({}, ctx);
  assert.equal((await command('status')).mode, 'observe');
  await command('adaptive');
  app.context(history, { ...ctx, cwd: join(ctx.cwd, 'another') });
  assert.equal((await command('status')).mode, 'observe');
  await command('adaptive');
  app.fault('HANDLER');
  assert.equal(project(), history);
  assert.equal((await command('adaptive')).mode, 'observe');
});

test('untouched consent, altered evidence, missing follow-up and repeated same-key failures stay distinct', async t => {
  const { app, ctx, history, feed, project, command } = await fixture(t);
  await command('adaptive');
  const missing = (id, name) => step(id, 'read', { path: name }, `Path '${name}' not found`, {}, true);
  feed(missing(1, 'a.ts')); feed(missing(2, 'a.ts'));
  const forged = structuredClone(history);
  forged.at(-1).content[0].text = 'changed';
  assert.equal(app.context(forged, ctx), undefined);
  feed(missing(3, 'b.ts')); feed(missing(4, 'b.ts'));
  assert.equal(project().at(-1).role, 'custom');
  app.end({}, ctx);
  const report = (await command('week')).report.adaptive.byMode.adaptive;
  assert.equal(report.retry_actions, 1);
  assert.equal(report.retry_unknown, 1);
  assert.equal(report.retry_improved ?? 0, 0);
});

test('LSP timeout advice requires a confirmed built-in with a sufficient current cap', () => {
  const tool = (cap, base = 20, source = 'builtin') => ({ name: 'lsp', sourceInfo: { source },
    description: `<timeout>\nDefault: whole call ${base}s; project-aware diagnostics wait 10s. Capped at ${cap}s.\n</timeout>` });
  assert.ok(allowsIndexRetry([tool(60)]));
  for (const items of [[], [tool(59)], [tool(300, 30)], [tool(300, 20, 'extension')]]) assert.equal(allowsIndexRetry(items), false);
});

for (const [reason, change] of [['latency', { ms: 14 }], ['errors', { errors: 1 }], ['cost', { bytes: 111 }],
  ['cost', { tokens: 111 }], ['cost', { calls: 2 }], ['errors', { empty: 1 }]]) {
  test(`paired regression pauses on ${Object.keys(change)[0]} and needs three fresh successes after cooldown`, () => {
    const f = feedback(), row = {};
    const base = { group: 'read', key: 'before', outcome: 'success', ms: 8, calls: 1, bytes: 100, tokens: 100, errors: 0, empty: 0 };
    for (let n = 0; n < 3; n++) {
      assert.equal(f.paused('read'), false);
      f.settle(row, 'read', { ...base, now: n }, { ...base, key: 'new', now: n + 1, ...change });
    }
    assert.equal(f.summary(3).read.reason, reason);
    assert.equal(f.state('read', 'ready'), false);
    for (const [now, key] of [[4, 'early'], [60005, 'one'], [60006, 'one'], [60007, 'two']]) {
      f.sample(row, 'read', { ...base, now, key });
      assert.ok(f.paused('read'));
    }
    f.sample(row, 'read', { ...base, now: 60008, key: 'three' });
    assert.equal(f.paused('read'), false);
    assert.equal(f.summary(60008).read.state, 'measure');
  });
}

test('two repeated failures pause the strategy, not an unrelated detector; missing data is not improvement', () => {
  const f = feedback(), row = {}, before = { key: 'missing', now: 1, outcome: 'failure' };
  f.settle(row, 'retry', before);
  f.settle(row, 'retry', before, { key: 'found', outcome: 'success', now: 2 });
  f.settle(row, 'retry', before, { ...before, now: 3 });
  assert.equal(f.paused('retry'), false);
  f.settle(row, 'retry', before, { ...before, now: 4 });
  assert.equal(f.paused('retry'), true);
  assert.equal(f.paused('read'), false);
  assert.equal(row.v5_retry_improved, 1);
  assert.equal(row.v5_retry_unknown, 1);
  assert.equal(row.v5_retry_repeated, 2);
});

test('task budget survives renewed consent, continuation and reset, but not a new task', async t => {
  const { app, ctx, feed, project, command, history } = await fixture(t);
  const missing = (id, path) => step(id, 'read', { path }, `Path '${path}' not found`, {}, true);
  const attempt = n => {
    const path = `absent${n}.ts`;
    feed(missing(2 * n, path)); feed(missing(2 * n + 1, path));
    return project().at(-1).role;
  };
  await command('adaptive'); app.begin(ctx);
  for (const [i, flag] of ['willContinue', 'awaitingAsyncWork'].entries()) {
    assert.equal(attempt(i + 1), 'custom');
    app.end({ [flag]: true }, ctx); app.begin(ctx);
    assert.equal((await command('status')).mode, 'adaptive');
  }
  assert.equal(attempt(3), 'custom');
  await command('observe'); await command('adaptive');
  assert.equal(attempt(4), 'custom');
  await command('reset'); await command('adaptive');
  assert.equal(attempt(5), 'toolResult');
  app.end({}, ctx);
  history.push({ role: 'user', content: 'new task' });
  await command('adaptive'); app.begin(ctx);
  assert.equal(attempt(6), 'custom');
  app.begin(ctx);
  assert.equal((await command('status')).mode, 'observe');
});

test('a different subject cannot contribute evidence or trigger a main hint', async t => {
  const { app, ctx, history, project, command } = await fixture(t);
  await command('adaptive'); app.begin(ctx);
  const sub = { ...ctx, agent: { kind: 'sub', id: 'other' } };
  for (const i of [1, 2]) {
    const [call, row] = step(i, 'read', { path: 'gone.ts' }, "Path 'gone.ts' not found", {}, true);
    history.push(call, row); app.message(call, sub); app.result(row, sub);
  }
  assert.equal(project(), history);
  const state = await command('week');
  assert.equal(state.mode, 'observe');
  assert.equal(state.report.byRole.sub.calls, 2);
  assert.equal(state.report.adaptive.byMode.adaptive.retry_samples, undefined);
});

test('matched costs include hint text; repeat streaks expire or break across operations', () => {
  const f = feedback(), row = {};
  const base = { key: 'one', group: 'read', now: 1, bytes: 100, hintBytes: 30, outcome: 'success' };
  for (const now of [2, 3, 4]) f.settle(row, 'read', base, { ...base, key: 'two', now });
  assert.equal(f.summary(4).read.reason, 'cost');
  for (const [now, group] of [[1, 'read'], [120002, 'read'], [120003, 'grep']]) {
    const point = { now, group, key: 'one', outcome: 'failure' };
    f.settle(row, 'retry', point, point);
    assert.equal(f.paused('retry'), false);
  }
});

test('route needs three measured prior batches including coordinator review; overlap does not require routing', () => {
  for (const mode of ['overlap', 'coupled', 'independent', 'missing']) {
    const engine = createAdaptive(), history = [];
    for (let i = 1; i <= 4; i++) {
      const row = { calls: 1, bytes: 8 };
      engine.accept(mode === 'missing' && i === 3 ? undefined : 300, i * 500, row);
      const work = (name, what, file) => ({ name, agent: 'executor', task: `Fix ${what} in ${file}`, solutionSpace: `Edit ${file}` });
      const tasks = [work('One', 'rounding', 'src/tax.js'), work('Two', mode === 'overlap' ? 'rounding' : 'spacing',
        mode === 'independent' ? 'src/cart.js' : 'src/tax.js')];
      const results = tasks.map((item, index) => ({ ...item, index, exitCode: 0, output: 'finished',
        durationMs: 100, requests: 2, tokens: 300 }));
      const [call, event] = step(i, 'task', { context: 'One patch.', tasks }, 'finished', { results, totalDurationMs: 180 });
      history.push(call, event);
      engine.record({ event, stamp: i, now: i * 500 + 200, elapsedMs: 200, outcome: 'success', metrics: row, usage: 300, single: true });
      const hint = engine.hint(history, i, i * 500 + 201, row);
      assert.equal(row.v5_childKnown, 2);
      assert.equal(row.v5_childTokens, 600);
      if (mode === 'overlap' && i === 1) assert.match(hint.content, /one owner per resource/);
      else if (mode === 'coupled' && i === 4) assert.match(hint.content, /single owner/);
      else if (mode === 'independent' && i === 4) assert.match(hint.content, /separate owners/);
      else assert.equal(hint, undefined);
    }
  }
});

test('verified OMP 19.8.9 permits explicit adaptive but not automatic promotion', async t => {
  const { command } = await fixture(t, '19.8.9');
  assert.equal((await command('status')).mode, 'observe');
  assert.equal((await command('adaptive')).mode, 'adaptive');
});
test('adaptive does not infer a new host contract from assist compatibility', async t => {
  const { command } = await fixture(t, '19.7.1');
  assert.equal((await command('assist')).mode, 'assist');
  const state = await command('adaptive');
  assert.equal(state.mode, 'observe');
  assert.equal(state.requestedMode, 'adaptive');
  assert.equal(state.adaptive.reason, 'unsupported');
});
