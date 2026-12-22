import { Buffer } from 'node:buffer';
import { createReading } from './reading.js';
import { createRecovery } from './outcomes.js';
import { createDelegation } from './delegation.js';
import { visible, fingerprint } from './evidence.js';
import { feedback, measurement, windowMs } from './feedback.js';

const limit = 64, hintLimit = 4, maxBytes = 240;
const positive = n => Number.isSafeInteger(n) && n > 0;
const messages = {
  checkPath: 'check the path and working directory before retrying.',
  checkSchema: 'check the active tool schema and required arguments before retrying.',
  checkStatus: 'check the actual status and new evidence before retrying.',
  checkEffect: 'verify the effect and final status before attempting another change.',
  lspAmbiguous: 'check the current source for the symbol, line and occurrence before another LSP lookup.',
  lspRoot: 'check server availability and project root for this file. Do not retry blindly.',
  lspIndex: 'the server was indexing. If still needed, retry this read-only LSP lookup once with timeout=60.',
  splitOwnership: 'overlapping work: assign one owner per resource and share the common context once.',
  singleOwner: 'for similar small coupled changes, consider a single owner to avoid repeated coordination.',
  splitIndependent: 'for similar independent changes, consider separate owners with disjoint resources.',
};
function advice(obs, history) {
  const { cause, line, occurrence } = obs.resolve ? obs.resolve(history) ?? {} : obs;
  let body;
  if (cause === 'readAgain') {
    const prior = visible(history, undefined, obs.previous);
    if (!prior || prior.call.name !== 'read' || prior.result.isError) return;
    body = `read result #${prior.ordinal} is still visible and unchanged. Reuse it unless a fresh check is required.`;
  } else if (cause === 'lspLine' && positive(line) && positive(occurrence)) {
    body = `verify line ${line}, occurrence ${occurrence} against the current source before a new read-only LSP lookup.`;
  } else if (Object.hasOwn(messages, cause)) body = messages[cause];
  if (body) return `Nav Lens: ${body}`;
}

// A rendered cap on a verified built-in is the only effective timeout policy
// exposed by this host. Do not assume its default from a host version alone.
export function allowsIndexRetry(tools) {
  const lsp = tools?.find(t => t.name === 'lsp' && t.sourceInfo?.source === 'builtin');
  const policy = lsp?.description?.match(/<timeout>\s*Default: whole call 20s;[^<]*?Capped at (\d+)s\.\s*<\/timeout>/);
  return !!policy && Number(policy[1]) >= 60;
}

function put(map, key, item) {
  map.delete(key);
  if (map.size >= limit) map.delete(map.keys().next().value);
  map.set(key, item);
}

