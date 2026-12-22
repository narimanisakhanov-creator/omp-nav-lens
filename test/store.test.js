import assert from 'node:assert/strict';
import { chmod, link, mkdtemp, mkdir, open as openFile, readFile, readdir, rename, rm, stat, symlink, truncate, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { hash } from 'node:crypto';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { openStore } from '../src/store.js';
import { DETAIL_KEYS, FAMILIES, KEYS } from '../src/metrics.js';
import { V5_KEYS } from '../src/vocabulary.js';

const today = '2026-12-13'; // Sunday
const monday = '2026-12-07';
const fixed = () => new Date(`${today}T23:59:59Z`);
const dbName = 'nav-lens.sqlite';
const daily = `daily-${today}.json`;
const weekly = `weekly-${monday}.json`;
const hex = n => n.toString(16).padStart(32, '0');
function row(n, extra) {
  return { id: hex(n), session: hex(123), day: today, role: 'main', family: 'astra',
    mode: 'observe', metrics: { calls: 1, code: 1 }, ...extra };
}
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'nav-store-'));
  const stores = [];
  t.after(async () => {
    for (const store of stores) await store.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  return {
    dir,
    open(options) {
      const store = openStore(dir, { now: fixed, ...options });
      stores.push(store);
      return store;
    },
    read: async name => JSON.parse(await readFile(join(dir, name), 'utf8')),
  };
}

test('deduplicates across batches and restarts, splitting totals without inflating relevant sessions', async t => {
  const { open, read } = await fixture(t);
  const store = open();
  const first = await store.ingest([
    row(1), row(1), row(2, { day: monday, mode: 'assist' }),
    row(3, { session: hex(124), role: 'sub', family: 'sol' }),
    row(4, { session: hex(125), metrics: { calls: 1, faults: 1 } }),
    row(5, { day: '2026-12-06', session: hex(126) }),
  ]);
  assert.equal(first.from, monday);
  assert.equal(first.to, today);
  assert.equal(first.sessions, 3);
  assert.equal(first.relevant, 1);
  assert.equal(first.totals.calls, 4);
  assert.equal(first.byRole.sub.code, 1);
  assert.equal(first.byRole.main.calls, 3);
  assert.equal(first.byFamily.sol.calls, 1);
  assert.equal(first.byMode.assist.calls, 1);
  assert.ok(first.bytesOnDisk > 0);
  assert.equal(first.updated, fixed().toISOString());
  assert.equal((await read(weekly)).analysis.regression, true);
  assert.equal((await read(daily)).totals.calls, 3);
  await store.close();
  const next = open();
  assert.equal((await next.ingest([row(1, { metrics: { calls: 100 } })])).totals.calls, 4);
  assert.equal((await next.view('today')).totals.code, 2);
  assert.equal((await next.view('all')).totals.calls, 5);
  const path = await next.exportReport();
  assert.ok(isAbsolute(path));
  const text = await readFile(path, 'utf8');
  assert.equal(JSON.parse(text).totals.calls, 5);
  for (const fragment of [hex(123), hex(3), '"id"', '"session"', path]) assert.ok(!text.includes(fragment));
});

test('extended counters survive restart and an older writer without entering its closed vocabulary', async t => {
  const { dir, open, read } = await fixture(t);
  const store = open();
  const direct = row(10, { metrics: { calls: 1, repeatResults: 1, repeatReadExact: 1 } });
  await store.ingest([direct, direct, row(11, { role: 'sub', metrics: { repeatSubExact: 1, repeatResults: 1 } })]);
  await store.close();
  const previous = new DatabaseSync(join(dir, dbName));
  try {
    for (const { metrics } of previous.prepare('SELECT metrics FROM buckets UNION ALL SELECT metrics FROM balance').all()) {
      assert.doesNotMatch(metrics, /repeatReadExact|repeatSubExact/);
    }
    previous.exec(`UPDATE buckets SET metrics='{"calls":2,"repeatResults":1}' WHERE role='main';
      UPDATE balance SET metrics='{"calls":2,"repeatResults":2}'`);
  } finally { previous.close(); }
  const next = open();
  const result = await next.ingest([direct, row(12, { metrics: { calls: 1, lspErrors: 1,
    lspFailSymbol: 1, lspLangPython: 1, lspOp_references: 1 } })]);
  assert.equal(result.totals.calls, 3);
  assert.equal(result.byRole.main.repeatReadExact, 1);
  assert.equal(result.mainByMode.observe.lspLangPython, 1);
  assert.equal(result.byFamily.astra.repeatSubExact, 1);
  assert.equal(result.byMode.observe.lspOp_references, 1);
  await next.exportReport();
  for (const file of [daily, weekly, 'export.json']) assert.deepEqual((await read(file)).totals, result.totals);
  await assert.rejects(next.ingest([row(13, { metrics: { lspOp_private: 1 } })]), { code: 'INVALID' });
  await next.close();
  const later = open({ now: () => new Date('2027-02-01T00:00:00Z') });
  assert.deepEqual((await later.view('all')).totals, {});
  const db = new DatabaseSync(join(dir, dbName), { readOnly: true });
  try { assert.equal(db.prepare('SELECT count(*) AS n FROM bucket_details').get().n, 0); }
  finally { db.close(); }
});
test('an old process cannot resurrect classifications after pruning and republishing a day', async t => {
  const { dir, open, read } = await fixture(t);
  const store = open();
  await store.ingest([row(1, { metrics: { calls: 1, repeatResults: 1, repeatReadExact: 1 } })]);
  await store.close();
  const previous = new DatabaseSync(join(dir, dbName));
  try {
    const repaired = open();
    await repaired.view('today');
    for (const name of [daily, weekly]) {
      const snapshot = await read(name);
      delete snapshot.totals.repeatReadExact;
      const body = JSON.stringify(snapshot);
      await writeFile(join(dir, name), body);
      previous.prepare('UPDATE reports SET digest=?, dirty=0 WHERE kind=?').run(hash('sha256', body), snapshot.period);
    }
    await repaired.view('today');
    await repaired.close();
    for (const name of [daily, weekly]) assert.equal((await read(name)).totals.repeatReadExact, 1);
    previous.exec(`DELETE FROM seen; DELETE FROM sessions; DELETE FROM buckets; UPDATE balance SET metrics='{}'`);
  } finally { previous.close(); }
  const late = await open().ingest([row(2, { metrics: { calls: 1, repeatResults: 1, repeatNoPair: 1 } })]);
  assert.deepEqual(late.totals, { calls: 1, repeatResults: 1, repeatNoPair: 1 });
});

test('adaptive shares legacy assist buckets but never its counters or breakdown in new reports', async t => {
  const { dir, open, read } = await fixture(t);
  const first = open();
  const old = await first.ingest([row(1, { mode: 'assist', metrics: { calls: 2, repeatReadExact: 1 } })]);
  assert.equal(old.adaptive, undefined);
  assert.equal(old.byMode.adaptive, undefined);
  const action = row(2, { mode: 'adaptive', metrics: { calls: 3, repeatReadExact: 2, hints: 1,
    v5_read_actions: 1, v5_outcome_success: 3 } });
  await first.ingest([action, action,
    row(3, { mode: 'assist', metrics: { calls: 1, v5_grep_samples: 1 } }),
    row(4, { role: 'sub', family: 'sol', mode: 'adaptive', metrics: { calls: 2, v5_outcome_success: 2 } }),
    row(5, { day: monday, metrics: { calls: 4, v5_outcome_unknown: 4 } })]);
  await first.close();
  const legacy = new DatabaseSync(join(dir, dbName));
  try {
    assert.equal(legacy.prepare('PRAGMA user_version').get().user_version, 3);
    for (const { mode, metrics } of legacy.prepare('SELECT mode, metrics FROM buckets').all()) {
      assert.ok(['observe', 'assist'].includes(mode));
      assert.ok(Object.keys(JSON.parse(metrics)).every(key => KEYS.includes(key)));
    }
    const balance = JSON.parse(legacy.prepare('SELECT metrics FROM balance').get().metrics);
    assert.deepEqual(balance, { calls: 12, hints: 1 });
    const detail = legacy.prepare('SELECT mode, metrics FROM bucket_details').get();
    assert.equal(detail.mode, 'assist');
    assert.deepEqual(JSON.parse(detail.metrics), { repeatReadExact: 3 });
    const bucket = legacy.prepare("SELECT metrics FROM buckets WHERE role='main' AND mode='assist'").get();
    assert.deepEqual(JSON.parse(bucket.metrics), { calls: 6, hints: 1 });
    legacy.exec(`UPDATE buckets SET metrics='{"calls":7,"hints":1}' WHERE role='main' AND mode='assist';
      UPDATE balance SET metrics='{"calls":13,"hints":1}'`);
  } finally { legacy.close(); }
  const next = open();
  const result = await next.ingest([action, row(6, { mode: 'adaptive', metrics: { calls: 1 } })]);
  assert.deepEqual(result.totals, { calls: 14, hints: 1, repeatReadExact: 3 });
  assert.deepEqual(result.byFamily.astra, { calls: 12, hints: 1, repeatReadExact: 3 });
  assert.deepEqual(result.byRole.sub, { calls: 2 });
  assert.deepEqual(result.byMode.assist, { calls: 4, repeatReadExact: 1 });
  assert.deepEqual(result.mainByMode.assist, result.byMode.assist);
  assert.deepEqual(result.byMode.adaptive, { calls: 6, hints: 1, repeatReadExact: 2 });
  assert.deepEqual(result.mainByMode.adaptive, { calls: 4, hints: 1, repeatReadExact: 2 });
  assert.deepEqual(result.adaptive, {
    totals: { read_actions: 1, outcome_success: 5, grep_samples: 1, outcome_unknown: 4 },
    byMode: { observe: { outcome_unknown: 4 }, assist: { grep_samples: 1 }, adaptive: { read_actions: 1, outcome_success: 5 } },
    byRole: { main: { read_actions: 1, outcome_success: 3, grep_samples: 1, outcome_unknown: 4 }, sub: { outcome_success: 2 } },
  });
  assert.equal((await read(daily)).adaptive.totals.outcome_unknown, undefined);
  await next.exportReport();
  for (const name of [weekly, 'export.json']) {
    const report = await read(name);
    assert.deepEqual(report.adaptive, result.adaptive);
    assert.deepEqual(report.byMode, result.byMode);
    assert.doesNotMatch(JSON.stringify(report), /v5_|"session"|"id"/);
  }
});

test('repair restores adaptive data after legacy publication, but does not recreate or claim manual exports', async t => {
  const { dir, open, read } = await fixture(t);
  const store = open();
  await store.ingest([row(1, { mode: 'adaptive', metrics: { calls: 1, repeatReadExact: 1, v5_read_samples: 1 } })]);
  const exported = await store.exportReport();
  const legacy = new DatabaseSync(join(dir, dbName));
  try {
    for (const name of [daily, weekly, 'export.json']) {
      const report = await read(name);
      delete report.adaptive;
      for (const modes of [report.byMode, report.mainByMode]) {
        modes.assist = modes.adaptive;
        delete modes.adaptive;
      }
      const body = JSON.stringify(report);
      await writeFile(join(dir, name), body);
      legacy.prepare('UPDATE reports SET digest=?, dirty=0 WHERE kind=?').run(hash('sha256', body), report.period);
    }
    await store.view('week');
    for (const name of [daily, weekly, 'export.json']) {
      const report = await read(name);
      assert.deepEqual(report.adaptive.totals, { read_samples: 1 });
      assert.deepEqual(report.mainByMode.assist, {});
      assert.deepEqual(report.byMode.adaptive, { calls: 1, repeatReadExact: 1 });
    }
    await rm(exported);
    await open().view('all');
    await assert.rejects(stat(exported), { code: 'ENOENT' });
    await writeFile(exported, 'user data');
    await open().view('all');
    assert.equal(await readFile(exported, 'utf8'), 'user data');
    legacy.exec(`DELETE FROM sessions; DELETE FROM seen; DELETE FROM buckets; UPDATE balance SET metrics='{}'`);
  } finally { legacy.close(); }
  const reused = await store.ingest([row(1, { mode: 'assist' })]);
  assert.deepEqual(reused.byMode, { observe: {}, assist: { calls: 1, code: 1 } });
  assert.equal(reused.adaptive, undefined);
  assert.equal((await read(daily)).adaptive, undefined);
});

test('a retained adaptive overflow rolls back both ledgers and releases the ID for replay after expiry', async t => {
  const { open } = await fixture(t);
  const store = open();
  await store.ingest([row(1, { day: monday, metrics: { v5_childTokens: Number.MAX_SAFE_INTEGER } })]);
  const next = row(2, { role: 'sub', family: 'sol', mode: 'adaptive', metrics: { calls: 1, v5_childTokens: 1 } });
  await assert.rejects(store.ingest([row(3, { metrics: { calls: 2, repeatReadExact: 2 } }), next]), { code: 'LIMIT' });
  assert.equal((await store.view('today')).sessions, 0);
  const retained = await open({ retention: 1 }).ingest([next]);
  assert.deepEqual(retained.totals, { calls: 1 });
  assert.deepEqual(retained.adaptive.totals, { childTokens: 1 });
  assert.deepEqual(retained.byMode.adaptive, { calls: 1 });
});

test('dense reports keep every approved counter below the 64 KiB legacy reader limit', async t => {
  const { dir, open, read } = await fixture(t);
  const store = open();
  const amount = Math.floor(Number.MAX_SAFE_INTEGER / (6 * FAMILIES.length));
  const metrics = Object.fromEntries([...KEYS, ...DETAIL_KEYS, ...V5_KEYS].map(key => [key, amount]));
  const rows = [];
  for (const family of FAMILIES) for (const role of ['main', 'sub']) for (const mode of ['observe', 'assist', 'adaptive']) {
    rows.push(row(rows.length + 1, { family, role, mode, metrics }));
  }
  await store.ingest(rows);
  await store.exportReport();
  for (const name of [daily, weekly, 'export.json']) {
    assert.ok((await stat(join(dir, name))).size < 64 * 1024);
    const report = await read(name);
    assert.equal(report.byFamily.astra.calls, amount * 6);
    assert.equal(report.adaptive.totals.route_markerBytes, amount * rows.length);
    assert.equal(report.adaptive.byMode.adaptive.grep_samples, amount * FAMILIES.length * 2);
  }
});

test('a detail overflow across families cannot leave a committed event', async t => {
  const { open } = await fixture(t);
  const store = open();
  await store.ingest([row(1, { metrics: { repeatSize: Number.MAX_SAFE_INTEGER } })]);
  await assert.rejects(store.ingest([row(2, { family: 'other', metrics: { repeatSize: 1 } })]), { code: 'LIMIT' });
  await store.close();
  const reopened = open();
  assert.equal((await reopened.view('today')).totals.repeatSize, Number.MAX_SAFE_INTEGER);
  assert.equal((await reopened.ingest([row(2)])).totals.calls, 1);
});

test('a full pre-extension store can reclaim expired pages before adding breakdowns', async t => {
  const { dir, open } = await fixture(t);
  const store = open();
  await store.ingest([row(1)]);
  await store.close();
  const db = new DatabaseSync(join(dir, dbName));
  try {
    db.exec('VACUUM');
    // One WITHOUT ROWID tree: no duplicate overflow allocation in a secondary index.
    const insert = db.prepare('INSERT INTO sessions VALUES (?, ?, 0)');
    const count = () => db.prepare('PRAGMA page_count').get().page_count;
    const size = db.prepare('PRAGMA page_size').get().page_size;
    const capacity = 32 * 1024 * 1024 / size;
    db.exec(`PRAGMA max_page_count=${capacity}`);
    db.exec('BEGIN');
    let id = 100;
    while (count() < capacity - 4) {
      const chunk = Math.min(256, capacity - count() - 3);
      insert.run(today, hex(id++).padEnd(chunk * (size - 4), 'a'));
    }
    db.exec('COMMIT');
    while (count() < capacity) insert.run(today, hex(id++).padEnd(size - 4, 'a'));
    assert.equal(count(), capacity);
    assert.equal(db.prepare('PRAGMA freelist_count').get().freelist_count, 0);
  } finally { db.close(); }
  const reader = open();
  assert.equal((await reader.view('all')).totals.calls, 1);
  await reader.close();
  const later = open({ now: () => new Date('2027-02-01T00:00:00Z') });
  const report = await later.view('all');
  assert.deepEqual(report.totals, {});
  assert.equal(report.publicationError, undefined);
  const after = await later.ingest([row(3, { day: '2027-02-01', metrics: { repeatReadExact: 1, repeatResults: 1 } })]);
  assert.equal(after.totals.repeatReadExact, 1);
});
test('main error shares exclude subagents in both directions, including on disk', async t => {
  const { open, read } = await fixture(t);
  const store = open();
  assert.deepEqual((await store.view('all')).mainByMode, { observe: {}, assist: {} });
  const first = await store.ingest([
    row(1, { metrics: { calls: 100, errors: 1 } }),
    row(2, { mode: 'assist', metrics: { calls: 100, errors: 2 } }),
    row(3, { role: 'sub', metrics: { calls: 100, errors: 50 } }),
  ]);
  assert.deepEqual(first.byMode.observe, { calls: 200, errors: 51 });
  assert.deepEqual(first.mainByMode, { observe: { calls: 100, errors: 1 }, assist: { calls: 100, errors: 2 } });
  assert.equal((await read(weekly)).analysis.regression, true);
  const next = await store.ingest([
    row(4, { metrics: { calls: 100, errors: 3 } }),
    row(5, { role: 'sub', metrics: { calls: 3000 } }),
  ]);
  assert.deepEqual((await read(daily)).mainByMode, next.mainByMode);
  assert.equal((await read(weekly)).analysis.regression, false);
});

test('concurrent independent connections publish the union, even with shared event IDs', async t => {
  const { dir, open, read } = await fixture(t);
  const source = `
    const { workerData } = require('node:worker_threads');
    import(workerData.url).then(async ({ openStore }) => {
      const db = openStore(workerData.dir, { now: () => new Date(workerData.at) });
      try { for (const batch of workerData.batches) await db.ingest(batch); }
      finally { await db.close(); }
    });`;
  const outcomes = await Promise.allSettled([100, 200, 300, 400].map(n => new Promise((resolve, reject) => {
    const worker = new Worker(source, { eval: true, workerData: {
      url: new URL('../src/store.js', import.meta.url).href, dir, at: fixed(),
      batches: Array.from({ length: 8 }, (_, index) => [row(index + 1), row(n + index),
        row(n + 50 + index, { day: monday })]),
    } });
    worker.once('error', reject);
    worker.once('exit', code => code ? reject(new Error(`worker ${code}`)) : resolve());
  })));
  for (const outcome of outcomes) if (outcome.status === 'rejected') throw outcome.reason;
  assert.equal((await read(daily)).totals.calls, 40);
  assert.equal((await read(`daily-${monday}.json`)).totals.calls, 32);
  assert.equal((await read(weekly)).totals.calls, 72);
  // Inspect before view() can repair an incomplete publication on startup.
  const check = new DatabaseSync(join(dir, dbName), { readOnly: true });
  try {
    assert.equal(check.prepare('SELECT count(*) AS pending FROM reports WHERE dirty OR prepared IS NOT NULL').get().pending, 0);
  } finally { check.close(); }
  assert.deepEqual((await readdir(dir)).filter(name => name.endsWith('.tmp')), []);
  assert.equal((await open().view('all')).totals.calls, 72);
});

test('a held writer lock yields to the event loop, times out safely and allows replay', async t => {
  const { dir, open } = await fixture(t);
  const store = open();
  await store.ingest([row(1)]);
  const other = new DatabaseSync(join(dir, dbName));
  try {
    other.exec('BEGIN IMMEDIATE');
    // A burst of competing publishers can outlast the old 250 ms lock window.
    // The timer can release this writer only if SQLite yields to the event loop.
    const release = setTimeout(() => other.exec('ROLLBACK'), 325);
    try {
      assert.equal((await store.ingest([row(2)])).totals.calls, 2);
      assert.equal(JSON.parse(await readFile(join(dir, weekly), 'utf8')).totals.calls, 2);
    } finally { clearTimeout(release); }
    other.exec('BEGIN IMMEDIATE');
    await assert.rejects(store.ingest([row(3)]), { code: 'BUSY' });
    other.exec('ROLLBACK');
    assert.equal((await store.ingest([row(3)])).totals.calls, 3);
  } finally { other.close(); }
});

test('reopens after a report write fails and repairs missing files without rewriting clean reports', async t => {
  const { dir, open, read } = await fixture(t);
  const store = open();
  await store.ingest([row(1)]);
  await rm(join(dir, weekly));
  await mkdir(join(dir, weekly));
  const report = await store.ingest([row(2)]);
  assert.equal(report.publicationError, 'REPORT');
  assert.equal(report.totals.calls, 2);
  assert.equal((await read(daily)).totals.calls, 2);
  await store.close();
  await rm(join(dir, weekly), { recursive: true });
  const next = open();
  assert.equal((await next.ingest([])).totals.calls, 2);
  for (const file of [daily, weekly]) assert.equal((await read(file)).totals.calls, 2);
  await next.close();
  await rm(join(dir, daily));
  const time = new Date('2001-01-01T00:00:00Z');
  await utimes(join(dir, weekly), time, time);
  const reopened = open();
  await reopened.view('week');
  await reopened.ingest([row(2)]);
  assert.equal((await read(daily)).totals.calls, 2);
  assert.equal((await stat(join(dir, weekly))).mtimeMs, time.getTime());
});

test('a corrupt clean daily stays pending without blocking new days, reads or explicit export', async t => {
  const { dir, open, read } = await fixture(t);
  const first = open();
  await first.ingest([row(1)]);
  await first.close();
  const file = join(dir, daily);
  await writeFile(file, 'user data');
  const next = open();
  assert.equal((await next.view('today')).publicationError, 'REPORT');
  const report = await next.ingest([row(2, { day: monday })]);
  assert.equal(report.publicationError, 'REPORT');
  assert.equal(report.totals.calls, 2);
  assert.equal((await read(weekly)).totals.calls, 2);
  assert.equal((await read(`daily-${monday}.json`)).totals.calls, 1);
  assert.equal(await next.exportReport(), join(dir, 'export.json'));
  assert.equal((await read('export.json')).totals.calls, 2);
  assert.equal(await readFile(file, 'utf8'), 'user data');
  await rm(file);
  assert.equal((await next.view('all')).publicationError, undefined);
  assert.equal((await read(daily)).totals.calls, 1);
});

test('matching format labels and hard links are not proof of ownership, including for export', async t => {
  const { dir, open, read } = await fixture(t);
  const store = open();
  const fake = JSON.stringify({ format: 'omp-nav-lens/1', period: 'daily', from: today, note: 'keep' });
  await writeFile(join(dir, daily), fake);
  assert.equal((await store.ingest([row(1)])).publicationError, 'REPORT');
  assert.equal(await readFile(join(dir, daily), 'utf8'), fake);
  const path = await store.exportReport();
  const replacement = JSON.stringify({ ...await read('export.json'), note: 'keep' });
  await writeFile(path, replacement);
  await assert.rejects(store.exportReport(), { code: 'REPORT' });
  assert.equal(await readFile(path, 'utf8'), replacement);
  await rm(path);
  await rm(join(dir, daily));
  await link(join(dir, weekly), join(dir, 'shared'));
  assert.equal((await store.ingest([row(2)])).publicationError, 'REPORT');
  assert.equal((await read(weekly)).totals.calls, 1);
  assert.equal((await read(daily)).totals.calls, 2);
  await rm(join(dir, 'shared'));
  assert.equal((await store.view('week')).publicationError, undefined);
  assert.equal((await read(weekly)).totals.calls, 2);
});

test('a partial stage write is cleaned without interfering with other jobs or unrelated temp files', async t => {
  const { dir, open, read } = await fixture(t);
  const unrelated = join(dir, 'nav-other.tmp');
  const handle = await openFile(unrelated, 'wx');
  const prototype = Object.getPrototypeOf(handle);
  await handle.close();
  const write = prototype.writeFile;
  const failure = t.mock.method(prototype, 'writeFile', async function (contents, ...args) {
    if (!String(contents).includes('"period": "daily"')) return write.call(this, contents, ...args);
    await write.call(this, 'partial');
    throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
  });
  const store = open();
  const report = await store.ingest([row(1)]);
  failure.mock.restore();
  assert.equal(report.publicationError, 'REPORT');
  assert.equal((await read(weekly)).totals.calls, 1);
  assert.deepEqual((await readdir(dir)).filter(name => name.endsWith('.tmp')), ['nav-other.tmp']);
  assert.equal((await store.ingest([row(1)])).publicationError, undefined);
  assert.equal((await read(daily)).totals.calls, 1);
});

test('rename followed by SQLite rollback remains recoverable across writers, reopen and expiry', async t => {
  const { dir, open, read } = await fixture(t);
  const first = open(), second = open();
  await first.ingest([row(1)]);
  const control = new DatabaseSync(join(dir, dbName));
  try {
    control.exec(`CREATE TRIGGER interrupt_mark BEFORE UPDATE ON reports
      WHEN NEW.dirty=0 AND NEW.kind='daily' BEGIN SELECT RAISE(ABORT, 'interrupted'); END`);
    assert.equal((await first.ingest([row(2)])).publicationError, 'REPORT');
    assert.equal((await read(daily)).totals.calls, 2);
    assert.equal((await read(weekly)).totals.calls, 2);
    control.exec(`DROP TRIGGER interrupt_mark;
      CREATE TRIGGER interrupt_mark BEFORE UPDATE ON reports
      WHEN NEW.dirty=0 AND NEW.kind='weekly' BEGIN SELECT RAISE(ROLLBACK, 'interrupted'); END`);
    assert.equal((await second.ingest([row(3)])).publicationError, 'REPORT');
    assert.equal((await read(daily)).totals.calls, 3);
    assert.equal((await read(weekly)).totals.calls, 3);
    assert.equal(control.prepare('SELECT count(*) AS pending FROM reports WHERE dirty=1').get().pending, 2);
    control.exec('DROP TRIGGER interrupt_mark');
  } finally { control.close(); }
  await first.close();
  await second.close();
  const later = open({ now: () => new Date('2027-02-01T00:00:00Z') });
  const report = await later.view('all');
  assert.equal(report.sessions, 0);
  assert.equal(report.publicationError, undefined);
  assert.deepEqual((await readdir(dir)).filter(name => name.endsWith('.json')), []);
});

test('expiry preserves an unfamiliar replacement and retries removal once owned bytes are restored', async t => {
  const { dir, open } = await fixture(t);
  const store = open();
  await store.ingest([row(1)]);
  await store.close();
  const file = join(dir, daily);
  const original = await readFile(file);
  const changed = Buffer.concat([original, Buffer.from(' ')]);
  await writeFile(file, changed);
  const later = open({ now: () => new Date('2027-02-01T00:00:00Z') });
  assert.equal((await later.view('all')).publicationError, 'REPORT');
  assert.deepEqual(await readFile(file), changed);
  await writeFile(file, original);
  assert.equal((await later.view('all')).publicationError, undefined);
  await assert.rejects(stat(file), { code: 'ENOENT' });
});

test('a redirected root is rejected before creating storage', async t => {
  const { dir } = await fixture(t);
  const target = join(dir, 'target'), root = join(dir, 'root');
  await mkdir(target, { mode: 0o700 });
  await symlink(target, root, 'junction');
  const store = openStore(root, { now: fixed });
  try { await assert.rejects(store.ingest([row(1)]), { code: 'STORAGE' }); }
  finally { await store.close(); }
  assert.deepEqual(await readdir(target), []);
});

test('an open connection never publishes into a replacement directory', { skip: process.platform === 'win32' }, async t => {
  const { dir } = await fixture(t);
  const root = join(dir, 'root');
  const store = openStore(root, { now: fixed });
  try {
    await store.ingest([row(1)]);
    await rename(root, join(dir, 'old'));
    await mkdir(root, { mode: 0o700 });
    await assert.rejects(store.ingest([row(2)]), { code: 'STORAGE' });
    assert.deepEqual(await readdir(root), []);
  } finally { await store.close(); }
});

test('an open store rechecks privacy before applying the next batch', { skip: process.platform === 'win32' }, async t => {
  const { dir, open } = await fixture(t);
  const store = open();
  await store.ingest([row(1)]);
  await chmod(dir, 0o755);
  try { await assert.rejects(store.ingest([row(2)]), { code: 'STORAGE' }); }
  finally { await chmod(dir, 0o700); }
  assert.equal((await store.view('all')).totals.calls, 1);
});

test('UTC rollover, late events and sleep prune only expired owned data, including partial weeks', async t => {
  const { dir, open, read } = await fixture(t);
  let clock = fixed();
  const store = open({ retention: 3, now: () => clock });
  const unrelated = join(dir, 'daily-2000-01-01.json');
  await writeFile(unrelated, 'keep');
  await store.ingest([row(1, { day: '2026-12-11' }), row(2)]);
  clock = new Date('2026-12-14T00:00:00Z');
  const empty = await store.view('week');
  assert.equal(empty.from, '2026-12-14');
  assert.equal(empty.sessions, 0);
  assert.equal(empty.updated, null);
  assert.equal((await read(weekly)).totals.calls, 1);
  assert.equal((await store.ingest([row(3), row(4, { day: '2026-12-14' })])).totals.calls, 1);
  assert.equal((await read(weekly)).totals.calls, 2);
  assert.equal((await read('weekly-2026-12-14.json')).totals.calls, 1);
  assert.equal((await store.view('all')).totals.calls, 3);
  await writeFile(join(dir, daily), 'replacement by user');
  clock = new Date('2027-01-10T12:00:00Z');
  assert.equal((await store.view('all')).sessions, 0);
  assert.equal(await readFile(unrelated, 'utf8'), 'keep');
  assert.equal(await readFile(join(dir, daily), 'utf8'), 'replacement by user');
  assert.deepEqual((await readdir(dir)).filter(name => name.endsWith('.json')).sort(), ['daily-2000-01-01.json', daily]);
});

test('only strict pseudonyms, dates, dimensions and additive counters reach disk, atomically', async t => {
  const { dir, open } = await fixture(t);
  const store = open();
  const secret = 'private-input';
  for (const bad of [
    { session: secret }, { id: 'A'.repeat(32) }, { family: secret }, { role: 'advisor' }, { mode: 'off' },
    { day: '2026-11-31' }, { day: '2026-12-14' }, { day: '2026-1-01' }, { input: secret },
    { metrics: { [secret]: 1 } }, { metrics: { code: -1 } }, { metrics: { code: 0.1 } },
    { metrics: { calls: Number.MAX_SAFE_INTEGER + 1 } }, { metrics: { calls: secret } },
    { metrics: { [`v5_${secret}`]: 1 } }, { metrics: { v5_read_actions: secret } },
    { metrics: { v5_read_samples: -1 } }, { metrics: { v5_read_actions: 0.1 } },
    { metrics: { v5_elapsedMs: Number.MAX_SAFE_INTEGER + 1 } }, { metrics: { v5_outcome_private: 1 } },
    { metrics: { calls: 1, toJSON: () => secret } }, { metrics: ['private-input'] },
  ]) await assert.rejects(store.ingest([row(1), row(2, bad)]), { code: 'INVALID' });
  assert.equal((await store.view('all')).sessions, 0);
  await assert.rejects(store.ingest(Array(4097).fill(row(1))), { code: 'LIMIT' });
  await store.ingest([row(1, { metrics: { bytes: Number.MAX_SAFE_INTEGER } })]);
  await assert.rejects(store.ingest([row(2, { metrics: { bytes: 1 } })]), { code: 'LIMIT' });
  assert.equal((await store.view('week')).totals.bytes, Number.MAX_SAFE_INTEGER);
  await store.close();
  for (const file of await readdir(dir)) assert.ok(!(await readFile(join(dir, file))).includes(secret));
});

test('unreleased schema 2 is left untouched, not silently upgraded or initialized', async t => {
  const { dir, open } = await fixture(t);
  const path = join(dir, dbName);
  const other = new DatabaseSync(path);
  other.exec('PRAGMA application_id=0x4e41564c; PRAGMA user_version=2; CREATE TABLE previous(data TEXT)');
  other.close();
  const before = await readFile(path);
  await assert.rejects(open().view('all'), { code: 'STORAGE' });
  assert.deepEqual(await readFile(path), before);
});

test('unavailable, foreign, corrupt and oversized storage is not replaced or exposed', async t => {
  const { dir, open } = await fixture(t);
  const file = join(dir, dbName);
  const secret = 'private-path';
  await writeFile(file, secret);
  const blocked = openStore(file);
  await assert.rejects(blocked.view('week'), { code: 'STORAGE' });
  await blocked.close();
  await assert.rejects(open().ingest([row(1)]), e => e.code === 'STORAGE' && !e.message.includes(dir));
  assert.equal(await readFile(file, 'utf8'), secret);
  await rm(file);
  const foreign = new DatabaseSync(file);
  foreign.exec('CREATE TABLE other(data TEXT)');
  foreign.close();
  const before = await readFile(file);
  await assert.rejects(open().view('all'), { code: 'STORAGE' });
  assert.deepEqual(await readFile(file), before);
  await truncate(file, 32 * 1024 * 1024 + 1);
  await assert.rejects(open().view('today'), { code: 'LIMIT' });
  assert.equal((await stat(file)).size, 32 * 1024 * 1024 + 1);
});
