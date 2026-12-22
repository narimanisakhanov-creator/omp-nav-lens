import { execFile } from 'node:child_process';
import { lstat, mkdir, mkdtemp, open, realpath, rename, rm, rmdir } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';

const codes = new Set(['INVALID', 'BUSY', 'LIMIT', 'STORAGE', 'REPORT', 'HANDLER', 'VERSION', 'INCOMPATIBLE', 'QUEUE']);
export const safeCode = code => codes.has(code) ? code : 'STORAGE';

const supported = new Set(['19.6.0', '19.6.1', '19.7.1', '19.8.6', '19.8.8', '19.8.9']);
export function checkVersion(stdout) {
  const version = /^omp\/(\d{1,4}\.\d{1,4}\.\d{1,4})$/.exec(stdout.trim())?.[1] ?? '?';
  return { version, compatible: supported.has(version) };
}

// Probe only the actual standalone host, never a project executable found on PATH.
let probe;
export function hostVersion() {
  return probe ??= probeVersion().catch(() => checkVersion(''));
}

async function probeVersion() {
  if (!/^omp(?:\.exe)?$/i.test(basename(process.execPath))) return checkVersion('');
  // Empty cwd for Bun's dotenv discovery; never forward credentials or project settings.
  const cwd = await mkdtemp(join(tmpdir(), 'nav-version-'));
  try {
    const env = process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {};
    const { stdout } = await promisify(execFile)(process.execPath, ['--version'], {
      cwd, env, windowsHide: true, timeout: 1500, maxBuffer: 1024,
    });
    return checkVersion(stdout);
  } finally { await rmdir(cwd); }
}

// Windows TEMP may contain 8.3 aliases that realpath expands. Check every
// differing prefix without following its last component: a child of a junction
// alone would have the same file ID on both sides.
async function verifyPath(path, canonical) {
  while (relative(path, canonical)) {
    if (process.platform !== 'win32' || dirname(path) === path || dirname(canonical) === canonical) {
      throw new Error('STORAGE');
    }
    const a = await lstat(path, { bigint: true });
    const b = await lstat(canonical, { bigint: true });
    if (!a.isDirectory() || a.isSymbolicLink() || !b.isDirectory() || b.isSymbolicLink() ||
        !a.ino || a.ino !== b.ino || a.dev !== b.dev) throw new Error('STORAGE');
    path = dirname(path);
    canonical = dirname(canonical);
  }
}

// Validate the existing prefix before creating missing directories through it.
async function directory(path) {
  let info;
  try { info = await lstat(path); } catch (e) {
    if (e.code !== 'ENOENT' || dirname(path) === path) throw e;
    await directory(dirname(path));
    try { await mkdir(path, { mode: 0o700 }); } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
    info = await lstat(path);
  }
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('STORAGE');
  await verifyPath(path, await realpath(path));
  return info;
}

export async function ensureRoot(dir) {
  // Native SQLite and the Node permission model are separate from OS access checks.
  if (process.permission && !process.permission.has('fs.write', resolve(dir))) throw new Error('STORAGE');
  const info = await directory(resolve(dir));
  // Windows inherits ACLs; numeric POSIX permissions do not describe them.
  if (process.platform !== 'win32' && (info.uid !== process.getuid() || (info.mode & 0o077))) throw new Error('STORAGE');
}

function journalRow(row) {
  return codes.has(row?.code) && Object.keys(row).length === 2 && typeof row.at === 'string'
    && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(row.at);
}

// Serialize local snapshots: Windows may deny a rename while a reader is closing.
// Independent processes can still replace one another's last journal entry.
let journal = Promise.resolve();
export function healthLog(dir, error) {
  const next = journal.then(() => appendHealth(dir, error));
  journal = next.catch(() => {});
  return next;
}

async function appendHealth(dir, error) {
  const path = join(dir, 'health.json');
  const tmp = join(dir, `health-${randomUUID()}.tmp`);
  await ensureRoot(dir);
  let previous = [];
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.nlink !== 1 || info.size >= 8192) return;
    const handle = await open(path, 'r');
    try {
      const entries = JSON.parse(await handle.readFile('utf8'));
      if (!Array.isArray(entries) || !entries.length || entries.length > 32 || !entries.every(journalRow)) return;
      previous = entries;
    } finally { await handle.close(); }
  } catch (e) {
    if (e instanceof SyntaxError) return;
    if (e.code !== 'ENOENT') throw e;
  }
  if (previous.length === 32) previous.shift();
  previous.push({ at: new Date().toISOString(), code: safeCode(error) });
  const handle = await open(tmp, 'wx', 0o600);
  try {
    try { await handle.writeFile(JSON.stringify(previous)); } finally { await handle.close(); }
    await rename(tmp, path);
  } finally { await rm(tmp, { force: true }); }
}
