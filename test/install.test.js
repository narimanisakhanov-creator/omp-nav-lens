import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, readdir, realpath, lstat, writeFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { inspect, isolated } from './discovery.js';

const source = resolve(process.env.NAV_LENS_PACKAGE || fileURLToPath(new URL('../', import.meta.url)));
async function profile(t) {
  const root = await mkdtemp(join(tmpdir(), 'nav-profile-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const profile = await isolated(root);
  const { home, cli } = profile;
  const list = JSON.parse(cli('plugin', 'list', '--json'));
  assert.ok(Array.isArray(list.npm) && !list.npm.some(p => p.name === 'omp-nav-lens'));
  const link = join(home, '.omp', 'plugins', 'node_modules', 'omp-nav-lens');
  await assert.rejects(lstat(link), { code: 'ENOENT' });
  await inspect(profile.options, false);
  cli('plugin', 'link', source);
  assert.equal(await realpath(link), await realpath(source));
  return { ...profile, link, dir: join(home, '.omp-nav-lens') };
}
test('official link → discovery without -e → disable → re-enable; no command is sent when absent', async t => {
  const { options, cli, dir, link } = await profile(t);
  const actions = ['status', 'health', 'today', 'week', 'report', 'export', 'off', 'observe', 'reset'];
  const { notices } = await inspect(options, true, actions);
  assert.match(notices[0], /observe/);
  assert.match(notices[1], /19\.6\.[01]/);
  assert.match(notices[6], /off/);
  assert.match(notices[7], /observe/);
  const report = JSON.parse(await readFile(join(dir, 'export.json'), 'utf8'));
  assert.equal(report.totals.calls ?? 0, 0);
  cli('plugin', 'disable', 'omp-nav-lens');
  assert.equal((await inspect(options, false)).registrations, 0);
  cli('plugin', 'enable', 'omp-nav-lens');
  const restored = await inspect(options, true);
  assert.match(restored.notices[0], /observe/);
  assert.ok((await readdir(dir)).includes('nav-lens.sqlite'));
  const original = await readFile(join(source, 'src', 'index.js'));
  cli('plugin', 'uninstall', 'omp-nav-lens');
  await assert.rejects(lstat(link), { code: 'ENOENT' });
  await inspect(options, false);
  assert.deepEqual(await readFile(join(source, 'src', 'index.js')), original);
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'export.json'), 'utf8')), report);
});
test('damaged database stays intact; failure is observable and does not block OMP', async t => {
  const { options, dir } = await profile(t);
  await mkdir(dir);
  const path = join(dir, 'nav-lens.sqlite');
  await writeFile(path, 'not a database');
  const { notices } = await inspect(options, true, ['assist', 'health']);
  assert.match(notices[0], /observe/);
  assert.match(notices[1], /STORAGE|ошиб|недоступ|сбой/i);
  assert.equal(await readFile(path, 'utf8'), 'not a database');
});
