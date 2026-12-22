import { Buffer } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, renameSync, unlinkSync } from 'node:fs';
import { lstat, open, readFile, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { AsyncLocalStorage } from 'node:async_hooks';
import { ensureRoot } from './health.js';
import { FAMILIES, KEYS, DETAIL_KEYS } from './metrics.js';
import { V5_KEYS } from './vocabulary.js';
import { assess } from './policy.js';

const databaseLimit = 32 * 1024 * 1024;
const reportLimit = 64 * 1024;
const applicationId = 0x4e41564c; // NAVL
const format = 'omp-nav-lens/1';
const fields = ['day', 'id', 'session', 'role', 'family', 'mode', 'metrics'];
const pseudonym = /^[0-9a-f]{32}$/;
const metricKeys = new Set(KEYS);
const acceptedKeys = new Set([...KEYS, ...DETAIL_KEYS, ...V5_KEYS]);
const digest = text => createHash('sha256').update(text).digest('hex');
const isoDay = date => date.toISOString().slice(0, 10);
const shift = (day, offset) => isoDay(new Date(Date.parse(day) + offset * 86400000));
const monday = day => shift(day, -((new Date(day).getUTCDay() + 6) % 7));

class StoreError extends Error {
  constructor(code) { super(code); this.code = code; }
}
function check(condition, code = 'INVALID') {
  if (!condition) throw new StoreError(code);
}
function validDay(day) {
  return typeof day === 'string' && /^\d{4}-\d\d-\d\d$/.test(day) &&
    Number.isFinite(Date.parse(day)) && shift(day, 0) === day;
}
function keys(object) {
  check(object && typeof object === 'object' && [null, Object.prototype].includes(Object.getPrototypeOf(object)));
  const names = Reflect.ownKeys(object);
  for (const name of names) {
    const prop = Object.getOwnPropertyDescriptor(object, name);
    check(prop.enumerable && 'value' in prop);
  }
  return names;
}
function validate(metrics, allowed) {
  for (const key of keys(metrics)) {
    check(allowed.has(key) && Number.isSafeInteger(metrics[key]) && metrics[key] >= 0);
  }
  return metrics;
}
function dimensions({ role, mode }, allowAdaptive = false) {
  check((role === 'main' || role === 'sub') &&
    (mode === 'observe' || mode === 'assist' || (allowAdaptive && mode === 'adaptive')));
}
function validateRow(row, today) {
  const names = keys(row);
  check(names.length === fields.length && names.every(k => fields.includes(k)));
  check(validDay(row.day) && row.day <= today);
  for (const value of [row.id, row.session]) check(typeof value === 'string' && pseudonym.test(value));
  dimensions(row, true);
  check(FAMILIES.includes(row.family));
  validate(row.metrics, acceptedKeys);
}
function increment(target, key, value) {
  const n = (target[key] ?? 0) + value;
  check(Number.isSafeInteger(n) && n >= 0, 'LIMIT');
  target[key] = n;
}
function add(target, delta, sign = 1) {
  for (const key of Object.keys(delta)) increment(target, key, sign * delta[key]);
}
const counters = (text, allowed = metricKeys) => validate(JSON.parse(text), allowed);

// Both runtimes expose synchronous statements. Never hold a transaction across an await,
// and never sleep in SQLite (including Bun's default busy handler).
// Share one wait budget across open, ingest and publication. Leave room for
// both startup and a pending flush within the host's two-second shutdown window.
const retryBudgetMs = 800;
const retryWindow = new AsyncLocalStorage();
const sharingViolation = e => e.syscall === 'rename' && ['EPERM', 'EACCES', 'EBUSY'].includes(e.code);
async function retry(fn) {
  // A contended writer may need the whole window, not a per-lock fraction.
  const deadline = retryWindow.getStore();
  for (;;) {
    try { return fn(); }
    catch (e) {
      const sqlite = e.errcode & 255;
      if (sqlite === 13 || e.code === 'SQLITE_FULL') throw new StoreError('LIMIT');
      // Windows can transiently lock the destination while another reader closes it.
      // Retry the whole publication transaction, never sleep with its lock held.
      if (!sharingViolation(e) && sqlite !== 5 && sqlite !== 6 && !/^SQLITE_(BUSY|LOCKED)/.test(e.code)) throw e;
      const remaining = deadline - performance.now();
      check(remaining > 0, 'BUSY');
      await delay(Math.min(remaining, 2 + Math.floor(Math.random() * 6)));
    }
  }
}
function transaction(db, fn, begin = 'BEGIN IMMEDIATE') {
  return retry(() => {
    db.exec(begin);
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (e) {
      // SQLITE_FULL may already have rolled the transaction back.
      if (db.isTransaction !== false && db.inTransaction !== false) db.exec('ROLLBACK');
      throw e;
    }
  });
}

const schema = `
  PRAGMA application_id = ${applicationId};
  PRAGMA user_version = 3;
  CREATE TABLE seen(id TEXT PRIMARY KEY, day TEXT NOT NULL) WITHOUT ROWID;
  CREATE INDEX expiry ON seen(day);
  CREATE TABLE sessions(day TEXT, session TEXT, relevant INTEGER NOT NULL,
    PRIMARY KEY(day,session)) WITHOUT ROWID;
  CREATE TABLE buckets(day TEXT, role TEXT, family TEXT, mode TEXT, metrics TEXT NOT NULL, updated TEXT NOT NULL,
    PRIMARY KEY(day,role,family,mode)) WITHOUT ROWID;
  CREATE TABLE balance(metrics TEXT NOT NULL);
  INSERT INTO balance VALUES('{}');
  CREATE TABLE reports(kind TEXT, start TEXT, revision INTEGER NOT NULL, dirty INTEGER NOT NULL, digest TEXT, prepared TEXT,
    PRIMARY KEY(kind,start)) WITHOUT ROWID;`;

async function connect(dir) {
  const file = join(dir, 'nav-lens.sqlite');
  const info = await metadata(file);
  if (info) {
    check(info.isFile() && info.nlink === 1, 'STORAGE');
    check(info.size <= databaseLimit, 'LIMIT');
  }
  const Database = process.versions.bun ? (await import('bun:sqlite')).Database : (await import('node:sqlite')).DatabaseSync;
  const db = new Database(file);
  try {
    db.exec('PRAGMA busy_timeout = 0; PRAGMA trusted_schema = OFF; PRAGMA secure_delete = ON');
    await transaction(db, () => {
      const id = db.prepare('PRAGMA application_id').get().application_id;
      const version = db.prepare('PRAGMA user_version').get().user_version;
      const page = db.prepare('PRAGMA page_size').get().page_size;
      const pages = Math.floor(databaseLimit / page);
      check(db.prepare(`PRAGMA max_page_count = ${pages}`).get().max_page_count <= pages, 'LIMIT');
      if (id === applicationId && version === 3) return;
      check(!id && !version && !db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get() && !info?.size, 'STORAGE');
      db.exec(schema);
    }, 'BEGIN');
    // Enable WAL only on our own database, never on a foreign SQLite file.
    // Readers then do not block the writer's commit, or vice versa.
    await retry(() => db.prepare('PRAGMA journal_mode = WAL').get());
    db.exec('PRAGMA wal_autocheckpoint = 128; PRAGMA journal_size_limit = 1048576');
    return db;
  } catch (e) { db.close(); throw e; }
}

function bucket(groups, day, role, mode, family) {
  const key = `${day}:${role}:${mode}:${family ?? ''}`;
  let group = groups.get(key);
  if (!group) {
    const args = family ? [day, role, family, mode] : [day, role, mode];
    group = { args, delta: {} };
    groups.set(key, group);
  }
  return group.delta;
}

// Only the ID ledger grows per event. Metrics are folded once per affected
// day/role/family/mode; the retained balance catches cross-window integer overflow.
function apply(db, rows, { floor, today, updated }, exporting) {
  const changed = new Set();
  const balance = counters(db.prepare('SELECT metrics FROM balance').get().metrics);
  for (const bucket of db.prepare('SELECT day, metrics FROM buckets WHERE day < ?').all(floor)) {
    changed.add(bucket.day);
    add(balance, counters(bucket.metrics), -1);
  }
  if (changed.size) {
    for (const table of ['seen', 'sessions', 'buckets']) db.prepare(`DELETE FROM ${table} WHERE day < ?`).run(floor);
    db.exec("UPDATE reports SET revision=revision+1, dirty=1 WHERE kind='export'");
  }
  if (rows.length) {
    const insert = db.prepare('INSERT INTO seen VALUES (?, ?) ON CONFLICT(id) DO NOTHING');
    const session = db.prepare(`INSERT INTO sessions VALUES (?, ?, ?) ON CONFLICT(day,session)
      DO UPDATE SET relevant = 1 WHERE excluded.relevant AND NOT sessions.relevant`);
    const groups = new Map(), adaptive = new Map();
    for (const row of rows) {
      validateRow(row, today);
      const { id, day, role, family, mode, metrics } = row;
      if (day < floor || !insert.run(id, day).changes) continue;
      changed.add(day);
      session.run(day, row.session, Number(role === 'main' && metrics.code > 0));
      // Old readers see all interventions as assist. Keep the exact adaptive
      // share, including detail counters, alongside the new measurements.
      const legacy = bucket(groups, day, role, mode === 'adaptive' ? 'assist' : mode, family);
      let side;
      for (const key of Object.keys(metrics)) {
        const measurement = V5_KEYS.has(key);
        if (!measurement) increment(legacy, key, metrics[key]);
        if (measurement || mode === 'adaptive') {
          side ??= bucket(adaptive, day, role, mode);
          increment(side, key, metrics[key]);
        }
      }
    }
    const load = db.prepare('SELECT metrics FROM buckets WHERE day=? AND role=? AND family=? AND mode=?');
    const save = db.prepare('INSERT OR REPLACE INTO buckets VALUES (?, ?, ?, ?, ?, ?)');
    let loadDetails, saveDetails, detailBalance;
    for (const { args, delta } of groups.values()) {
      let extra;
      for (const key of Object.keys(delta)) {
        if (!DETAIL_KEYS.has(key)) continue;
        extra ??= {};
        extra[key] = delta[key];
        delete delta[key];
      }
      if (extra) {
        // The small set of non-empty day buckets is the source of truth even
        // after an old process prunes days. Fail before any overflow is committed.
        if (!detailBalance) {
          ensureDetails(db);
          detailBalance = {};
          for (const row of db.prepare('SELECT metrics FROM bucket_details').all()) {
            add(detailBalance, counters(row.metrics, DETAIL_KEYS));
          }
        }
        add(detailBalance, extra);
        loadDetails ??= db.prepare('SELECT metrics FROM bucket_details WHERE day=? AND role=? AND family=? AND mode=?');
        saveDetails ??= db.prepare('INSERT OR REPLACE INTO bucket_details VALUES (?, ?, ?, ?, ?)');
        const last = loadDetails.get(...args);
        if (last) add(extra, counters(last.metrics, DETAIL_KEYS));
        saveDetails.run(...args, JSON.stringify(extra));
      }
      add(balance, delta);
      const before = load.get(...args);
      if (before) add(delta, counters(before.metrics));
      save.run(...args, JSON.stringify(delta), updated);
    }
    if (adaptive.size) saveAdaptive(db, adaptive);
  }
  if (changed.size || exporting) {
    const schedule = db.prepare(`INSERT INTO reports(kind,start,revision,dirty) VALUES (?, ?, 1, 1)
      ON CONFLICT(kind,start) DO UPDATE SET revision=revision+1, dirty=1`);
    if (changed.size) {
      db.prepare('UPDATE balance SET metrics=?').run(JSON.stringify(balance));
      for (const day of changed) {
        schedule.run('daily', day);
        schedule.run('weekly', monday(day));
      }
    }
    if (exporting) schedule.run('export', '');
  }
}

function hasTable(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
}

// A full, older store must remain readable without allocating any pages.
// Link expiry to the last session of a day, not INSERT OR REPLACE on buckets.
function ensureDetails(db) {
  if (hasTable(db, 'bucket_details')) return;
  db.exec(`CREATE TABLE bucket_details(
    day TEXT, role TEXT, family TEXT, mode TEXT, metrics TEXT NOT NULL,
    PRIMARY KEY(day,role,family,mode)) WITHOUT ROWID;
    CREATE TRIGGER expire_details AFTER DELETE ON sessions
    WHEN NOT EXISTS (SELECT 1 FROM sessions WHERE day=OLD.day)
    BEGIN DELETE FROM bucket_details WHERE day=OLD.day; END`);
}

function adaptiveCounters(row) {
  dimensions(row, true);
  return counters(row.metrics, row.mode === 'adaptive' ? acceptedKeys : V5_KEYS);
}

function saveAdaptive(db, groups) {
  if (!hasTable(db, 'bucket_adaptive')) {
    db.exec(`CREATE TABLE bucket_adaptive(
      day TEXT, role TEXT, mode TEXT, metrics TEXT NOT NULL,
      PRIMARY KEY(day,role,mode)) WITHOUT ROWID;
      CREATE TRIGGER expire_adaptive AFTER DELETE ON sessions
      WHEN NOT EXISTS (SELECT 1 FROM sessions WHERE day=OLD.day)
      BEGIN DELETE FROM bucket_adaptive WHERE day=OLD.day; END`);
  }
  // Check retained totals across all days and modes before committing the IDs.
  const balance = {};
  for (const row of db.prepare('SELECT role, mode, metrics FROM bucket_adaptive').all()) {
    add(balance, adaptiveCounters(row));
  }
  const load = db.prepare('SELECT metrics FROM bucket_adaptive WHERE day=? AND role=? AND mode=?');
  const save = db.prepare('INSERT OR REPLACE INTO bucket_adaptive VALUES (?, ?, ?, ?)');
  for (const { args, delta } of groups.values()) {
    add(balance, delta);
    const last = load.get(...args);
    if (last) add(delta, counters(last.metrics, acceptedKeys));
    save.run(...args, JSON.stringify(delta));
  }
}

function moveAdaptive(modes, key, value) {
  increment(modes.assist, key, -value);
  if (!modes.assist[key]) delete modes.assist[key];
  increment(modes.adaptive, key, value);
}

function aggregateAdaptive(db, from, to, byMode, mainByMode) {
  if (!hasTable(db, 'bucket_adaptive')) return;
  let adaptive;
  const query = 'SELECT role, mode, metrics FROM bucket_adaptive WHERE day BETWEEN ? AND ?';
  for (const row of db.prepare(query).all(from, to)) {
    if (!adaptive) {
      adaptive = { totals: {}, byRole: { main: {}, sub: {} }, byMode: { observe: {}, assist: {}, adaptive: {} } };
      byMode.adaptive = {};
      mainByMode.adaptive = {};
    }
    const metrics = adaptiveCounters(row);
    for (const key of Object.keys(metrics)) {
      const value = metrics[key];
      if (V5_KEYS.has(key)) {
        const name = key.slice(3);
        increment(adaptive.totals, name, value);
        increment(adaptive.byRole[row.role], name, value);
        increment(adaptive.byMode[row.mode], name, value);
      } else {
        moveAdaptive(byMode, key, value);
        if (row.role === 'main') moveAdaptive(mainByMode, key, value);
      }
    }
  }
  return adaptive;
}

function aggregate(db, from, to) {
  const { sessions, relevant } = db.prepare(`SELECT count(DISTINCT session) AS sessions,
    count(DISTINCT CASE WHEN relevant THEN session END) AS relevant FROM sessions WHERE day BETWEEN ? AND ?`).get(from, to);
  const totals = {}, byRole = { main: {}, sub: {} }, byMode = { observe: {}, assist: {} }, byFamily = {};
  const mainByMode = { observe: {}, assist: {} };
  let updated = null;
  const query = hasTable(db, 'bucket_details') ? `SELECT b.*, d.metrics AS extra FROM buckets b
      LEFT JOIN bucket_details d USING(day,role,family,mode) WHERE b.day BETWEEN ? AND ?`
    : 'SELECT * FROM buckets WHERE day BETWEEN ? AND ?';
  for (const row of db.prepare(query).all(from, to)) {
    dimensions(row);
    check(FAMILIES.includes(row.family));
    check(new Date(row.updated).toISOString() === row.updated, 'STORAGE');
    if (!updated || row.updated > updated) updated = row.updated;
    const metrics = counters(row.metrics);
    if (row.extra != null) add(metrics, counters(row.extra, DETAIL_KEYS));
    add(totals, metrics);
    add(byRole[row.role], metrics);
    add(byFamily[row.family] ??= {}, metrics);
    add(byMode[row.mode], metrics);
    if (row.role === 'main') add(mainByMode[row.mode], metrics);
  }
  const bytesOnDisk = db.prepare('PRAGMA page_count').get().page_count * db.prepare('PRAGMA page_size').get().page_size;
  const report = { from, to, sessions, relevant, updated, totals, byRole, byFamily, byMode, mainByMode, bytesOnDisk };
  const adaptive = aggregateAdaptive(db, from, to, byMode, mainByMode);
  if (adaptive) report.adaptive = adaptive;
  return report;
}

async function metadata(path) {
  try { return await lstat(path); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
}

function unchanged(file, before) {
  const now = lstatSync(file, { throwIfNoEntry: false });
  check(before ? now?.isFile() && now.nlink === 1 && now.dev === before.dev && now.ino === before.ino &&
    now.ctimeMs === before.ctimeMs && now.mtimeMs === before.mtimeMs && now.size === before.size : !now, 'REPORT');
}

function hasPeriod(db, table, from, to) {
  return hasTable(db, table) && db.prepare(`SELECT 1 FROM ${table} WHERE day BETWEEN ? AND ? LIMIT 1`).get(from, to);
}

// Only exact bytes recorded for this path are ours, never a self-asserted JSON label.
// A committed preparation covers either outcome of a crash between rename and COMMIT.
async function stage(db, dir, clock, entry) {
  const { job } = entry;
  const { kind, start } = job;
  const manual = kind === 'export';
  check(manual ? start === '' : ['daily', 'weekly'].includes(kind) && validDay(start), 'STORAGE');
  const file = join(dir, manual ? 'export.json' : `${kind}-${start}.json`);
  entry.file = file;
  let from = manual ? clock.floor : start;
  let to = manual ? clock.today : kind === 'weekly' ? shift(start, 6) : start;
  const repairExport = manual && !job.dirty;
  const info = await metadata(file);
  entry.info = info;
  let before = null;
  if (repairExport && !info) return;
  if (info) {
    const readable = info.isFile() && info.nlink === 1 && info.size <= reportLimit;
    if (repairExport && !readable) return;
    check(readable, 'REPORT');
    const data = await readFile(file);
    before = digest(data);
    if (repairExport && before !== job.digest) return;
    check(before === job.digest || before === job.prepared, 'REPORT');
    if (!job.dirty) {
      // An older publisher can confirm its own digest without the side ledgers.
      // A manual snapshot is optional: repair only its original period.
      const saved = JSON.parse(data);
      if (saved.adaptive) return;
      if (manual) ({ from, to } = saved);
      const available = await retry(() => hasPeriod(db, 'bucket_adaptive', from, to) ||
        (!manual && !Object.keys(saved.totals).some(key => DETAIL_KEYS.has(key)) && hasPeriod(db, 'bucket_details', from, to)));
      if (!available) return;
    }
  }
  entry.before = before;
  const report = await transaction(db, () => {
    const current = db.prepare('SELECT revision FROM reports WHERE kind=? AND start=?').get(kind, start);
    if (current?.revision === job.revision) return aggregate(db, from, to);
  }, 'BEGIN');
  if (!report) return;
  entry.remove = !manual && !report.sessions;
  if (!entry.remove) {
    const text = JSON.stringify({ format, period: kind, ...report, analysis: assess(report) }, null, report.adaptive ? 0 : 2) + '\n';
    check(Buffer.byteLength(text) < reportLimit, 'LIMIT');
    entry.hash = digest(text);
    if (entry.hash !== before) {
      const path = join(dir, `nav-${randomUUID()}.tmp`);
      const handle = await open(path, 'wx', 0o600);
      entry.tmp = path;
      try { await handle.writeFile(text); } finally { await handle.close(); }
    }
  }
  return true;
}

// Two bounded commits for a batch, not two per file: a burst of independent
// writers must still get opportunities to acquire BEGIN IMMEDIATE for ingest.
async function commitReports(db, entries) {
  const prepared = await transaction(db, () => {
    const prepare = db.prepare(`UPDATE reports SET digest=?, prepared=?, dirty=1,
      revision=revision+1 WHERE kind=? AND start=? AND revision=?`);
    const ready = [];
    for (const entry of entries) {
      const { job, tmp, before, hash } = entry;
      if (tmp) {
        // Rotate the observed digest into the confirmed slot before replacing a prior
        // preparation. A rename may have survived rollback without advancing revision.
        try { unchanged(entry.file, entry.info); }
        catch { entry.failed = true; continue; }
        if (!prepare.run(before, hash, job.kind, job.start, job.revision).changes) continue;
      }
      ready.push(entry);
    }
    return ready;
  });
  if (!prepared.length) return false;
  for (const entry of prepared) if (entry.tmp) entry.job.revision++;
  let exported = await finishReports(db, prepared);
  for (const entry of prepared) {
    if (!entry.locked) continue;
    try { if (await finishReports(db, [entry])) exported = true; }
    catch { entry.failed = true; }
  }
  return exported;
}

function finishReports(db, prepared) {
  return transaction(db, () => {
    const current = db.prepare('SELECT revision FROM reports WHERE kind=? AND start=?');
    const clear = db.prepare('DELETE FROM reports WHERE kind=? AND start=?');
    const mark = db.prepare(`UPDATE reports SET revision=revision+1, dirty=0, digest=?, prepared=NULL
      WHERE kind=? AND start=?`);
    let exported = false;
    for (const entry of prepared) {
      const { job, file, info, remove, tmp, hash } = entry;
      const { kind, start } = job;
      if (current.get(kind, start)?.revision !== job.revision) continue;
      try {
        unchanged(file, info);
        if (remove) {
          if (info) { unlinkSync(file); entry.info = undefined; }
          clear.run(kind, start);
        } else {
          if (tmp) {
            renameSync(tmp, file);
            entry.tmp = undefined;
            entry.info = lstatSync(file);
          }
          mark.run(hash, kind, start);
          if (kind === 'export') exported = true;
        }
      } catch (e) {
        // A failed filesystem operation or statement must not discard other marks.
        // SQLite can roll back the entire transaction on resource exhaustion.
        if (db.isTransaction === false || db.inTransaction === false) throw e;
        if (sharingViolation(e)) {
          if (prepared.length === 1) throw e;
          entry.locked = true;
        } else entry.failed = true;
      }
    }
    return exported;
  });
}

async function publish(db, dir, clock, initial) {
  const jobs = await retry(() => db.prepare(`SELECT * FROM reports WHERE dirty=1
    ${initial ? "OR kind!='export' OR EXISTS (SELECT 1 FROM sqlite_schema WHERE name='bucket_adaptive')" : ''}
    ORDER BY kind, start`).all());
  let failed = false, exported = false, rescan = false;
  for (let offset = 0; offset < jobs.length; offset += 8) {
    const batch = jobs.slice(offset, offset + 8).map(job => ({ job }));
    const staged = [];
    try {
      for (const entry of batch) {
        try { if (await stage(db, dir, clock, entry)) staged.push(entry); }
        catch { entry.failed = true; }
      }
      if (staged.length && await commitReports(db, staged)) exported = true;
    } catch { failed = true; rescan = true; }
    finally {
      for (const entry of batch) {
        if (!entry.tmp) continue;
        try { await unlink(entry.tmp); } catch { failed = true; }
      }
    }
    for (const { failed: blocked, job } of batch) {
      if (!blocked) continue;
      // A damaged *clean* report discovered at startup also needs a durable retry.
      // Don't flag a stale reader when another writer already published its revision.
      try {
        const pending = await retry(() => job.dirty
          ? db.prepare('SELECT 1 FROM reports WHERE kind=? AND start=? AND revision=?').get(job.kind, job.start, job.revision)
          : db.prepare('UPDATE reports SET dirty=1 WHERE kind=? AND start=? AND revision=?').run(job.kind, job.start, job.revision).changes);
        if (pending) failed = true;
      } catch { failed = true; rescan = true; }
    }
  }
  return { failed, exported, rescan };
}

export function openStore(directory, { retention = 30, now = () => new Date() } = {}) {
  const dir = resolve(directory);
  let db, root, scannedVersion, closed = false, initial = true, tail = Promise.resolve();
  async function run(rows, period, exporting) {
    check(!closed, 'STORAGE');
    check(Number.isInteger(retention) && retention >= 1 && retention <= 365);
    check(Array.isArray(rows) && ['today', 'week', 'all'].includes(period));
    check(rows.length <= 4096, 'LIMIT');
    const updated = now().toISOString();
    const today = updated.slice(0, 10);
    const clock = { updated, today, floor: shift(today, 1 - retention) };
    await ensureRoot(dir);
    const current = await lstat(dir);
    if (db) check(current.dev === root.dev && current.ino === root.ino, 'STORAGE');
    else {
      root = current;
      db = await connect(dir);
    }
    await transaction(db, () => apply(db, rows, clock, exporting));
    // Check for older publishers on explicit reads, not on each batch flush.
    let rescan = initial;
    if (initial || !rows.length) {
      const version = await retry(() => db.prepare('PRAGMA data_version').get().data_version);
      rescan ||= version !== scannedVersion;
      scannedVersion = version;
    }
    let publication;
    try { publication = await publish(db, dir, clock, rescan); }
    catch { publication = { failed: true, rescan: true }; }
    initial = publication.rescan;
    if (exporting) {
      check(publication.exported, 'REPORT');
      return join(dir, 'export.json');
    }
    const from = period === 'week' ? monday(today) : period === 'today' ? today : clock.floor;
    const report = await transaction(db, () => aggregate(db, from, today), 'BEGIN');
    if (publication.failed) report.publicationError = 'REPORT';
    return report;
  }
  function enqueue(task) {
    const result = tail.then(() => retryWindow.run(performance.now() + retryBudgetMs, task))
      .catch(e => { throw e instanceof StoreError ? e : new StoreError('STORAGE'); });
    tail = result.catch(() => {});
    return result;
  }
  return {
    ingest: rows => enqueue(() => run(rows, 'week', false)),
    view: period => enqueue(() => run([], period, false)),
    exportReport: () => enqueue(() => run([], 'all', true)),
    close: () => enqueue(() => { if (!closed) db?.close(); closed = true; }),
  };
}
