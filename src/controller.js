import { createHash } from 'node:crypto';
import { createStats } from './stats.js';
import { project, queryKey, repeatRejection } from './projection.js';
import { fileRevision } from './revision.js';
import { openStore } from './store.js';
import { FAMILIES } from './metrics.js';
import { assess } from './policy.js';
import { healthLog, safeCode } from './health.js';

const digest = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
// Bind a projected occurrence to the actual tool event, not just its reusable call ID.
function resultTag(key, text, result) {
  const evidence = [key, result.details, result.revision, result.tag, result.scope];
  // The host may omit its separate TUI rendering from the model's copy.
  const metadata = JSON.stringify(evidence, (name, value) => name === 'displayContent' ? undefined : value);
  return createHash('sha256').update(metadata).update(text).digest('hex');
}
const family = id => FAMILIES.find(key => id?.toLowerCase().includes(key)) ?? 'other';
const supported = ctx => ctx.agent.kind === 'main' && ctx.model?.api === 'openai-completions';
const advisor = ctx => ctx.agent?.id === 'advisor' && ctx.agent.kind === 'sub' && ctx.agent.name === 'advisor';
const modes = ['assist', 'observe', 'off'];
const actions = ['status', 'report', 'today', 'week', 'health', 'help', 'export'];
const day = () => new Date().toISOString().slice(0, 10);
const queueLimit = 1024;

function remember(map, key, value) {
  let evicted;
  if (map.size >= 4096) {
    evicted = map.keys().next().value;
    map.delete(evicted);
  }
  map.set(key, value);
  return evicted;
}

