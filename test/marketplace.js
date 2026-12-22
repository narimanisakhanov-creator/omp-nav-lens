import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { hash } from 'node:crypto';
import { once } from 'node:events';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { inspect, isolated } from './discovery.js';
import { linkedReads } from './rig.js';

const owner = 'narimanisakhanov-creator';
const name = 'omp-nav-lens';
const id = `${name}@${name}`;
const repo = `${owner}/${name}`;
const latest = `https://github.com/${repo}/releases/latest/download`;
const project = resolve(import.meta.dirname, '..');
const json = async file => JSON.parse(await readFile(file, 'utf8'));
const { version, description } = await json(join(project, 'package.json'));
const [, , mode, sha, directory] = process.argv;
assert.match(sha ?? '', /^[0-9a-f]{40}$/);
assert.equal(execFileSync('git', ['-C', project, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), sha);
assert.ok(mode === '--published' ? !directory : mode === '--local' && directory);
const published = mode === '--published';
if (published) {
  const status = execFileSync('git', ['-C', project, 'status', '--porcelain', '--untracked-files=all']);
  assert.equal(status.length, 0, 'Use a clean checkout of the reviewed release');
}
const source = { source: 'github', repo, ref: `v${version}`, sha };
const expected = { name, owner: { name: owner }, plugins: [{ name, description, version, source }] };

async function checkDownloads(catalog) {
  const get = async url => {
    const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw Error(`GET failed: HTTP ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  };
  const ref = JSON.parse(await get(`https://api.github.com/repos/${repo}/git/ref/tags/v${version}`));
  assert.equal(ref.object.type, 'commit');
  assert.equal(ref.object.sha, sha);
  const files = ['marketplace.json', `${name}-${version}.tgz`, `${name}-${version}-source.zip`];
  const lines = [];
  for (const file of files) {
    const bytes = await get(`${latest}/${file}`);
    if (file === 'marketplace.json') assert.deepEqual(JSON.parse(bytes), catalog);
    lines.push(`${hash('sha256', bytes)}  ${file}`);
  }
  assert.equal((await get(`${latest}/SHA256SUMS`)).toString(), `${lines.join('\n')}\n`);
}

// Exercise direct-catalog HTTP parsing offline, without cloning an unpublished tag.
async function addLocalHttp(options, file) {
  const data = await readFile(file);
  const server = createServer((req, res) => {
    if (req.url !== '/marketplace.json') return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(data);
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = `http://127.0.0.1:${server.address().port}/marketplace.json`;
    await promisify(execFile)(process.platform === 'win32' ? 'omp.exe' : 'omp',
      ['plugin', 'marketplace', 'add', url], { ...options, timeout: 30000 });
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

const root = await mkdtemp(join(tmpdir(), 'nav-market-'));
try {
  const { home, options, cli } = await isolated(root);
  const plugins = join(home, '.omp', 'plugins');
  const link = join(plugins, 'node_modules', name);
  const list = () => JSON.parse(cli('plugin', 'list', '--json'));
  async function empty() {
    assert.deepEqual(list(), { npm: [], marketplace: [] });
    await assert.rejects(lstat(link), { code: 'ENOENT' });
  }
  async function checkInstalled() {
    const { marketplace, npm } = list();
    assert.deepEqual(npm, []);
    assert.equal(marketplace.length, 1);
    const [plugin] = marketplace;
    assert.equal(plugin.id, id);
    assert.equal(plugin.entries.length, 1);
    const [entry] = plugin.entries;
    assert.equal(entry.scope, 'user');
    assert.equal(entry.version, version);
    const target = await realpath(link);
    assert.equal(await realpath(entry.installPath), target);
    // Never run or uninstall if the cache or link was redirected out of this fresh profile.
    const base = await realpath(root);
    const safePlugins = join(base, 'home', '.omp', 'plugins');
    assert.equal(await realpath(dirname(link)), join(safePlugins, 'node_modules'));
    assert.equal(dirname(target), join(safePlugins, 'cache', 'plugins'));
    assert.equal(resolve(cli('config', 'path')), join(home, '.omp', 'agent'));
    assert.deepEqual(await json(join(target, 'package.json')), await json(join(project, 'package.json')));
    const names = await readdir(join(project, 'src'));
    assert.deepEqual((await readdir(join(target, 'src'))).sort(), names.sort());
    for (const file of names) {
      const code = async dir => (await readFile(join(dir, 'src', file), 'utf8')).replaceAll('\r\n', '\n');
      assert.equal(hash('sha256', await code(target)), hash('sha256', await code(project)), file);
    }
  }
  await empty();
  if (published) {
    // Only the explicit post-release command enables public GET and clone in this disposable profile.
    delete options.env.HTTP_PROXY;
    delete options.env.HTTPS_PROXY;
    options.env.GIT_TERMINAL_PROMPT = '0';
    cli('plugin', 'marketplace', 'add', `${latest}/marketplace.json`);
  } else {
    await addLocalHttp(options, join(directory, 'artifacts', 'marketplace.json'));
  }
  const catalog = await json(join(plugins, 'cache', 'marketplaces', name, 'marketplace.json'));
  assert.deepEqual(catalog, expected);
  if (published) await checkDownloads(catalog);
  assert.ok(cli('plugin', 'install', id, '--dry-run').includes(id));
  await empty();
  if (!published) {
    cli('plugin', 'marketplace', 'remove', name);
    const local = join(directory, '.omp-plugin');
    await mkdir(local);
    catalog.plugins[0].source = './package';
    await writeFile(join(local, 'marketplace.json'), JSON.stringify(catalog), { flag: 'wx' });
    cli('plugin', 'marketplace', 'add', directory);
  }
  cli('plugin', 'install', id);
  await checkInstalled();
  if (!published) {
    cli('plugin', 'marketplace', 'update', name);
    cli('plugin', 'upgrade', id, '--scope', 'user');
    await checkInstalled();
  }
  // RPC never needs network access outside loopback, including on the post-release path.
  options.env.HTTP_PROXY = options.env.HTTPS_PROXY = 'http://127.0.0.1:1';
  const { notices } = await inspect(options, true, ['health', 'en', 'doctor']);
  assert.match(notices[0], /Мониторинг: работает/);
  assert.match(notices[1], /Nav Lens · observe · current session/);
  assert.match(notices[2], /Monitoring: active/);
  const run = await linkedReads(root, { home, options, cli }, true);
  assert.equal(run.results.length, 2);
  assert.ok(run.results.every(r => !r.isError && r.result.content[0].text.includes('item = 42')));
  assert.equal(run.measurements.at(-1).advisory,
    'Nav Lens: read result #1 is still visible and unchanged. Reuse it unless a fresh check is required.');
  assert.match(run.notices.at(-1), /^Nav Lens · observe ·/);
  assert.equal(run.weekly.totals.calls, 2);
  await checkInstalled();
  cli('plugin', 'uninstall', id, '--scope', 'user');
  await empty();
  await inspect(options, false);
  console.log(`${cli('--version')} · ${id} ${version} · ${published ? 'published GitHub pin + downloads' : 'offline HTTP pin + local tgz upgrade'} · RU/EN · uninstalled`);
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
}