export function createAdaptive(budget = { used: 0 }) {
  const detectors = [createReading(), createRecovery(), createDelegation()];
  const tracker = feedback(), answered = new Map(), pending = new Map();
  const candidates = [];
  let accepting, lastReview;
  function settle(row, id, point) {
    const old = pending.get(id);
    if (!old) return;
    pending.delete(id);
    tracker.settle(row, old.strategy, old.point, point);
  }
  function expire(now, row) {
    for (const [id, old] of pending) if (now - old.point.now > windowMs) settle(row, id);
    for (const [id, old] of answered) if (now - old.now > windowMs) answered.delete(id);
  }
  function watch(row, name, target, point) {
    const id = `${name}:${target}`;
    if (pending.size === limit) settle(row, pending.keys().next().value);
    pending.set(id, { strategy: name, point });
  }
  // The next assistant response is the first opportunity to review a task.
  // Missing response usage, ambiguous parallel tasks or missing child costs
  // never qualify as a measured, comparable delegation round.
  function accept(usage, now, row) {
    lastReview = undefined;
    if (!accepting) return;
    const { points, subtotal, time, reviewed, launchReview } = accepting;
    accepting = undefined;
    if (positive(subtotal) && positive(usage) && now >= time && now - time <= windowMs) {
      // Identity distinguishes a review launching the next task from a separate
      // response with the same usage. The controller bills every response once.
      lastReview = { usage };
      reviewed?.();
    } else row.v5_incomplete = (row.v5_incomplete ?? 0) + 1;
    for (const { point, prior } of points) {
      if (lastReview && point.hintBytes) {
        point.tokens = subtotal;
        point.review = lastReview;
      }
      if (!prior) continue;
      // Compare launch + children on each side of the hint. Its first response
      // belongs only after the hint, even when it also launches the next batch.
      const before = prior.point;
      let after;
      if (lastReview && before.review && now - before.now <= windowMs) {
        const tokens = subtotal + (before.review === launchReview ? 0 : before.review.usage);
        if (positive(tokens)) after = { ...point, tokens };
      }
      tracker.settle(row, prior.strategy, before, after);
    }
  }
  function cost(sample, obs) {
    const { children, childTokens, waitMs, complete } = obs.cost;
    const row = sample.metrics;
    row.v5_children = children;
    if (childTokens != null) {
      row.v5_childTokens = childTokens;
      row.v5_childKnown = children;
    }
    if (waitMs != null) row.v5_waitMs = waitMs;
    if (accepting) accept(undefined, sample.now, row);
    const known = complete && positive(childTokens) && positive(sample.usage) && sample.single;
    const subtotal = known ? childTokens + sample.usage : undefined;
    accepting = { points: [], time: sample.now, subtotal, reviewed: obs.reviewed, launchReview: lastReview };
    return positive(subtotal) && obs.ready;
  }
  function grepFailure(sample) {
    if (sample.event.toolName !== 'grep' || !sample.grepQuery || !Number.isFinite(sample.stamp) ||
        !['failure', 'empty', 'timeout', 'cancelled'].includes(sample.outcome)) return;
    let match;
    for (const [id, old] of pending) {
      if (old.strategy !== 'grep' || old.point.grepQuery !== sample.grepQuery) continue;
      if (match || !Number.isFinite(old.point.stamp) || old.point.stamp === sample.stamp) return;
      match = id;
    }
    if (!match) return;
    // No proven revision: this outcome can veto future folds, never authorize one.
    const point = measurement(sample, {});
    tracker.sample(sample.metrics, 'grep', point);
    settle(sample.metrics, match, point);
  }
  function record(sample, grepTarget) {
    const { event, stamp, now, metrics: row } = sample;
    expire(now, row);
    const observations = grepTarget ? [{ strategy: 'grep', target: grepTarget, key: grepTarget }] : [];
    for (const detector of detectors) observations.push(...detector.record(sample));
    if (!grepTarget) grepFailure(sample);
    const route = event.toolName === 'task' && observations.find(obs => obs.strategy === 'route');
    const routeReady = route && cost(sample, route);
    for (const obs of observations) {
      const { strategy: name, target, key, cause } = obs;
      const id = `${name}:${target}`;
      const point = measurement(sample, obs);
      tracker.sample(row, name, point);
      const prior = pending.get(id);
      const matched = prior && prior.point.group === point.group && prior.point.stamp !== stamp;
      if (route && (name === 'route' || name === 'overlap')) {
        // A new hint may reuse this id before the response closes the previous pair.
        if (matched) pending.delete(id);
        accepting.points.push({ point, prior: matched ? prior : undefined });
      } else if (matched) settle(row, id, point);
      if (answered.get(id)?.key !== key) answered.delete(id);
      if (!cause || name === 'grep') continue;
      tracker.count(row, name, 'candidates');
      if ((name === 'route' && !routeReady) || !(obs.evidence >= 2) || !Number.isFinite(stamp) ||
          answered.has(id) || tracker.paused(name) || candidates.length >= limit || budget.used >= hintLimit) {
        tracker.count(row, name, 'guards');
        if (budget.used >= hintLimit) tracker.state(name, 'budget');
        continue;
      }
      candidates.push({ obs, point, id, stamp, callId: event.toolCallId, tag: fingerprint(event.input, event) });
    }
  }
  function hint(history, stamp, now, row) {
    expire(now, row);
    let selected;
    // An uncertain write outranks every other recommendation in this batch.
    candidates.sort((a, b) => Number(b.obs.cause === 'checkEffect') - Number(a.obs.cause === 'checkEffect'));
    for (const c of candidates) {
      const { obs, point, id } = c;
      const name = obs.strategy;
      const item = !selected && c.stamp === stamp && now - (obs.oldest ?? point.now) <= windowMs && !tracker.paused(name) &&
        history.at(-1)?.role === 'toolResult' && visible(history, stamp, c.callId);
      const text = item && fingerprint(item.call.arguments, item.result) === c.tag && obs.valid?.(history) && advice(obs, history);
      if (!text || Buffer.byteLength(text) > maxBytes) {
        tracker.count(row, name, 'guards');
        continue;
      }
      tracker.state(name, 'ready');
      tracker.count(row, name, 'actions');
      const hintBytes = Buffer.byteLength(text);
      tracker.count(row, name, 'hintBytes', hintBytes);
      row.hints = 1;
      budget.used++;
      put(answered, id, { now, key: obs.key });
      point.hintBytes = hintBytes;
      watch(row, name, obs.target, point);
      selected = { role: 'custom', customType: 'nav-lens:hint', content: text, display: false,
        attribution: 'agent', timestamp: Date.now() };
    }
    candidates.length = 0;
    return selected;
  }
  function projection(matches, searches, row) {
    const eligible = matches.length >= 2 && !tracker.paused('grep');
    tracker.state('grep', eligible ? 'ready' : 'insufficient');
    for (const hit of matches) {
      const search = searches.get(hit.id);
      if (!search.counted) {
        tracker.count(row, 'grep', 'candidates');
        if (!eligible) tracker.count(row, 'grep', 'guards');
      }
      if (!eligible || search.acted) continue;
      tracker.count(row, 'grep', 'actions');
      tracker.count(row, 'grep', 'grossBytes', search.bytes);
      tracker.count(row, 'grep', 'markerBytes', search.bytes - hit.bytes);
      if (!pending.has(`grep:${search.target}`)) watch(row, 'grep', search.target, search.point);
    }
    return eligible;
  }
  function finish(now, row) {
    accept(undefined, now, row);
    for (const id of pending.keys()) settle(row, id);
    for (const { obs } of candidates) tracker.count(row, obs.strategy, 'guards');
    candidates.length = 0;
    return tracker.summary(now);
  }
  return { record, accept, projection, hint, finish, summary: tracker.summary, hasHints: () => candidates.length > 0 };
}