// State belongs to one OMP binding. Never reconstruct call counts from history.
export function controller({ dir, host, retention, disabled, activeTools }) {
  const store = disabled ? null : openStore(dir, { retention });
  const observed = new Map(), searches = new Map(), pendingRepeats = new Map();
  let mode = disabled ? 'off' : 'observe', stats = createStats(), totals = {}, snapshot;
  let session, stamp, checked, error, lastCheck, week, pending = [], batch, writing, timer;
  let ready, probe, logging, stopped = false, generation = 0;

  function stopAssist() {
    if (mode !== 'assist') return;
    mode = 'observe';
    snapshot = undefined;
    clearSearches();
  }
  function fault(code) {
    snapshot = undefined;
    stopAssist();
    if (disabled || error === code) return;
    error = safeCode(code);
    logging = healthLog(dir, error).catch(() => { /* An unwritable root can only be reported in memory. */ });
  }
  function clearSearches() {
    searches.clear();
    pendingRepeats.clear();
  }
  function reset(changeMode) {
    generation++;
    if (changeMode && mode !== 'off') mode = 'observe';
    stats = createStats(); totals = {}; stamp = undefined; snapshot = undefined;
    clearSearches();
  }
  function start(ctx) {
    try {
      reset(true);
      if (disabled || advisor(ctx)) return;
      session = digest(ctx.sessionManager.getSessionId(), ctx.agent.kind, ctx.agent.id);
      probe ??= Promise.resolve().then(host).then(result => {
        if (stopped) return;
        checked = result;
        lastCheck = new Date().toISOString();
        if (!checked.compatible) fault(checked.version === '?' ? 'VERSION' : 'INCOMPATIBLE');
      }).catch(() => { if (!stopped) fault('VERSION'); });
      // Probe completion gates assist, not collection or shutdown.
      ready ??= store.view('week').then(acceptWeek).catch(e => fault(e?.code));
      return ready;
    } catch { fault('HANDLER'); }
  }
  const allowed = ctx => session && !stopped && mode !== 'off' && !advisor(ctx) && ['main', 'sub'].includes(ctx.agent?.kind);
  function message(msg, ctx) {
    try {
      if (allowed(ctx) && msg.role === 'assistant') stamp = msg.timestamp;
    } catch { fault('HANDLER'); }
  }
  const queueRoom = () => queueLimit - pending.length - (batch?.length ?? 0);
  function enqueue(id, metrics, ctx, source) {
    if (queueRoom() <= 0) { fault('QUEUE'); return; }
    for (const [k, n] of Object.entries(metrics)) totals[k] = (totals[k] ?? 0) + n;
    const row = { id, day: source?.day ?? day(), session, role: ctx.agent.kind,
      family: source?.family ?? family(ctx.model?.id), mode: source?.mode ?? mode, metrics };
    pending.push(row);
    if (pending.length >= 64) flush();
    else if (!timer && ctx.setTimeout) {
      timer = ctx.setTimeout(() => { timer = undefined; return flush(); }, 750);
    }
    return row;
  }
  function acceptWeek(report) {
    week = report;
    if (report.publicationError) fault(report.publicationError);
    if (mode === 'assist' && assess(report).regression) stopAssist();
  }
  function flush() {
    if (writing || !store || (!batch && !pending.length)) return writing;
    writing = (async () => {
      await ready;
      while (batch || pending.length) {
        if (!batch) { batch = pending; pending = []; }
        const committed = await store.ingest(batch);
        batch = undefined;
        acceptWeek(committed);
      }
    })().catch(e => fault(e?.code)).finally(() => { writing = undefined; });
    return writing;
  }
  // An error in this very batch can cross a threshold before the async flush.
  // The committed snapshot and each unacknowledged queue are disjoint here.
  function veto() {
    if (!week || week.to !== day()) return true;
    if (!batch && !pending.length) return assess(week).regression;
    const totals = { ...week.totals };
    const mainByMode = { observe: { ...week.mainByMode.observe }, assist: { ...week.mainByMode.assist } };
    for (const rows of [batch, pending]) {
      if (!rows) continue;
      for (const row of rows) {
        if (row.day < week.from || row.role !== 'main') continue;
        const modeStats = mainByMode[row.mode];
        for (const key of ['errors', 'calls']) modeStats[key] = (modeStats[key] ?? 0) + (row.metrics[key] ?? 0);
        for (const key of ['hooks', 'hookUs', 'slowHooks', 'faults']) totals[key] = (totals[key] ?? 0) + (row.metrics[key] ?? 0);
      }
    }
    return assess({ totals, mainByMode }).regression;
  }
  function measured(started) {
    const hookUs = Math.round((performance.now() - started) * 1000);
    return { hooks: 1, hookUs, slowHooks: Number(hookUs > 5000) };
  }
  function handlerError(ctx) {
    fault('HANDLER');
    if (session && mode !== 'off' && !totals.faults) {
      try { enqueue(digest(session, 'fault', stamp), { faults: 1 }, ctx); } catch { /* No retry in an invalid host context. */ }
    }
  }
  function result(event, ctx) {
    try {
      if (!allowed(ctx)) return;
      const started = performance.now();
      if (!event.toolCallId) return;
      const id = digest(session, stamp, event.parentToolCallId, event.toolCallId);
      if (observed.has(id)) {
        // A replay is free, but a reused ID must never lend its old revision to another result.
        const prior = searches.get(id);
        if (prior && (event.toolName !== 'grep' || repeatRejection(event) ||
            prior.tag !== resultTag(queryKey(event.input), event.content[0].text, event) ||
            prior.revision !== fileRevision(ctx.cwd, event.details))) {
          searches.delete(id);
          pendingRepeats.delete(id);
        }
        return;
      }
      const metrics = stats.record(event, activeTools, ctx.agent.kind);
      remember(observed, id, true);
      let pendingRepeat = false;
      if (!event.parentToolCallId && event.toolName === 'grep' && ctx.agent.kind === 'main' && !metrics.errors) {
        const rejection = repeatRejection(event, metrics);
        if (rejection) {
          if (metrics.repeatResults) metrics[rejection] = 1;
        } else {
          // Snapshot at tool completion: doing this at context time would see only the latest revision.
          const revision = Number.isFinite(stamp) && fileRevision(ctx.cwd, event.details);
          if (revision) {
            const tag = resultTag(queryKey(event.input), event.content[0].text, event);
            const evicted = remember(searches, id, { id, revision, tag, mode, counted: false });
            if (evicted) pendingRepeats.delete(evicted);
            pendingRepeat = metrics.repeatResults;
          } else if (metrics.repeatResults) metrics.repeatNoPair = 1;
        }
      }
      const row = enqueue(id, Object.assign(metrics, measured(started)), ctx);
      if (row && pendingRepeat) pendingRepeats.set(id, { day: row.day, mode: row.mode, family: row.family });
    } catch { handlerError(ctx); }
  }
  function context(messages, ctx) {
    try {
      if (!allowed(ctx) || ctx.agent.kind !== 'main') return;
      const started = performance.now();
      // A veto applies even before a pair exists. Finish attributing pending repeats
      // to their original events without admitting any of them as fold evidence.
      const vetoed = mode === 'assist' && (!supported(ctx) || veto());
      const canPair = searches.size >= 2;
      if (!canPair && !pendingRepeats.size) {
        if (vetoed) stopAssist();
        return;
      }
      const assist = canPair && !vetoed && mode === 'assist' && !error && checked?.compatible === true;
      const searchId = (timestamp, callId) => digest(session, timestamp, undefined, callId);
      function eligible(timestamp, callId, key, text, result) {
        if (!canPair || vetoed) return;
        const search = searches.get(searchId(timestamp, callId));
        if (search?.mode === mode && search.tag === resultTag(key, text, result)) return search;
      }
      let presented;
      function noteResult(timestamp, callId, key, text, candidate, result) {
        if (presented?.size === pendingRepeats.size) return;
        const id = searchId(timestamp, callId);
        if (!pendingRepeats.has(id) || presented?.has(id)) return;
        if (!candidate && searches.get(id)?.tag !== resultTag(key, text, result)) return;
        (presented ??= new Map()).set(id, candidate ? 'repeatCandidate' : 'repeatNoPair');
      }
      const view = project(messages, assist, eligible, pendingRepeats.size ? noteResult : undefined);
      // Do not charge a fold that cannot be returned because the queue is full.
      if (assist) {
        let room = queueRoom() - 1;
        for (const hit of view.matches) if (!searches.get(hit.id).counted) room--;
        if (room < 0) { fault('QUEUE'); snapshot = undefined; return; }
      }
      if (canPair) snapshot = { duplicates: view.duplicates, bytes: view.bytes, folded: view.messages !== messages };
      for (const hit of view.matches) {
        const search = searches.get(hit.id);
        if (search.counted) continue;
        search.counted = true;
        enqueue(digest(hit.id, 'projection'), { candidates: 1, possibleBytes: hit.bytes,
          folds: Number(assist), savedBytes: assist ? hit.bytes : 0 }, ctx);
      }
      // Charge the original UTC day, mode and family even after a veto or model
      // switch. Never spend the last hook slot at the expense of a fold.
      if (presented) for (const [id, reason] of presented) {
        if (queueRoom() > 1) enqueue(digest(id, 'repeat'), { [reason]: 1 }, ctx, pendingRepeats.get(id));
        pendingRepeats.delete(id);
      }
      if (vetoed) stopAssist();
      // Account for handler work once per actual tool batch, not per replayed suffix.
      if (canPair && stamp != null) {
        const key = digest(session, stamp, 'context');
        if (!observed.has(key)) {
          remember(observed, key, true);
          enqueue(key, measured(started), ctx);
        }
      }
      if (assist && snapshot.folded && !error) return { messages: view.messages };
    } catch { handlerError(ctx); }
  }
  async function command(request, ctx, language = 'ru') {
    let action = request === 'doctor' ? 'health' : request;
    const change = modes.includes(action) || action === 'reset';
    const token = change ? ++generation : generation;
    if (!disabled && (action === 'off' || action === 'observe')) {
      if (mode !== action) { snapshot = undefined; clearSearches(); }
      mode = action;
    }
    await ready;
    await flush();
    if (action !== 'off') await probe;
    let report, exported, warning;
    if (store) {
      try {
        const period = action === 'report' ? 'all' : action === 'today' ? 'today' : 'week';
        report = await store.view(period);
        if (report.publicationError) fault(report.publicationError);
        if (period === 'week' && !writing) acceptWeek(report);
        if (action === 'export' && token === generation) exported = await store.exportReport();
      } catch (e) { fault(e?.code); }
    }
    const decision = assess(week ?? {}, language);
    if (decision.regression) stopAssist();
    if (token === generation && !stopped && !disabled) {
      if (action === 'reset') reset(false);
      if (action === 'assist') {
        if (!supported(ctx) || !checked?.compatible || error || veto()) {
          warning = error ?? 'INCOMPATIBLE';
          stopAssist();
        } else if (mode !== 'assist') {
          snapshot = undefined;
          clearSearches();
          mode = 'assist';
        }
      }
    }
    if (change) action = 'status';
    if (!actions.includes(action)) action = 'help';
    return { action, language, mode, totals, snapshot, decision, report, exported, error: warning ?? error,
      disabled, version: checked?.version ?? '?', lastCheck };
  }
  async function close() {
    stopped = true;
    try { await ready; await flush(); await store?.close(); } catch (e) { fault(e?.code); }
    await logging;
  }
  return { start, result, message, context, reset, compact() { snapshot = undefined; }, flush, fault, command, close };
}
