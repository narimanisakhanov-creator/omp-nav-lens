import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { controller } from '../src/controller.js';
import { openStore } from '../src/store.js';
import { fileRevision } from '../src/revision.js';
import { DatabaseSync } from 'node:sqlite';

const signature = { version: '19.6.0', compatible: true };
const ctx = { sessionManager: { getSessionId: () => 'private-session' }, model: { api: 'openai-completions', id: 'secret-tenant-astra' }, agent: { kind: 'main', id: 'main' } };
const source = 'const x = skuPrice();\n'.repeat(60);
const hits = source.trimEnd().split('\n').map((line, i) => '*' + (i + 1) + '|' + line).join('\n');
const event = { toolName: 'grep', toolCallId: 'private-id', input: { pattern: 'skuPrice', path: 'catalog.ts' }, content: [{ type: 'text', text: hits }], isError: false, details: { files: ['catalog.ts'], matchCount: 60, fileMatches: [{ path: 'catalog.ts', count: 60 }], truncated: false } };
test.before(async () => {
  ctx.cwd = await mkdtemp(join(tmpdir(), 'nav-fixture-'));
  await writeFile(join(ctx.cwd, 'catalog.ts'), source);
});
test.after(() => rm(ctx.cwd, { recursive: true, force: true, maxRetries: 3 }));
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
async function temporaryController(t, current = ctx, host = signature) {
  const dir = await mkdtemp(join(tmpdir(), 'nav-state-'));
  const app = await instance(dir, current, host);
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  return app;
}
function feed(app, id, n, current = ctx) {
  app.message(pair(id, n)[0], current);
  app.call({ ...event, toolCallId: id }, current);
  app.result({ ...event, toolCallId: id }, current);
}
for (const parallel of [true, false]) {
  test(`retry cost ${parallel ? 'excludes parallel' : 'includes single-call'} usage but reports each message once`, async t => {
    const app = await temporaryController(t, ctx, { version: '19.8.8', compatible: true });
    await app.command('adaptive', ctx);
    const history = [];
    let stamp = 0;
    function read(path, success) {
      const id = `read${++stamp}`, input = { path };
      const content = [{ type: 'toolCall', id, name: 'read', arguments: input }];
      if (parallel && success) content.push({ type: 'toolCall', id: `glob${stamp}`, name: 'glob', arguments: { path: '*.js' } });
      const msg = { role: 'assistant', timestamp: stamp, content, usage: { totalTokens: success ? 1000 : 100 } };
      history.push(msg);
      app.message(msg, ctx);
      for (const call of content) {
        const result = { role: 'toolResult', toolName: call.name, toolCallId: call.id, input: call.arguments,
          content: [{ type: 'text', text: success ? 'ok' : `Path '${path}' not found` }], isError: !success };
        history.push(result);
        app.result(result, ctx);
      }
    }
    for (let i = 0; i < 3; i++) {
      const path = `src/${'a'.repeat(120)}${i}.ts`;
      read(path, false); read(path, false);
      assert.equal(app.context(history, ctx)?.messages.at(-1).customType, 'nav-lens:hint');
      read(path, true);
    }
    const state = await app.command('status', ctx);
    assert.equal(state.totals.v5_usageTokens, 3600);
    assert.equal(state.adaptive.strategies.retry.improved, 3);
    assert.equal(state.adaptive.strategies.retry.state, parallel ? 'active' : 'paused');
    if (!parallel) assert.equal(state.adaptive.strategies.retry.reason, 'cost');
  });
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
  assert.equal(result.report.totals.repeatCandidate, 1);
  assert.equal(result.report.totals.repeatNoPair ?? 0, 0);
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
  assert.equal(state.report.byRole.main.repeatCandidate, 1);
  await restored.close();
  for (const file of await readdir(dir)) {
    assert.doesNotMatch((await readFile(join(dir, file))).toString(), /private-|skuPrice|secret-tenant|catalog\.ts|nav-fixture-/);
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
  assert.equal(summary.report.totals.repeatCandidate, 1);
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
for (const mode of ['assist', 'adaptive']) {
  for (const race of ['stale hits', 'edited before projection', 'changed during call', 'parallel writer']) {
    test(mode + ': no fold of ' + race + ' in an untracked file', async t => {
      const current = { ...ctx, cwd: await directory(t) };
      const file = join(current.cwd, 'catalog.ts');
      await writeFile(file, source + 'const tail = 0;');
      const app = await temporaryController(t, current, { compatible: true, version: '19.8.8' });
      await app.command(mode, current);
      const history = [];
      for (let i = 1; i <= 3; i++) {
        const [msg, row] = pair('race' + i, i);
        history.push(msg, row);
        app.message(msg, current);
        if (race === 'parallel writer' && i === 1) app.call({ toolName: 'write', toolCallId: 'w' }, current);
        app.call(row, current);
        if (i === 1 && race === 'stale hits') await writeFile(file, source.replaceAll('skuPrice', 'newPrice'));
        if (race === 'changed during call') await writeFile(file, source + `const tail = ${i};`);
        app.result(row, current);
      }
      if (race === 'edited before projection') await writeFile(file, source + 'const tail = 2;');
      assert.equal(app.context(history, current), undefined);
      assert.equal((await app.command('week', current)).report.totals.folds ?? 0, 0);
    });
  }
}

test('equal visible matches and equal size do not hide edits outside the matches, even with restored mtime', async t => {
  const current = { ...ctx, cwd: await directory(t) };
  const file = join(current.cwd, 'catalog.ts');
  const update = async name => {
    await writeFile(file, source + `const ${name} = 7;`);
    await utimes(file, 1700000000, 1700000000);
  };
  const app = await temporaryController(t, current);
  await app.command('assist', current);
  await update('oldSymbol');
  feed(app, 'a', 1, current);
  await update('newSymbol');
  feed(app, 'b', 2, current);
  const history = [...pair('a', 1), ...pair('b', 2)];
  assert.equal(app.context(history, current), undefined);
  feed(app, 'c', 3, current);
  history.push(...pair('c', 3));
  const { messages } = app.context(history, current);
  assert.deepEqual(messages.slice(0, -1), history.slice(0, -1));
  assert.match(messages.at(-1).content[0].text, /"pattern":"skuPrice","path":"catalog\.ts"/);
  assert.equal(history.at(-1).content[0].text, event.content[0].text);
  const { report } = await app.command('report', current);
  assert.equal(report.totals.folds, 1);
  assert.equal(report.totals.repeatNoPair, 1);
  assert.equal(report.totals.repeatCandidate, 1);
  assert.doesNotMatch(JSON.stringify(report), /skuPrice|catalog\.ts|Symbol|nav-state-/);
});

test('unknown, oversized and redirected revisions cannot be paired, even when both outputs agree', async t => {
  const cwd = await directory(t), outside = await directory(t);
  await writeFile(join(outside, 'catalog.ts'), event.content[0].text);
  await symlink(outside, join(cwd, 'via'), process.platform === 'win32' ? 'junction' : 'dir');
  await writeFile(join(cwd, 'large.ts'), 'x'.repeat(1024 * 1024));
  assert.equal(fileRevision(join(cwd, 'via'), event.details), undefined, 'redirected workspace');
  if (process.platform !== 'win32') {
    assert.equal(fileRevision(cwd, { files: ['via\\catalog.ts'] }), undefined);
  }
  const current = { ...ctx, cwd };
  const app = await temporaryController(t, current);
  await app.command('assist', current);
  for (const [i, file] of ['missing.ts', 'large.ts', 'via/catalog.ts', join(outside, 'catalog.ts')].entries()) {
    const history = [];
    for (const suffix of ['a', 'b']) {
      const [call, result] = pair(i + suffix, i + 1);
      call.content[0].arguments = result.input = { ...event.input, path: file };
      result.details = { ...event.details, files: [file] };
      app.message(call, current);
      app.result(result, current);
      history.push(call, result);
    }
    assert.equal(app.context(history, current), undefined, file);
  }
  const state = await app.command('week', current);
  assert.equal(state.mode, 'assist');
  assert.equal(state.report.totals.candidates ?? 0, 0);
  assert.equal(state.report.totals.folds ?? 0, 0);
});

test('a reused timestamp and call ID cannot borrow the previous revision or count the replay twice', async t => {
  const current = { ...ctx, cwd: await directory(t) };
  const file = join(current.cwd, 'catalog.ts');
  const app = await temporaryController(t, current);
  await app.command('assist', current);
  await writeFile(file, source + 'const oldName = 1;');
  feed(app, 'a', 1, current); feed(app, 'b', 2, current);
  await writeFile(file, source + 'const newName = 1;');
  feed(app, 'b', 2, current);
  assert.equal(app.context([...pair('a', 1), ...pair('b', 2)], current), undefined);
  const { report } = await app.command('report', current);
  assert.equal(report.totals.calls, 2);
  assert.equal(report.totals.folds ?? 0, 0);
});

for (const boundary of ['unsupported transport', 'new UTC day']) {
  test(`a single search cannot carry assist across a ${boundary}`, async t => {
    const app = await temporaryController(t);
    await app.command('assist', ctx);
    feed(app, 'a', 1);
    const Clock = Date;
    const later = Clock.now() + 86400000;
    const current = boundary === 'unsupported transport' ? { ...ctx, model: { api: 'kiro' } } : ctx;
    try {
      if (current === ctx) globalThis.Date = class extends Clock {
        constructor(...args) { super(...(args.length ? args : [later])); }
      };
      assert.equal(app.context(pair('a', 1), current), undefined);
    } finally { globalThis.Date = Clock; }
    feed(app, 'b', 2);
    assert.equal(app.context([...pair('a', 1), ...pair('b', 2)], ctx), undefined);
    const state = await app.command('status', ctx);
    assert.equal(state.mode, 'observe');
    assert.equal(state.report.totals.candidates ?? 0, 0);
  });
}

test('the revision budget covers all matched files, not just the first file', async t => {
  const cwd = await directory(t);
  const files = Array.from({ length: 17 }, (_, i) => `${i}.ts`);
  for (const file of files) await writeFile(join(cwd, file), 'x'.repeat(16384));
  const details = { files: files.slice(0, 16) };
  const initial = fileRevision(cwd, details);
  assert.ok(initial, '16 files totaling 256 KiB are verifiable');
  assert.equal(fileRevision(cwd, details), initial);
  await writeFile(join(cwd, '15.ts'), 'y'.repeat(16384));
  assert.notEqual(fileRevision(cwd, details), initial);
  await writeFile(join(cwd, '15.ts'), 'y'.repeat(16385));
  assert.equal(fileRevision(cwd, details), undefined);
  await writeFile(join(cwd, '15.ts'), 'y');
  await writeFile(join(cwd, '16.ts'), 'z');
  assert.equal(fileRevision(cwd, { files }), undefined);
});

test('assist never substitutes a stale or partial event, and a handler fault leaves both searches intact', async t => {
  const app = await temporaryController(t);
  await app.command('assist', ctx);
  feed(app, 'a', 1); feed(app, 'b', 2);
  const history = [...pair('a', 1), ...pair('b', 2)];
  const saved = structuredClone(history);
  const altered = structuredClone(history);
  for (const index of [0, 2]) altered[index].content[0].arguments.path = 'catalog.ts:1-60';
  assert.equal(app.context(altered, ctx), undefined);
  const changedScope = structuredClone(history);
  for (const index of [1, 3]) changedScope[index].details.scopePath = 'other';
  assert.equal(app.context(changedScope, ctx), undefined);
  assert.equal(app.context(history.slice(0, -1), ctx), undefined);
  assert.equal(app.context([...pair('x', 0), ...pair('b', 2)], ctx), undefined);
  const invalid = { get role() { throw new Error('private-error'); } };
  assert.equal(app.context([...history, invalid], ctx), undefined);
  assert.equal(app.context(history, ctx), undefined);
  const state = await app.command('status', ctx);
  assert.equal(state.mode, 'observe');
  assert.equal(state.error, 'HANDLER');
  assert.equal(state.report.totals.folds ?? 0, 0);
  assert.deepEqual(history, saved);
});

test('main exact grep rejections are exclusive and need no projection to be counted', async t => {
  const app = await instance(await directory(t));
  const small = [{ type: 'text', text: 'я'.repeat(383) + 'x' }];
  const cases = [
    { input: { path: 'manual.md' }, details: { ...event.details, files: ['manual.md'] }, content: small },
    { input: { extra: 'private-option' }, content: small },
    { content: small },
    { content: [{ type: 'text', text: 'я'.repeat(8192) + 'x' }] },
    { details: { ...event.details, truncated: true } },
    { details: { ...event.details, files: ['catalog.ts', 'manual.md'] } },
    { content: [...event.content, ...event.content] },
  ];
  for (const [index, patch] of cases.entries()) {
    const input = { ...event.input, ...patch.input, pattern: `skuPrice${index}` };
    for (const suffix of ['a', 'b']) app.result({ ...event, ...patch, input, toolCallId: index + suffix }, ctx);
  }
  const { totals, report } = await app.command('week', ctx);
  for (const counts of [totals, report.totals, report.byRole.main]) {
    assert.equal(counts.repeatResults, 7);
    assert.equal(counts.repeatNonCode, 1);
    assert.equal(counts.repeatUnsupported, 1);
    assert.equal(counts.repeatSize, 2);
    assert.equal(counts.repeatIncomplete, 3);
    assert.equal(counts.repeatNoPair ?? 0, 0);
    assert.equal(counts.repeatCandidate ?? 0, 0);
    assert.doesNotMatch(JSON.stringify(counts), /private-|skuPrice|catalog\.ts|manual\.md/);
  }
  await app.close();
});

test('a reused timestamp and call ID cannot attribute an unrelated result or search', async t => {
  const app = await instance(await directory(t));
  feed(app, 'a', 1); feed(app, 'b', 2);
  const foreign = pair('b', 2);
  foreign[1].content = [{ type: 'text', text: 'foreign-result'.repeat(100) }];
  app.context(foreign, ctx);
  const unrelated = pair('b', 2);
  unrelated[0].content[0].arguments = { ...event.input, pattern: 'OtherName' };
  app.context(unrelated, ctx);
  const before = await app.command('week', ctx);
  assert.equal(before.report.totals.repeatResults, 1);
  assert.equal(before.report.totals.repeatNoPair ?? 0, 0);
  assert.equal(before.report.totals.repeatCandidate ?? 0, 0);
  app.context([...pair('a', 1), ...pair('b', 2)], ctx);
  const after = await app.command('week', ctx);
  assert.equal(after.report.totals.repeatCandidate, 1);
  assert.equal(after.report.totals.repeatNoPair ?? 0, 0);
  await app.close();
});

test('only a verified first presentation attributes an exact grep, not ambiguous batches', async t => {
  const app = await instance(await directory(t));
  for (const [i, id] of ['a', 'b', 'c', 'd', 'e', 'f'].entries()) feed(app, id, i + 1);
  const first = pair('a', 1), second = pair('b', 2), third = pair('c', 3);
  const boundary = [...first, { role: 'user', content: 'next' }, ...second];
  const ambiguous = [...first, { ...third[0], content: [...third[0].content, ...third[0].content] }, third[1]];
  const malformed = [...first, { role: 'assistant', timestamp: 5, content: 'incomplete' }, pair('e', 5)[1]];
  for (let i = 0; i < 2; i++) {
    app.context(boundary, ctx);
    app.context(ambiguous, ctx);
    app.context(malformed, ctx);
  }
  const partial = await app.command('week', ctx);
  assert.equal(partial.report.totals.repeatNoPair, 1);
  assert.equal(partial.report.totals.repeatCandidate ?? 0, 0);
  // Only b was identified; c and d now have safe pairs, e and f remain unattributed.
  const full = [...first, ...second, ...third, ...pair('d', 4)];
  app.context(full, ctx);
  app.context(full, ctx);
  const { report } = await app.command('week', ctx);
  assert.equal(report.totals.repeatResults, 5);
  assert.equal(report.totals.repeatNoPair, 1);
  assert.equal(report.totals.repeatCandidate, 2);
  assert.equal(report.totals.candidates, 3);
  await app.close();
});

test('an isolated exact result after a mode switch cannot enable a fold across modes', async t => {
  const app = await instance(await directory(t));
  feed(app, 'a', 1);
  await app.command('assist', ctx);
  feed(app, 'b', 2);
  const history = [...pair('a', 1), ...pair('b', 2)];
  assert.equal(app.context(history, ctx), undefined);
  assert.equal(app.context(history, ctx), undefined);
  const { report, mode } = await app.command('week', ctx);
  assert.equal(mode, 'assist');
  assert.equal(report.totals.repeatResults, 1);
  assert.equal(report.totals.repeatNoPair, 1);
  assert.equal(report.totals.folds ?? 0, 0);
  await app.close();
});

test('a later UTC context attributes both reasons to the original repeat day, not the fold day', async t => {
  const app = await instance(await directory(t));
  const Clock = Date;
  const yesterday = Clock.now() - 86400000;
  // Only the synchronous result hooks run on yesterday's clock.
  try {
    globalThis.Date = class extends Clock {
      constructor(...args) { super(...(args.length ? args : [yesterday])); }
    };
    feed(app, 'a', 1); feed(app, 'b', 2); feed(app, 'c', 3);
  } finally { globalThis.Date = Clock; }
  const changed = { ...ctx, model: { ...ctx.model, id: 'gpt' } };
  app.context([...pair('a', 1), ...pair('b', 2), { role: 'user', content: 'next' }, ...pair('c', 3)], changed);
  const { report: today } = await app.command('today', ctx);
  assert.equal(today.totals.candidates, 1);
  assert.equal(today.totals.repeatResults ?? 0, 0);
  assert.equal(today.totals.repeatCandidate ?? 0, 0);
  assert.equal(today.totals.repeatNoPair ?? 0, 0);
  const { report: all } = await app.command('report', ctx);
  assert.equal(all.totals.repeatResults, 2);
  assert.equal(all.totals.repeatCandidate, 1);
  assert.equal(all.totals.repeatNoPair, 1);
  assert.equal(all.byFamily.astra.repeatCandidate, 1);
  assert.equal(all.byFamily.astra.repeatNoPair, 1);
  assert.equal(all.byFamily.gpt.candidates, 1);
  assert.equal(all.byFamily.gpt.repeatCandidate ?? 0, 0);
  await app.close();
});

test('a projection match alone cannot create a repeat when the latest result differed', async t => {
  const app = await instance(await directory(t));
  feed(app, 'a', 1);
  app.message(pair('b', 2)[0], ctx);
  app.result({ ...event, toolCallId: 'b', content: [{ type: 'text', text: 'changed' }] }, ctx);
  feed(app, 'c', 3);
  app.context([...pair('a', 1), ...pair('c', 3)], ctx);
  const { report } = await app.command('week', ctx);
  assert.equal(report.totals.candidates, 1);
  assert.equal(report.totals.repeatResults ?? 0, 0);
  assert.equal(report.totals.repeatCandidate ?? 0, 0);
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
  const changed = { ...ctx, model: { ...ctx.model, id: 'gpt' } };
  assert.equal(app.context([...pair('a', 1), ...pair('b', 2)], changed), undefined);
  const state = await app.command('week', ctx);
  assert.equal(state.mode, 'observe');
  assert.equal(state.decision.regression, true);
  assert.equal(state.report.totals.folds ?? 0, 0);
  assert.equal(state.report.totals.repeatNoPair, 1);
  assert.equal(state.report.totals.repeatCandidate ?? 0, 0);
  assert.equal(state.report.mainByMode.assist.repeatNoPair, 1);
  assert.equal(state.report.mainByMode.observe.repeatNoPair ?? 0, 0);
  assert.equal(state.report.byFamily.astra.repeatNoPair, 1);
  assert.equal(state.report.byFamily.gpt.repeatNoPair ?? 0, 0);
  await app.close();
});
test('disabled collection creates no files; only passive telemetry in subagents', async t => {
  const dir = await directory(t); const off = await instance(dir, ctx, signature, true);
  feed(off, 'one', 42); await off.command('export', ctx); await off.close();
  assert.deepEqual(await readdir(dir), []);
  const sub = { ...ctx, agent: { kind: 'sub', id: 'opaque-name' } };
  const app = await instance(dir, sub); feed(app, 'one', 42, sub); feed(app, 'two', 43, sub);
  for (const id of ['r1', 'r2']) app.result({ toolName: 'read', input: { path: 'manual.md' }, toolCallId: id, content: event.content }, sub);
  assert.equal((await app.command('assist', sub)).mode, 'observe');
  const { report } = await app.command('week', sub);
  assert.equal(report.byRole.sub.grep, 2); assert.equal(report.byRole.main.grep ?? 0, 0);
  assert.equal(report.byRole.sub.repeatResults, 2);
  assert.equal(report.byRole.sub.repeatReadExact, 1);
  assert.equal(report.byRole.sub.repeatSubExact, 1);
  assert.equal(report.byRole.sub.repeatCandidate ?? 0, 0);
  await app.close();
});

import { grepRevision } from '../src/revision.js';
import { mkdir } from 'node:fs/promises';

test('fileRevision: grep binds hits and context to numbered lines across gaps and file headers', async t => {
  const cwd = await directory(t);
  await mkdir(join(cwd, 'sub'));
  await writeFile(join(cwd, 'cart.ts'), 'start\r\nα|one\r\nunused\r\nend\r\n');
  await writeFile(join(cwd, 'sub', 'stock.ts'), 'start\nβ|two\n');
  const details = { cwd, files: ['cart.ts', 'sub/stock.ts'], matchCount: 3, truncated: false,
    fileMatches: [{ path: 'sub/stock.ts', count: 1 }, { path: 'cart.ts', count: 2 }] };
  const text = '# cart.ts\n1|start\n*2|α|one\n...\n*4|end\n\n# sub/\n## stock.ts\n*2|β|two';
  const digest = fileRevision(cwd, details);
  assert.ok(digest);
  assert.equal(grepRevision(cwd, details, text), digest);
  for (const bad of [text.replace('1|start', '1|stale'), text.replace('*4', '*3'),
    text.replace('α|one', 'β|two'), text.replace('sub/', 'other/'), text.replace('## stock.ts', '## cart.ts'),
    text.replace('...', 'unknown'), text.replace('*2|α', '2|α'), text.replace('...', '2|α|one'),
    text.replace('...', '...\n...'), text.replace('*4|end', '*5|'), text.split('\n\n')[0]]) {
    assert.equal(grepRevision(cwd, details, bad), undefined, bad);
  }
  assert.equal(grepRevision(cwd, { ...details, matchCount: 4 }, text), undefined);
  assert.equal(grepRevision(cwd, { ...details, truncated: true }, text), undefined);
});

test('fileRevision: headerless grep verifies long UTF-8 lines and rejects stale or partial plain text', async t => {
  const cwd = await directory(t);
  const details = { files: ['cart.ts'], matchCount: 1, truncated: false };
  const marked = { ...details, fileMatches: [{ path: 'cart.ts', count: 1 }] };
  const line = 'x'.repeat(32767) + 'цена';
  const source = `${line}\nnext\n`;
  await writeFile(join(cwd, 'cart.ts'), source);
  const digest = fileRevision(cwd, details);
  assert.ok(digest);
  assert.equal(grepRevision(cwd, marked, `*1|${line}\n2|next`), digest);
  assert.equal(grepRevision(cwd, marked, `*1|${line}\n2|past`), undefined);
  assert.equal(grepRevision(cwd, marked, source), undefined);
  assert.equal(grepRevision(cwd, details, source), digest);
  assert.equal(grepRevision(cwd, details, source.slice(0, -1)), undefined);
  assert.equal(grepRevision(cwd, details, line), undefined);
  assert.equal(grepRevision(cwd, details, `*1|${line}`), undefined);
});

test('fileRevision: grep does not reuse matching text from another file or a longer previous buffer', async t => {
  const cwd = await directory(t);
  await mkdir(join(cwd, 'src'));
  const files = ['a.ts', 'b.ts', 'src/c.ts', 'src/d.ts'];
  const details = { files, fileMatches: files.map(path => ({ path, count: 1 })), matchCount: 4, truncated: false };
  await writeFile(join(cwd, 'a.ts'), 'long\nhidden');
  await writeFile(join(cwd, 'b.ts'), 'tiny');
  await writeFile(join(cwd, 'src/c.ts'), 'first');
  await writeFile(join(cwd, 'src/d.ts'), 'second');
  const text = '# a.ts\n*1|long\n\n# b.ts\n*1|tiny\n\n# src/\n## c.ts\n*1|first\n## d.ts\n*1|second';
  const digest = fileRevision(cwd, details);
  assert.ok(digest);
  assert.equal(grepRevision(cwd, details, text), digest);
  assert.equal(grepRevision(cwd, details, text.replace('tiny', 'tiny\n2|hidden')), undefined);
  assert.equal(grepRevision(cwd, details, text.replace('first', 'second')), undefined);
  assert.equal(grepRevision(cwd, details, text.replace('## d.ts', '## c.ts')), undefined);
});
