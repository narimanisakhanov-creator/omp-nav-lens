import test from 'node:test';
import assert from 'node:assert/strict';
import { checkVersion, healthLog } from '../src/health.js';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

test('only an explicitly verified OMP version may use assist, not an upgrade or ambiguous stdout', () => {
  assert.deepEqual(checkVersion('omp/19.6.0\r\n'), { version: '19.6.0', compatible: true });
  assert.deepEqual(checkVersion('omp/19.6.1'), { version: '19.6.1', compatible: true });
  assert.deepEqual(checkVersion('omp/19.6.2'), { version: '19.6.2', compatible: false });
  assert.deepEqual(checkVersion('omp/19.7.1'), { version: '19.7.1', compatible: true });
  assert.deepEqual(checkVersion('omp/19.7.0'), { version: '19.7.0', compatible: false });
  assert.deepEqual(checkVersion('omp/19.8.6'), { version: '19.8.6', compatible: true });
  assert.deepEqual(checkVersion('omp/19.8.7'), { version: '19.8.7', compatible: false });
  assert.deepEqual(checkVersion('omp/19.8.8'), { version: '19.8.8', compatible: true });
  assert.deepEqual(checkVersion('omp/19.8.9'), { version: '19.8.9', compatible: true });
  assert.deepEqual(checkVersion('omp/19.8.10'), { version: '19.8.10', compatible: false });
  assert.deepEqual(checkVersion('other/19.6.0 private'), { version: '?', compatible: false });
});
async function temporary(t) {
  const dir = await mkdtemp(join(tmpdir(), 'nav-health-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('Windows short names preserve access to the same journal', { skip: process.platform !== 'win32' }, async t => {
  const dir = await temporary(t);
  const short = execFileSync(process.env.ComSpec, ['/d', '/u', '/c', 'for %I in (.) do @echo %~sI'], {
    cwd: dir, encoding: 'utf16le', windowsVerbatimArguments: true, windowsHide: true,
  }).trim();
  if (basename(short).toLowerCase() === basename(dir).toLowerCase()) return t.skip('8.3 names disabled');
  const alias = join(dirname(dir), basename(short));
  await healthLog(join(alias, 'child'), 'BUSY');
  await healthLog(join(dir, 'child'), 'REPORT');
  const rows = JSON.parse(await readFile(join(dir, 'child', 'health.json')));
  assert.deepEqual(rows.map(row => row.code), ['BUSY', 'REPORT']);
});

test('journal rejects a redirected root or ancestor before creating anything there', async t => {
  const dir = await temporary(t);
  const target = join(dir, 'target'), root = join(dir, 'root');
  await mkdir(target, { mode: 0o700 });
  await symlink(target, root, process.platform === 'win32' ? 'junction' : 'dir');
  for (const path of [root, join(root, 'missing')]) {
    await assert.rejects(healthLog(path, 'REPORT'));
    assert.deepEqual(await readdir(target), []);
  }
  // A leaf below a junction has the same file ID as the resolved leaf.
  // Checking only its identity would allow a redirected ancestor.
  await mkdir(join(target, 'existing'), { mode: 0o700 });
  await assert.rejects(healthLog(join(root, 'existing'), 'REPORT'));
  assert.deepEqual(await readdir(join(target, 'existing')), []);
});

test('POSIX journal creates a private root but never changes existing permissions', { skip: process.platform === 'win32' }, async t => {
  const root = join(await temporary(t), 'root');
  await healthLog(root, 'BUSY');
  assert.equal((await stat(root)).mode & 0o777, 0o700);
  await chmod(root, 0o750);
  await assert.rejects(healthLog(root, 'REPORT'));
  assert.equal((await stat(root)).mode & 0o777, 0o750);
  assert.deepEqual(JSON.parse(await readFile(join(root, 'health.json'))).map(row => row.code), ['BUSY']);
});

test('foreign, damaged or oversized journal files are left untouched', async t => {
  const dir = await temporary(t), path = join(dir, 'health.json');
  for (const data of ['{', '{}', '[]', 'x'.repeat(8192), '[{"at":"2026-01-01T00:00:00.000Z","code":"BUSY","other":"private"}]']) {
    await writeFile(path, data);
    await healthLog(dir, 'BUSY');
    assert.equal(await readFile(path, 'utf8'), data);
  }
});

test('concurrent updates in one process preserve all sanitized records', async t => {
  const dir = await temporary(t);
  await Promise.all(Array.from({ length: 8 }, () => healthLog(dir, '/private/path')));
  assert.deepEqual(await readdir(dir), ['health.json']);
  const rows = JSON.parse(await readFile(join(dir, 'health.json')));
  assert.equal(rows.length, 8);
  assert.ok(rows.every(row => row.code === 'STORAGE'));
});

test('technical journal is bounded, no raw error or external path can be exported', async t => {
  const dir = await temporary(t);
  for (let n = 0; n < 36; n++) await healthLog(dir, n % 2 ? 'HANDLER' : '/private/path');
  const data = await readFile(join(dir, 'health.json'), 'utf8');
  assert.doesNotMatch(data, /private/);
  assert.equal(JSON.parse(data).length, 32);
});
