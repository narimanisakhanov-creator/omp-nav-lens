import { STRATEGIES } from './vocabulary.js';

export const windowMs = 120_000;
const maxPairs = 16, cooldownMs = 60_000;
const bad = outcome => ['failure', 'timeout', 'cancelled'].includes(outcome);
const sum = (rows, key) => rows.reduce((total, row) => total + row[key], 0);
const percentile = (values, p) => values.length ? values.sort((a, b) => a - b)[Math.ceil(values.length * p) - 1] : undefined;

// Only compare a matched pair. Missing timing/usage is not a cheap or fast call.
function regression(pairs) {
  if (pairs.length < 3) return;
  const before = pairs.map(p => p.before), after = pairs.map(p => p.after);
  for (const key of ['errors', 'empty', 'calls']) {
    if (sum(after, key) > sum(before, key)) return key === 'calls' ? 'cost' : 'errors';
  }
  for (const key of ['bytes', 'tokens']) {
    const known = pairs.filter(p => p.before[key] != null && p.after[key] != null);
    if (known.length < 3) continue;
    const baseline = sum(known.map(p => p.before), key);
    if (baseline && sum(known.map(p => p.after), key) > baseline * 1.1) return 'cost';
  }
  const timed = pairs.filter(p => p.before.ms != null && p.after.ms != null);
  if (timed.length < 3) return;
  const p95 = side => percentile(timed.map(p => p[side].ms), 0.95);
  const original = p95('before'), current = p95('after');
  if (current > original * 1.25 && current - original > 5) return 'latency';
}

// A tracker retains numeric measurements and opaque identities only. Pair and
// pause state are local to the current consent, never loaded from a report.
export function feedback() {
  const trackers = Object.fromEntries(STRATEGIES.map(name => [name, {
    stats: { state: 'measure', reason: 'insufficient', samples: 0, candidates: 0, actions: 0,
      guards: 0, hintBytes: 0, improved: 0, repeated: 0, unknown: 0 },
    pairs: [], times: [], until: 0, fresh: new Set(),
  }]));
  function count(row, name, key, n = 1) {
    const stats = trackers[name].stats;
    stats[key] = (stats[key] ?? 0) + n;
    const metric = `v5_${name}_${key}`;
    row[metric] = (row[metric] ?? 0) + n;
  }
  function state(name, reason) {
    const tracker = trackers[name];
    if (tracker.until) return false;
    tracker.stats.state = reason === 'ready' ? 'active' : 'measure';
    tracker.stats.reason = reason;
    return reason === 'ready';
  }
  function sample(row, name, point) {
    const t = trackers[name];
    count(row, name, 'samples');
    if (point.ms != null) {
      t.times.push({ time: point.now, ms: point.ms });
      if (t.times.length > maxPairs) t.times.shift();
    }
    if (!t.until) return;
    if (point.now < t.until) return;
    t.stats.reason = 'cooldown';
    if (point.outcome !== 'success') return;
    if (!t.since || point.now - t.since > windowMs) { t.since = point.now; t.fresh.clear(); }
    t.fresh.add(point.key);
    if (t.fresh.size < 3) return;
    t.fresh.clear(); t.pairs.length = 0; t.until = 0;
    state(name, 'insufficient');
  }
  function settle(row, name, before, after) {
    const t = trackers[name];
    if (after && (after.now - before.now > windowMs || after.now < before.now || before.group !== after.group)) after = undefined;
    const repeated = after && before.key === after.key;
    const result = repeated ? 'repeated' : after?.outcome === 'success' ? 'improved' : 'unknown';
    count(row, name, result);
    if (!after || t.until) {
      t.last = undefined;
      return;
    }
    // Include the actual intervention in the post-action text comparison. The
    // provider's measured usage already includes any prompt overhead.
    if (before.hintBytes && after.bytes != null) after = { ...after, bytes: after.bytes + before.hintBytes };
    const repeatStreak = repeated && t.last && t.last.group === before.group && after.now - t.last.now <= windowMs;
    t.last = repeated ? before : undefined;
    t.pairs.push({ before, after });
    if (t.pairs.length > maxPairs) t.pairs.shift();
    const reason = repeatStreak ? 'repeated' : regression(t.pairs.filter(p => p.before.group === before.group &&
      after.now - p.before.now <= windowMs));
    if (!reason) return;
    t.stats.state = 'paused'; t.stats.reason = reason;
    t.until = after.now + cooldownMs;
    count(row, name, 'paused');
  }
  function summary(now) {
    return Object.fromEntries(STRATEGIES.map(name => {
      const { stats, times } = trackers[name];
      const values = times.filter(p => now - p.time <= windowMs).map(p => p.ms);
      return [name, { ...stats, p50: percentile(values, 0.5), p95: percentile(values, 0.95) }];
    }));
  }
  return { count, state, sample, settle, summary, paused: name => !!trackers[name].until };
}

export function measurement(sample, observation) {
  const { event, elapsedMs, now, stamp, grepQuery, outcome, metrics, usage } = sample;
  const cost = observation.cost;
  return { key: observation.key, now, stamp, grepQuery, ms: elapsedMs, outcome, errors: Number(bad(outcome)),
    group: `${event.toolName}:${sample.language ?? ''}:${sample.operation ?? ''}`,
    empty: Number(outcome === 'empty'), bytes: metrics.bytes, calls: (metrics.calls ?? 1) + (cost?.children ?? 0),
    // Delegation usage becomes known only when the coordinator answers.
    tokens: event.toolName === 'task' ? undefined : usage };
}
