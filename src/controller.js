import { createHash } from 'node:crypto';
import { createStats, lspLanguage, lspOperationKey } from './stats.js';
import { allowsIndexRetry, createAdaptive } from './adaptive.js';
import { lspOperation, outcome } from './outcomes.js';
import { measurement, windowMs } from './feedback.js';
import { project, queryKey, repeatRejection } from './projection.js';
import { fileRevision, grepRevision } from './revision.js';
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
const modes = ['assist', 'adaptive', 'observe', 'off'];
const subject = ctx => digest(ctx.sessionManager.getSessionId(), ctx.agent.kind, ctx.agent.id, ctx.cwd,
  ctx.model?.provider, ctx.model?.api, ctx.model?.id);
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
export function controller({ dir, host, retention, disabled, activeTools, toolInfo }) {
  const store = disabled ? null : openStore(dir, { retention });
  const observed = new Map(), searches = new Map(), pendingRepeats = new Map();
  let mode = disabled ? 'off' : 'observe', stats = createStats(), totals = {}, snapshot;
  let session, stamp, checked, error, lastCheck, week, pending = [], batch, writing, timer;
  let ready, probe, logging, stopped = false, generation = 0;
  const clocks = new Map();
  const writers = new Set();
  let unsafeBatch = false, writeGeneration = 0;
  let requestedMode = mode, reason = disabled ? 'disabled' : 'default', adaptive, lastStrategies, owner;
  let usage, single, taskStarted = false, continuing = false, epoch = 0;
  const hintBudget = { used: 0 };

  function leaveAdaptive(why) {
    if (!adaptive) return;
    const current = adaptive, row = {};
    adaptive = undefined;
    const source = owner;
    owner = undefined;
    reason = why;
    mode = 'observe';
    clearSearches();
    snapshot = undefined;
    lastStrategies = current.finish(performance.now(), row);
    for (const strategy of Object.values(lastStrategies)) {
      strategy.state = 'measure'; strategy.reason = why;
    }
    if (Object.keys(row).length && queueRoom() > 0) {
      enqueue(digest(session, epoch, stamp, 'finish'), row, { agent: { kind: 'main' } }, source);
    }
  }
  function stopAssist(why = 'safety') {
    if (mode === 'adaptive') leaveAdaptive(why);
    if (mode !== 'assist') return;
    mode = 'observe';
    reason = why;
    snapshot = undefined;
    clearSearches();
  }
  function checkSubject(ctx) {
    if (adaptive && (!supported(ctx) || owner.key !== subject(ctx))) leaveAdaptive('changed');
  }
  function begin(ctx) {
    try {
      if (!allowed(ctx)) return;
      checkSubject(ctx);
      if (continuing) { continuing = false; return; }
      if (taskStarted) leaveAdaptive('changed');
      hintBudget.used = 0;
      stamp = usage = single = undefined;
      if (!adaptive && requestedMode === 'adaptive' && reason === 'taskEnded') {
        requestedMode = mode; reason = 'default'; lastStrategies = undefined;
      }
      taskStarted = true;
      clocks.clear();
    } catch { handlerError(ctx); }
  }
  function end(event, ctx) {
    try {
      if (event?.willContinue || event?.awaitingAsyncWork) {
        continuing = true;
        return;
      }
      generation++;
      leaveAdaptive('taskEnded');
      taskStarted = continuing = false;
      stamp = usage = single = undefined;
      hintBudget.used = 0;
      clocks.clear();
      flush();
    } catch { handlerError(ctx); }
  }
  function call(event, ctx) {
    try {
      if (!allowed(ctx) || event.parentToolCallId || !event.toolCallId) return;
      checkSubject(ctx);
      if (ctx.agent.kind === 'main' && !['read', 'glob', 'grep'].includes(event.toolName)) {
        // Do not let a search straddle a possible writer, even if it finishes first.
        writeGeneration++;
        clearSearches();
        if (writers.size >= 64) unsafeBatch = true;
        else writers.add(event.toolCallId);
      }
      if (clocks.size >= 64) clocks.delete(clocks.keys().next().value);
      const start = performance.now();
      // The result hook also closes in-flight writer tracking after `/nav-lens off`.
      clocks.set(event.toolCallId, { start, generation: writers.size ? undefined : writeGeneration });
    } catch { handlerError(ctx); }
  }
  function fault(code) {
    snapshot = undefined;
    stopAssist('fault');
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
    writers.clear(); unsafeBatch = false;
    leaveAdaptive('reset');
    if (changeMode && mode !== 'off') mode = 'observe';
    clocks.clear(); continuing = false; usage = single = lastStrategies = undefined;
    if (changeMode) { taskStarted = false; hintBudget.used = 0; }
    requestedMode = mode; reason = disabled ? 'disabled' : changeMode ? 'default' : 'reset';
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
      if (!allowed(ctx) || msg.role !== 'assistant') return;
      checkSubject(ctx);
      stamp = msg.timestamp;
      if (!adaptive) return;
      const n = msg.usage?.totalTokens;
      usage = Number.isSafeInteger(n) && n > 0 ? n : undefined;
      single = Array.isArray(msg.content) && msg.content.filter(p => p.type === 'toolCall').length === 1;
      if (!Number.isFinite(stamp)) { leaveAdaptive('safety'); return; }
      const row = usage ? { v5_usageKnown: 1, v5_usageTokens: usage } : {};
      adaptive.accept(usage, performance.now(), row);
      if (Object.keys(row).length) {
        const id = digest(session, stamp, 'usage');
        if (!observed.has(id)) { remember(observed, id, true); enqueue(id, row, ctx); }
      }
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
    if ((mode === 'assist' || adaptive) && assess(report).regression) stopAssist();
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
    const mainByMode = { observe: { ...week.mainByMode.observe }, assist: { ...week.mainByMode.assist },
      adaptive: { ...week.mainByMode.adaptive } };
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
      const timing = event?.toolCallId && !event.parentToolCallId ? clocks.get(event.toolCallId) : undefined;
      if (event?.toolCallId && !event.parentToolCallId) {
        if (writers.delete(event.toolCallId)) clearSearches();
        clocks.delete(event.toolCallId);
      }
      if (!allowed(ctx)) return;
      const started = performance.now();
      checkSubject(ctx);
      if (!event.toolCallId) { leaveAdaptive('safety'); return; }
      const id = digest(session, stamp, event.parentToolCallId, event.toolCallId);
      if (observed.has(id)) {
        // A replay is free, but a reused ID must never lend its old revision to another result.
        const prior = searches.get(id);
        if (prior && (event.toolName !== 'grep' || repeatRejection(event) ||
            prior.tag !== resultTag(queryKey(event.input), event.content[0].text, event) ||
            prior.revision !== fileRevision(ctx.cwd, event.details))) {
          searches.delete(id);
          pendingRepeats.delete(id);
          leaveAdaptive('safety');
        }
        return;
      }
      const metrics = stats.record(event, activeTools, ctx.agent.kind);
      remember(observed, id, true);
      let pendingRepeat = false, sample, target;
      if (!event.parentToolCallId) {
        const start = timing?.start;
        const elapsedMs = start === undefined ? undefined : Math.round(started - start);
        if (elapsedMs != null) { metrics.v5_timed = 1; metrics.v5_elapsedMs = elapsedMs; }
        const status = outcome(event, metrics);
        metrics[`v5_outcome_${status}`] = 1;
        if (adaptive && ctx.agent.kind === 'main' && Number.isFinite(stamp)) {
          const lsp = metrics.lsp && lspOperation(event);
          sample = { event, stamp, cwd: ctx.cwd, now: started, elapsedMs, metrics, outcome: status,
            usage: single ? usage : undefined, single,
            language: lsp ? lspLanguage(lsp.args.file ?? lsp.details?.request?.file) : undefined,
            operation: lsp ? lspOperationKey(lsp.args.action ?? lsp.details?.action) : undefined,
            retryAllowed: !!lsp && status === 'timeout' && allowsIndexRetry(toolInfo?.()) };
        }
      }
      if (!event.parentToolCallId && event.toolName === 'grep' && ctx.agent.kind === 'main') {
        // A follow-up can be measured by query alone, never folded without a verified revision.
        const key = sample && queryKey(event.input);
        if (key) sample.grepQuery = digest(key);
        const rejection = metrics.errors ? 'repeatIncomplete' :
          repeatRejection(event, metrics) ?? (metrics.v5_outcome_success ? undefined : 'repeatIncomplete');
        if (rejection) {
          if (metrics.repeatResults) metrics[rejection] = 1;
        } else {
          const verified = Number.isFinite(stamp) && !writers.size && !unsafeBatch &&
            (mode === 'observe' || timing?.generation === writeGeneration) &&
            grepRevision(ctx.cwd, event.details, event.content[0].text);
          const revision = verified;
          if (revision) {
            const tag = resultTag(key ?? queryKey(event.input), event.content[0].text, event);
            const search = { id, revision, tag, mode, counted: false, acted: false, time: started };
            if (sample) {
              target = digest(key, revision);
              search.target = target; search.bytes = metrics.bytes;
              search.point = { ...measurement(sample, { key: target }), stamp };
              if (searches.size >= 64) {
                const oldest = searches.keys().next().value;
                searches.delete(oldest); pendingRepeats.delete(oldest);
              }
            }
            const evicted = remember(searches, id, search);
            if (evicted) pendingRepeats.delete(evicted);
            pendingRepeat = metrics.repeatResults;
          } else if (metrics.repeatResults) metrics.repeatNoPair = 1;
        }
      }
      if (sample && adaptive) adaptive.record(sample, target);
      const row = enqueue(id, Object.assign(metrics, measured(started)), ctx);
      if (row && pendingRepeat) pendingRepeats.set(id, { day: row.day, mode: row.mode, family: row.family });
    } catch { handlerError(ctx); }
  }
  function context(messages, ctx) {
    try {
      if (!allowed(ctx)) return;
      checkSubject(ctx);
      if (ctx.agent.kind !== 'main') return;
      const started = performance.now();
      // A veto applies even before a pair exists. Finish attributing pending repeats
      // to their original events without admitting any of them as fold evidence.
      const vetoed = (mode === 'assist' || mode === 'adaptive') && (!supported(ctx) || veto());
      const canPair = searches.size >= 2;
      if (!canPair && !pendingRepeats.size && !adaptive?.hasHints()) {
        if (vetoed) stopAssist();
        return;
      }
      const acting = !vetoed && !error && checked?.compatible === true;
      const adapt = acting && adaptive;
      let assist = canPair && acting && mode === 'assist';
      const searchId = (timestamp, callId) => digest(session, timestamp, undefined, callId);
      function eligible(timestamp, callId, key, text, result) {
        if (!canPair || vetoed) return;
        const search = searches.get(searchId(timestamp, callId));
        if (search?.mode === mode && (!adapt || started - search.time <= windowMs) &&
            search.tag === resultTag(key, text, result)) return search;
      }
      let presented;
      function noteResult(timestamp, callId, key, text, candidate, result) {
        if (presented?.size === pendingRepeats.size) return;
        const id = searchId(timestamp, callId);
        if (!pendingRepeats.has(id) || presented?.has(id)) return;
        if (!candidate && searches.get(id)?.tag !== resultTag(key, text, result)) return;
        (presented ??= new Map()).set(id, candidate ? 'repeatCandidate' : 'repeatNoPair');
      }
      const row = {};
      let verified;
      function current(result, revision) {
        verified ??= new Map();
        if (!verified.has(revision)) verified.set(revision, fileRevision(ctx.cwd, result.details) === revision);
        return verified.get(revision);
      }
      const view = project(messages, assist || !!adapt, eligible, pendingRepeats.size ? noteResult : undefined,
        assist || adapt ? current : undefined);
      // Reserve all necessary rows before committing to any intervention.
      if (assist || adapt) {
        let room = queueRoom() - 1;
        for (const hit of view.matches) {
          const search = searches.get(hit.id);
          if (!search.counted || !search.acted) room--;
        }
        if (room < 0) { fault('QUEUE'); snapshot = undefined; return; }
      }
      if (adapt) assist = adaptive.projection(view.matches, searches, row);
      const hint = adapt && adaptive.hint(messages, stamp, started, row);
      if (canPair) snapshot = { duplicates: view.duplicates, bytes: view.bytes, folded: assist && view.messages !== messages };
      for (const hit of view.matches) {
        const search = searches.get(hit.id);
        if (search.counted && (!assist || search.acted)) continue;
        const first = !search.counted;
        search.counted = true;
        search.acted = assist;
        enqueue(digest(hit.id, first ? 'projection' : 'admission'), { candidates: Number(first),
          possibleBytes: first ? hit.bytes : 0, folds: Number(assist), savedBytes: assist ? hit.bytes : 0 }, ctx);
      }
      // Charge the original UTC day, mode and family even after a veto or model
      // switch. Never spend the last hook slot at the expense of a fold.
      if (presented) for (const [id, reason] of presented) {
        if (queueRoom() > 1) enqueue(digest(id, 'repeat'), { [reason]: 1 }, ctx, pendingRepeats.get(id));
        pendingRepeats.delete(id);
      }
      if (vetoed) stopAssist();
      // Account for handler work once per actual tool batch, not per replayed suffix.
      if ((canPair || adapt) && stamp != null) {
        const key = digest(session, stamp, 'context');
        if (!observed.has(key)) {
          remember(observed, key, true);
          if (adapt && assist) row.v5_projectionBytes = view.bytes;
          enqueue(key, Object.assign(row, measured(started)), ctx);
        } else if (hint || row.v5_grep_actions) {
          fault('HANDLER'); return;
        }
      }
      if (error || (adapt && !adaptive)) return;
      const output = assist ? view.messages : messages;
      if (hint) return { messages: [...output, hint] };
      if (output !== messages) return { messages: output };
    } catch { handlerError(ctx); }
  }
  async function command(request, ctx, language = 'ru') {
    let action = request === 'doctor' ? 'health' : request;
    const change = modes.includes(action) || action === 'reset';
    const token = change ? ++generation : generation;
    if (!disabled && change) {
      leaveAdaptive(action === 'reset' ? 'reset' : 'changed');
      if (action === 'reset') reset(false);
      else {
        requestedMode = action;
        reason = action === 'adaptive' ? 'waiting' : 'default';
        lastStrategies = undefined;
        if (action !== mode) { snapshot = undefined; clearSearches(); clocks.clear(); }
        if (action !== 'assist') mode = action === 'adaptive' ? 'observe' : action;
      }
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
      if (action === 'adaptive') {
        if (!supported(ctx) || !['19.8.8', '19.8.9'].includes(checked?.version) || !checked.compatible || !ctx.cwd || error || veto()) {
          warning = error ?? 'INCOMPATIBLE';
          reason = error ? 'fault' : decision.regression ? 'safety' : 'unsupported';
        } else {
          owner = { key: subject(ctx), family: family(ctx.model.id), mode: 'adaptive' };
          stamp = usage = single = undefined;
          adaptive = createAdaptive(hintBudget);
          epoch++;
          reason = 'consent'; mode = 'adaptive';
        }
      }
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
    return { action, language, mode, requestedMode, adaptive: { reason,
      strategies: adaptive?.summary(performance.now()) ?? lastStrategies }, totals, snapshot, decision, report, exported, error: warning ?? error,
      disabled, version: checked?.version ?? '?', lastCheck };
  }
  async function close() {
    stopped = true;
    leaveAdaptive('taskEnded');
    try { await ready; await flush(); await store?.close(); } catch (e) { fault(e?.code); }
    await logging;
  }
  function compact() {
    generation++;
    leaveAdaptive('compact');
    snapshot = undefined;
  }
  return { start, begin, end, call, result, message, context, reset, compact, flush, fault, command, close };
}
