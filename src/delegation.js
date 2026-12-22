import { hash } from 'node:crypto';
import { visible, fingerprint } from './evidence.js';

const digest = (...parts) => hash('sha256', JSON.stringify(parts));
const positive = value => Number.isSafeInteger(value) && value > 0;
const text = value => typeof value === 'string' && value.trim().length > 0;
const itemFields = new Set(['agent', 'name', 'task', 'solutionSpace']);
const executor = /^(?:task|executor(?:-hard|-fast)?|worker|coder|implementer|developer|editor)$/i;
const writes = /^(?:edit|write|change|update|modify|fix|implement|add|remove|replace|rename|refactor|create|patch|исправ[ьи]|исправить|измени(?:ть)?|обнови(?:ть)?|добав[ьи]|добавить|реализуй|реализовать|создай|создать|удали(?:ть)?|замени(?:ть)?|правь|редактируй)(?:\s|:)/iu;
// A scope description is not a grant to write. Veto review, continuation and required work even for a writer.
const excluded = /review|research|read[ -]?only|verif|validat|inspect|investigat|audit|check|analy[sz]|quality assurance|\b(?:qa|tests?|must|required|mandatory|steps?|continue|continuation|resume|retry|follow-up|depends on|do not|if needed|no (?:edits?|writes?))\b|ревью|исслед|анализ|аудит|провер|тест|обязател|этап|шаг|продолж|повтор|зависит|только чтение|при необходимости|без (?:правок|изменений)|не (?:изм|прав|редакт|пиш|меня)/iu;
const range = /:\s*(?:L?\d|\w+\()|\b(?:lines?|rows?|range|section)\b|строк|диапазон|[#*?{}]|\d+\s*[-–…]\s*\d+/iu;
const file = /(?:^|[\s`'"(])((?:[a-z]:)?[\\/]?(?:[\p{L}\p{N}_.-]+[\\/])*[\p{L}\p{N}_.-]+\.[a-z][a-z0-9]*)(?=$|[\s`'"),;]|\.$)/giu;

function assignment(item, child) {
  const { agent = 'task', name = '', task, solutionSpace } = item;
  if (!executor.test(agent) || !executor.test(child.agent ?? agent) || child.isolated ||
      Object.keys(item).some(key => !itemFields.has(key)) || excluded.test(name) ||
      !writes.test(task.trim())) return;
  const description = `${task} ${solutionSpace}`;
  if (excluded.test(description) || range.test(description)) return;
  let path;
  for (const [, value] of description.matchAll(file)) {
    const resource = value.replaceAll('\\', '/').replace(/^\.\//, '');
    if (resource.includes('..') || (path && path !== resource)) return;
    path = resource;
  }
  if (!path) return;
  const goal = task.replace(file, ' ').trim().replace(/\.$/, '');
  return { path, goal, target: digest(goal, path), scope: solutionSpace.trim() };
}

// Only a single batch can prove competing ownership. Different slices of one file are not duplicates.
function classify(tasks, children) {
  const seen = new Set(), goals = new Set(), paths = new Set();
  let duplicate, first;
  for (const [index, item] of tasks.entries()) {
    const work = assignment(item, children[index]);
    if (!work) continue;
    const key = digest(work.target, work.scope);
    if (seen.has(key)) duplicate ??= work;
    first ??= work;
    seen.add(key);
    goals.add(work.goal);
    paths.add(work.path);
  }
  const primary = duplicate ?? first;
  const overlap = primary && { strategy: 'overlap', target: primary.target,
    key: digest('overlap', primary.target, primary.scope), evidence: duplicate ? 2 : 1 };
  let category;
  if (tasks.length > 1 && seen.size === tasks.length) {
    // Bound both the turns and the non-cache-read work of each small, single-file edit.
    if (goals.size === tasks.length && paths.size === 1 && children.every(child =>
      child.requests <= 2 && positive(child.tokens) && child.tokens <= 4096)) category = 'singleOwner';
    if (paths.size === tasks.length) category = 'splitIndependent';
  }
  return { overlap, category };
}

function indexed(results, count) {
  if (!Array.isArray(results) || results.length !== count) return;
  const children = new Array(count), ids = new Set();
  for (const result of results) {
    const index = result?.index;
    if (!Number.isInteger(index) || index < 0 || index >= count || children[index] || ids.has(result.id)) return;
    if (result.id !== undefined) ids.add(result.id);
    children[index] = result;
  }
  return children;
}

// Usage includes cache reads; SingleResult.tokens excludes them. Never mix populations or count both.
function tokens(children, usage) {
  const full = children.every(child => positive(child.usage?.totalTokens));
  const total = children.reduce((sum, child) => sum + (full ? child.usage.totalTokens : child.tokens), 0);
  if (!positive(total) || children.some(child => (!full && !positive(child.tokens)) ||
      (child.usage != null && !positive(child.usage.totalTokens)))) return;
  if (usage != null && (!positive(usage.totalTokens) || (full ? usage.totalTokens !== total : usage.totalTokens < total))) return;
  return { count: usage?.totalTokens ?? total, full: full || usage != null };
}

function measure(sample, tasks, children) {
  const { event, elapsedMs } = sample;
  const details = event.details ?? {};
  const settled = children && !details.async && sample.outcome === 'success' && event.isError === false &&
    (!details.progress || (Array.isArray(details.progress) && !details.progress.some(item =>
      item?.retryState || item?.retryFailure || item?.inflightTaskDetails))) &&
    children.every(child => child.exitCode === 0 && !child.aborted && !child.error && !child.truncated &&
      !child.retryFailure && !child.handedOffJobs?.length &&
      (!child.structuredOutput || child.structuredOutput.status === 'valid'));
  const usage = children && tokens(children, details.usage);
  const cost = { children: tasks.length, complete: false };
  if (usage) cost.childTokens = usage.count;
  if (Number.isFinite(elapsedMs) && positive(Math.round(elapsedMs)) && !details?.async) cost.waitMs = Math.round(elapsedMs);
  // Child work can overlap or serialize. Only time outside the batch or beyond their sum proves overhead.
  if (settled && usage && positive(details.totalDurationMs) && cost.waitMs >= details.totalDurationMs &&
      children.every(child => positive(child.durationMs) && child.durationMs <= details.totalDurationMs &&
        positive(child.requests) && !child.resolvedModelIsFallback)) cost.complete = true;
  const overhead = cost.complete && (cost.waitMs > details.totalDurationMs ||
    cost.waitMs > children.reduce((sum, child) => sum + child.durationMs, 0));
  return { cost, settled, full: usage?.full, overhead };
}

function verify(facts) {
  return messages => {
    let ordinal = 0;
    for (const fact of facts) {
      const pair = visible(messages, fact.stamp, fact.id);
      if (!pair || pair.ordinal <= ordinal || pair.call.name !== 'task' ||
          fingerprint(pair.call.arguments, pair.result) !== fact.tag) return false;
      ordinal = pair.ordinal;
    }
    return true;
  };
}

export function createDelegation() {
  const recent = new Map();
  function record(sample) {
    const { event, now, stamp } = sample;
    if (!event || typeof event !== 'object') return [];
    for (const [id, fact] of recent) if (now - fact.now > 120_000 || now < fact.now) recent.delete(id);
    if (event.toolName !== 'task' || event.parentToolCallId) return [];
    const { input, details, toolCallId: id } = event;
    const tasks = input?.tasks;
    if (!Array.isArray(tasks) || !tasks.length || tasks.length > 64 || typeof input.context !== 'string' ||
        !tasks.every(item => text(item?.task) && text(item.solutionSpace) &&
          (item.name === undefined || text(item.name)) && (item.agent === undefined || text(item.agent)))) return [];
    const children = indexed(details?.results, tasks.length);
    const { cost, settled, full, overhead } = measure(sample, tasks, children);
    const eligible = settled && text(id) && Number.isFinite(stamp) && Number.isFinite(now) &&
      !excluded.test(input.context) && Object.keys(input).every(key => key === 'tasks' || key === 'context');
    const { overlap, category } = eligible ? classify(tasks, children) : {};
    const roles = children?.map((child, index) => [child.agent ?? tasks[index].agent ?? 'task',
      child.resolvedModelIdentity ?? child.resolvedModel, child.modelRole]);
    const target = digest('route', category, tasks.length, roles, full);
    const route = { strategy: 'route', target, key: digest(target, tasks), evidence: 0, cost };
    const conflict = overlap?.evidence === 2;
    if ((conflict || category) && !recent.has(id)) {
      const fact = { id, now, stamp, target, tag: conflict || overhead ? fingerprint(input, event) : undefined };
      if (recent.size === 64) recent.delete(recent.keys().next().value);
      recent.set(id, fact);
      if (conflict) {
        overlap.cause = 'splitOwnership';
        overlap.valid = verify([fact]);
      } else if (overhead) {
        // Review belongs to this exact receipt, not to an independent queue of times.
        route.reviewed = () => { fact.reviewed = true; };
        const peers = [...recent.values()].filter(row => row.target === target).slice(-16).filter(row => row.tag).slice(-4);
        route.evidence = peers.length;
        if (peers.length === 4) {
          route.cause = category;
          route.oldest = peers[0].now;
          route.ready = peers.every(row => row === fact || row.reviewed);
          route.valid = verify(peers);
        }
      }
    }
    return overlap ? [overlap, route] : [route];
  }
  return { record };
}
