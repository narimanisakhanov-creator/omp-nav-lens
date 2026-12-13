import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { controller } from '../src/controller.js';
import { openStore } from '../src/store.js';
import { DatabaseSync } from 'node:sqlite';

const signature = { version: '19.6.0', compatible: true };
const ctx = { sessionManager: { getSessionId: () => 'private-session' }, model: { api: 'openai-completions', id: 'secret-tenant-astra' }, agent: { kind: 'main', id: 'main' } };
const event = { toolName: 'grep', toolCallId: 'private-id', input: { pattern: 'SecretName', path: 'private.ts' }, content: [{ type: 'text', text: 'private-result'.repeat(100) }], isError: false, details: { files: ['private.ts'], matchCount: 20, truncated: false } };
function pair(id, timestamp) {
  return [{ role: 'assistant', timestamp, content: [{ type: 'toolCall', id, name: 'grep', arguments: event.input }] },
    { role: 'toolResult', ...event, toolCallId: id }];
}
async function directory(t) {
  const dir = await mkdtemp(join(tmpdir(), 'nav-state-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  return dir;
}
async function instance(dir, current = ctx, host = signature, disabled = false) {
  const app = controller({ dir, host: async () => host, disabled, activeTools: () => ['grep'] });
  await app.start(current);
  return app;
}
function feed(app, id, n, current = ctx) {
  app.message(pair(id, n)[0], current);
  app.result({ ...event, toolCallId: id }, current);
}
test('no replay of previous history on resume, switch or repeated projection; advisor excluded', async t => {
  const dir = await directory(t);
  const app = await instance(dir);
  const history = [...pair('same', 1), ...pair('same', 2)];
  const original = structuredClone(history);
  const advisor = { ...ctx, agent: { kind: 'sub', id: 'advisor', name: 'advisor' } };
  feed(app, 'advisor', 1, advisor);
  feed(app, 'same', 1); feed(app, 'same', 1); feed(app, 'same', 2);
  assert.equal(app.context(history, ctx), undefined);
  assert.equal(app.context(history, ctx), undefined);
  const result = await app.command('status', ctx);
  assert.equal(result.totals.grep, 2);
  assert.equal(result.report.totals.candidates, 1);
  assert.equal(result.report.totals.savedBytes ?? 0, 0);
  assert.deepEqual(history, original);
  app.reset(true);
  await app.command('assist', ctx);
  assert.equal(app.context(history, ctx), undefined);
  await app.close();
  const restored = await instance(dir);
  assert.equal(restored.context(history, ctx), undefined);
  const state = await restored.command('week', ctx);
  assert.equal(state.mode, 'observe');
  assert.equal(state.report.totals.grep, 2);
  assert.equal(state.report.totals.candidates, 1);
  await restored.close();
  for (const file of await readdir(dir)) {
    assert.doesNotMatch((await readFile(join(dir, file))).toString(), /private-|SecretName|secret-tenant|private\.ts/);
  }
});
test('only new eligible main calls fold, repeated projection charges once; off and reset preserve archives', async t => {
  const app = await instance(await directory(t));
  await app.command('assist', ctx);
  feed(app, 'a', 1); feed(app, 'b', 2);
  const history = [...pair('a', 1), ...pair('b', 2)];
  for (let i = 0; i < 2; i++) assert.match(app.context(history, ctx).messages.at(-1).content[0].text, /duplicate/);
  const summary = await app.command('week', ctx);
  assert.equal(summary.report.totals.folds, 1);
  assert.equal(summary.report.totals.savedBytes, summary.snapshot.bytes);
  app.compact();
  assert.equal((await app.command('status', ctx)).snapshot, undefined);
  assert.equal((await app.command('reset', ctx)).mode, 'assist');
  await app.command('off', ctx); feed(app, 'c', 3);
  assert.equal(app.context(history, ctx), undefined);
  const state = await app.command('report', ctx);
  assert.equal(state.report.totals.calls, 2);
  assert.equal(state.totals.calls ?? 0, 0);
  await app.close();
});
test('unknown version, storage failures, malformed events and unsupported transports never modify context', async t => {
  const bad = join(await directory(t), 'not-a-dir'); await writeFile(bad, 'keep');
  for (const [dir, host, current] of [[bad, signature, ctx], [await directory(t), { version: '20.0.0', compatible: false }, ctx],
    [await directory(t), signature, { ...ctx, model: { api: 'kiro' } }]]) {
    const app = await instance(dir, current, host);
    const state = await app.command('assist', current);
    assert.equal(state.mode, 'observe'); assert.ok(state.error);
    feed(app, 'a', 1, current); feed(app, 'b', 2, current);
    assert.equal(app.context([...pair('a', 1), ...pair('b', 2)], current), undefined);
    await app.close();
  }
  assert.equal(await readFile(bad, 'utf8'), 'keep');
  const dir = await directory(t); const app = await instance(dir);
  await app.command('assist', ctx);
  app.result({ get toolCallId() { throw new Error('private-error'); } }, ctx);
  const diagnostic = await app.command('health', ctx);
  assert.equal(diagnostic.mode, 'observe'); assert.equal(diagnostic.error, 'HANDLER');
  await app.close();
  const log = await readFile(join(dir, 'health.json'), 'utf8');
  assert.match(log, /HANDLER/); assert.doesNotMatch(log, /private-error/);
});
test('an in-flight command cannot enable assist after switch or override immediate off', async t => {
  const app = await instance(await directory(t));
  const stale = app.command('assist', ctx);
  const next = { ...ctx, sessionManager: { getSessionId: () => 'new' } };
  await app.start(next);
  await stale;
  assert.equal((await app.command('status', next)).mode, 'observe');
  const first = app.command('assist', next);
  const last = app.command('off', next);
  feed(app, 'excluded', 42, next);
  await first;
  const state = await last;
  assert.equal(state.mode, 'off');
  assert.equal(state.report.sessions, 0);
  await app.close();
});
test('busy before commit retains the batch for the next flush, without doubling it', async t => {
  const dir = await directory(t);
  const app = await instance(dir);
  await app.command('assist', ctx);
  const other = new DatabaseSync(join(dir, 'nav-lens.sqlite'));
  try {
    other.exec('BEGIN IMMEDIATE');
    feed(app, 'a', 1);
    await app.flush();
    other.exec('ROLLBACK');
    feed(app, 'a', 1); feed(app, 'b', 2);
    const state = await app.command('status', ctx);
    assert.equal(state.mode, 'observe');
    assert.equal(state.error, 'BUSY');
    assert.equal(state.report.totals.calls, 2);
    assert.equal(state.report.byMode.assist.calls, 1);
    assert.equal(state.report.byMode.observe.calls, 1);
  } finally { other.close(); await app.close(); }
});
test('probe latency cannot hold shutdown or the first observation hostage', async t => {
  const dir = await directory(t);
  const probe = Promise.withResolvers();
  const app = controller({ dir, host: () => probe.promise, activeTools: () => [] });
  app.start(ctx);
  feed(app, 'a', 1);
  try {
    await app.close();
    const store = openStore(dir);
    try { assert.equal((await store.view('all')).totals.grep, 1); } finally { await store.close(); }
  } finally { probe.resolve(signature); }
});
test('main error threshold vetoes the next projection before async persistence; sub errors never mask it', async t => {
  const dir = await directory(t);
  const store = openStore(dir);
  const row = { session: 'a'.repeat(32), family: 'other', day: new Date().toISOString().slice(0, 10), role: 'main', mode: 'observe' };
  await store.ingest([
    { ...row, id: '1'.repeat(32), metrics: { calls: 100, errors: 1 } },
    { ...row, id: '2'.repeat(32), role: 'sub', metrics: { calls: 100, errors: 50 } },
    { ...row, id: '3'.repeat(32), mode: 'assist', metrics: { calls: 100, errors: 1 } },
  ]);
  await store.close();
  const app = await instance(dir);
  assert.equal((await app.command('assist', ctx)).mode, 'assist');
  feed(app, 'a', 1); feed(app, 'b', 2);
  app.result({ ...event, toolCallId: 'err', isError: true }, ctx);
  assert.equal(app.context([...pair('a', 1), ...pair('b', 2)], ctx), undefined);
  const state = await app.command('week', ctx);
  assert.equal(state.mode, 'observe');
  assert.equal(state.decision.regression, true);
  assert.equal(state.report.totals.folds ?? 0, 0);
  await app.close();
});
test('disabled collection creates no files; only passive telemetry in subagents', async t => {
  const dir = await directory(t); const off = await instance(dir, ctx, signature, true);
  feed(off, 'one', 42); await off.command('export', ctx); await off.close();
  assert.deepEqual(await readdir(dir), []);
  const sub = { ...ctx, agent: { kind: 'sub', id: 'opaque-name' } };
  const app = await instance(dir, sub); feed(app, 'one', 42, sub);
  assert.equal((await app.command('assist', sub)).mode, 'observe');
  const { report } = await app.command('week', sub);
  assert.equal(report.byRole.sub.grep, 1); assert.equal(report.byRole.main.grep ?? 0, 0);
  await app.close();
});
