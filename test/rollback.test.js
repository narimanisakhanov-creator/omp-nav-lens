import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { lstat, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { inspect, isolated } from './discovery.js';
import { linkedReads } from './rig.js';

const name = 'omp-nav-lens';
const destination = `home/.omp/plugins/node_modules/${name}`;
const { NAV_LENS_PREVIOUS, NAV_LENS_LOCAL, NAV_LENS_PACKAGE } = process.env;
const skip = !NAV_LENS_PREVIOUS || !NAV_LENS_LOCAL ? 'Set NAV_LENS_PREVIOUS and NAV_LENS_LOCAL to trusted local packages' : false;

async function packagePath(path, version) {
  const target = await realpath(resolve(path));
  const manifest = JSON.parse(await readFile(join(target, 'package.json'), 'utf8'));
  assert.equal(manifest.name, name);
  assert.equal(manifest.version, version);
  assert.deepEqual(manifest.omp?.extensions, ['./src/index.js']);
  return target;
}

// A fresh Node process follows the actual link on every switch. Neither the module cache
// nor HOME, cwd or the host probe can fall back to the developer's running profile.
const exercise = `
  import assert from 'node:assert/strict';
  import { join } from 'node:path';
  import { controller } from './${destination}/src/controller.js';
  import { checkVersion } from './${destination}/src/health.js';
  const [raw, batch, mode] = process.argv.slice(1);
  const host = checkVersion(raw);
  const current = batch === 'upgrade';
  const ctx = { cwd: process.cwd(), sessionManager: { getSessionId: () => batch },
    model: { id: 'gpt-fixture', api: 'openai-completions' }, agent: { kind: 'main', id: 'main' } };
  const app = controller({ dir: join(process.env.HOME, '.omp-nav-lens'), host: async () => host,
    activeTools: () => ['read', 'grep'] });
  async function week() {
    const state = await app.command('week', ctx);
    assert.equal(state.mode, 'observe');
    assert.equal(state.error, host.compatible ? undefined : 'INCOMPATIBLE');
    assert.ok(state.report);
    assert.equal(state.report.publicationError, undefined);
    return state;
  }
  try {
    await app.start(ctx);
    const { report: before } = await week();
    if (mode === 'adaptive') assert.equal((await app.command('adaptive', ctx)).mode, 'adaptive');
    if (current) app.begin(ctx);
    for (const [i, toolName] of ['read', current ? 'read' : 'grep'].entries()) {
      const toolCallId = 'call-' + i;
      const input = toolName === 'read' ? { path: 'item.ts' } : { path: 'item.ts', pattern: 'item' };
      const details = toolName === 'read' ? {} : { files: ['item.ts'], matchCount: 1, truncated: false };
      app.message({ role: 'assistant', timestamp: i + 1, usage: { totalTokens: 7 },
        content: [{ type: 'toolCall', id: toolCallId, name: toolName, arguments: input }] }, ctx);
      if (current) app.call({ type: 'tool_call', toolName, toolCallId, input }, ctx);
      app.result({ type: 'tool_result', toolName, toolCallId, input, details, isError: false,
        content: [{ type: 'text', text: 'let item = 1;' }] }, ctx);
    }
    if (current) app.end({}, ctx);
    const { report: after, totals } = await week();
    console.log(JSON.stringify({ host, before, after, totals }));
  } finally { await app.close(); }
`;

function sample(options, raw, batch, mode) {
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', exercise, raw, batch, mode],
    { ...options, encoding: 'utf8', timeout: 30000 });
  if (run.error) throw run.error;
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

function sum(left, right) {
  const result = { ...left };
  for (const [key, n] of Object.entries(right)) result[key] = (result[key] ?? 0) + n;
  return result;
}

// Use live session deltas (including variable hook timings), not another period reader,
// as the reference. The second upgrade replays the first one's session, stamps and IDs.
function record(expected, totals, current) {
  assert.equal(totals.calls, 2);
  assert.equal(totals.code, 2);
  assert.equal(totals.bytes, 26);
  assert.equal(totals.read, current ? 2 : 1);
  if (!current) {
    assert.equal(totals.grep, 1);
    expected.legacy = sum(expected.legacy, totals);
  } else {
    assert.equal(totals.repeatReadExact, 1);
    assert.equal(totals.v5_outcome_success, 2);
    assert.equal(totals.v5_timed, 2);
    assert.equal(totals.v5_usageTokens, 14);
    if (expected.measurements) return;
    expected.measurements = {};
    for (const [key, n] of Object.entries(totals)) {
      if (key.startsWith('v5_')) expected.measurements[key.slice(3)] = n;
      else expected.upgrade[key] = n;
    }
  }
  expected.sessions++;
}

function checkPeriod(report, { sessions, legacy, upgrade, measurements, mode }, current) {
  const totals = sum(legacy, upgrade);
  assert.equal(report.sessions, sessions);
  assert.equal(report.relevant, sessions);
  assert.deepEqual(report.totals, totals);
  assert.deepEqual(report.byRole, { main: totals, sub: {} });
  assert.deepEqual(report.byFamily, sessions ? { gpt: totals } : {});
  // Older readers account for the adaptive share once, under assist.
  const split = mode === 'adaptive';
  const modes = { observe: split ? legacy : totals, assist: split && !current ? upgrade : {} };
  if (current && measurements) {
    modes.adaptive = split ? upgrade : {};
    const byMode = { observe: {}, assist: {}, adaptive: {} };
    byMode[mode] = measurements;
    assert.deepEqual(report.adaptive, { totals: measurements, byRole: { main: measurements, sub: {} }, byMode });
  } else assert.equal(report.adaptive, undefined);
  assert.deepEqual(report.byMode, modes);
  assert.deepEqual(report.mainByMode, modes);
}

async function checkCommands(options, { version, compatible }, calls) {
  const { notices: [health, doctor, week] } = await inspect(options, true, ['health', 'doctor', 'week']);
  for (const notice of [health, doctor]) {
    assert.match(notice, /^Nav Lens · observe · диагностика/);
    assert.ok(notice.includes(`OMP ${version} ·`));
    assert.match(notice, compatible ? /Мониторинг: работает/ : /Мониторинг: ошибка INCOMPATIBLE\b/);
  }
  assert.match(week, /^Nav Lens · observe · неделя \(UTC\):/);
  assert.match(week, new RegExp(`\nВызовы: ${calls} ·`));
  if (compatible) assert.doesNotMatch(week, /Мониторинг: ошибка/);
  else assert.match(week, /Мониторинг: ошибка INCOMPATIBLE\b/);
}

for (const [version, path] of [['0.4.0', NAV_LENS_PREVIOUS], ['0.2.2-local.1', NAV_LENS_LOCAL]]) {
  test(`real OMP: ${version} upgrade and rollback preserve direct reads and withdraw consent`, { skip }, async t => {
    const old = await packagePath(path, version);
    const next = await packagePath(NAV_LENS_PACKAGE || fileURLToPath(new URL('../', import.meta.url)), '0.5.1');
    const root = await mkdtemp(join(tmpdir(), 'nav-rpc-rollback-'));
    t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
    const profile = await isolated(root);
    let calls = 0;
    for (const target of [old, next, old, next]) {
      profile.cli('plugin', 'link', target);
      assert.equal(await realpath(join(root, destination)), target);
      const current = target === next;
      const run = await linkedReads(root, profile, current);
      assert.equal(run.results.length, 2);
      assert.ok(run.results.every(r => !r.isError && r.result.content[0].text.includes('item = 42')));
      assert.equal(run.measurements.at(-1).hints, Number(current));
      calls += 2;
      assert.equal(run.weekly.totals.calls, calls);
      assert.match(run.notices.at(-1), /^Nav Lens · observe · диагностика/);
      profile.cli('plugin', 'uninstall', name);
      await assert.rejects(lstat(join(root, destination)), { code: 'ENOENT' });
    }
  });

  test(`linked ${version} → 0.5.1 → ${version} → 0.5.1 preserves weekly counters exactly once`, { skip }, async t => {
    assert.ok(isAbsolute(NAV_LENS_PREVIOUS), 'NAV_LENS_PREVIOUS must be absolute');
    const old = await packagePath(path, version);
    const next = await packagePath(NAV_LENS_PACKAGE || fileURLToPath(new URL('../', import.meta.url)), '0.5.1');
    const root = await mkdtemp(join(tmpdir(), 'nav-rollback-'));
    t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
    const { home, options, cli } = await isolated(root);
    const dir = join(home, '.omp-nav-lens');
    const link = join(root, destination);
    const parent = dirname(join(await realpath(root), destination));
    async function owned(target) {
      assert.equal(await realpath(dirname(link)), parent);
      assert.ok((await lstat(link)).isSymbolicLink());
      assert.equal(await realpath(link), target);
    }
    async function absent() {
      await assert.rejects(lstat(link), { code: 'ENOENT' });
      await inspect(options, false);
    }
    const list = JSON.parse(cli('plugin', 'list', '--json'));
    assert.ok(!list.npm.some(p => p.name === name));
    await absent();
    await assert.rejects(lstat(dir), { code: 'ENOENT' });
    const raw = cli('--version');
    assert.match(raw, /^omp\/\d+\.\d+\.\d+$/);
    const omp = raw.slice(4);
    const mode = ['19.8.8', '19.8.9'].includes(omp) ? 'adaptive' : 'observe';
    const expected = { sessions: 0, legacy: {}, upgrade: {}, mode };
    for (const [target, batch, calls] of [[old, 'initial', 2], [next, 'upgrade', 4], [old, 'rollback', 6], [next, 'upgrade', 6]]) {
      cli('plugin', 'link', target);
      await owned(target);
      const current = target === next;
      const compatible = ['19.6.0', '19.6.1', '19.8.6'].includes(omp) ||
        (current && omp === '19.8.9') || ((current || version === '0.4.0') && ['19.7.1', '19.8.8'].includes(omp));
      const { host, before, after, totals } = sample(options, raw, batch, current ? mode : 'observe');
      assert.deepEqual(host, { version: omp, compatible });
      checkPeriod(before, expected, current);
      record(expected, totals, current);
      checkPeriod(after, expected, current);
      assert.equal(after.totals.calls, calls);
      assert.match(after.from, /^\d{4}-\d\d-\d\d$/);
      const weekly = JSON.parse(await readFile(join(dir, `weekly-${after.from}.json`), 'utf8'));
      checkPeriod(weekly, expected, current);
      await checkCommands(options, host, calls);
      await owned(target);
      cli('plugin', 'uninstall', name);
      await absent();
    }
  });
}
