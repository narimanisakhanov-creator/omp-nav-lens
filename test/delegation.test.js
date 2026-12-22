import assert from 'node:assert/strict';
import test from 'node:test';
import { createDelegation } from '../src/delegation.js';
import { createAdaptive } from '../src/adaptive.js';

const writer = (name, task, path = 'src/tax.js') => ({ name, agent: 'executor', task, solutionSpace: `Edit ${path}` });
const first = writer('One', 'Fix rounding in src/tax.js');
const duplicate = [first, { ...first, name: 'Two' }];
const linked = [first, writer('Two', 'Fix formatting in src/tax.js')];
const separate = [first, writer('Two', 'Fix spacing in src/cart.js', 'src/cart.js')];

function sample(id, tasks = duplicate, context = 'One patch.') {
  const results = tasks.map((item, index) => ({ index, id: `agent${index}`, agent: item.agent ?? 'task',
    task: item.task, exitCode: 0, output: 'finished', durationMs: 100 - index * 10, tokens: 300 - index * 20, requests: 2 }));
  return { stamp: id, now: id * 1000, elapsedMs: 200, outcome: 'success', event: {
    toolName: 'task', toolCallId: `batch${id}`, input: { context, tasks }, isError: false,
    details: { results, totalDurationMs: 180 }, content: [{ type: 'text', text: 'finished' }],
  } };
}

function messages({ stamp, event }) {
  const { input, ...result } = event;
  return [
    { role: 'assistant', timestamp: stamp, content: [{ type: 'toolCall', id: event.toolCallId, name: 'task', arguments: input }] },
    { role: 'toolResult', ...result },
  ];
}
const causes = observations => observations.filter(row => row.cause).map(row => row.cause);
const route = observations => observations.find(row => row.strategy === 'route');

test('only two live assignments to write the same goal and file justify an ownership hint', () => {
  const batch = sample(1, [...duplicate, { ...first, agent: 'reviewer', name: 'Audit' }], 'Private patch context');
  const history = messages(batch);
  const before = structuredClone(history);
  const rows = createDelegation().record(batch);
  assert.deepEqual(causes(rows), ['splitOwnership']);
  const overlap = rows.find(row => row.strategy === 'overlap');
  assert.equal(overlap.evidence, 2);
  assert.equal(overlap.valid(history), true);
  assert.deepEqual(history, before);
  assert.equal(overlap.valid(history.slice(1)), false);
  assert.equal(overlap.valid([...history, ...history]), false);
  history[0].content[0].arguments = { context: 'Private patch context', tasks: separate };
  assert.equal(overlap.valid(history), false);
  assert.doesNotMatch(JSON.stringify(rows), /Private|patch|rounding|tax\.js|batch1|finished|agent0|executor/);
});

test('default executors with explicit Russian write assignments can also claim the same scope', () => {
  const item = { task: 'Исправь округление налога', solutionSpace: 'Только src/tax.js' };
  assert.deepEqual(causes(createDelegation().record(sample(1, [item, item]))), ['splitOwnership']);
});

test('common context, names, files or words do not turn independent or mandatory work into duplicates', () => {
  for (const [tasks, context] of [
    [linked], [separate], [[first, { ...duplicate[1], task: 'Fix rounding in src/cart.js', solutionSpace: 'Edit src/cart.js' }]],
    [[first, { ...duplicate[1], solutionSpace: 'Edit src/cart.js' }]],
    [[first, { ...duplicate[1], solutionSpace: 'Edit only formatPrice in src/tax.js' }]],
    [duplicate.map((item, i) => ({ ...item, solutionSpace: `Edit src/tax.js:${i * 10 + 1}-${i * 10 + 10}` }))],
    [duplicate.map(item => ({ ...item, solutionSpace: 'Edit src/tax.js lines 1-10' }))],
    [duplicate.map(item => ({ ...item, task: 'Fix rounding', solutionSpace: 'Any suitable file' })), 'Edit src/tax.js'],
    [duplicate.map(item => ({ ...item, task: 'Review src/tax.js', solutionSpace: 'Read only' }))],
    [duplicate.map(item => ({ ...item, task: 'Analyze src/tax.js' }))],
    [duplicate.map(item => ({ ...item, solutionSpace: 'No writes to src/tax.js' }))],
    [duplicate.map(item => ({ ...item, solutionSpace: 'Edit src/tax.js#prices' }))],
    [duplicate.map(item => ({ ...item, task: 'Fix rounding', solutionSpace: 'Edit src/*.js' }))],
    ...['qa', 'reviewer', 'researcher', 'explorer'].map(agent => [[first, { ...duplicate[1], agent }]]),
    [[first, { ...duplicate[1], name: 'IndependentReview' }]],
    [[first, { ...duplicate[1], name: 'QAValidation' }]],
    [[first, { ...duplicate[1], solutionSpace: 'Edit src/tax.js and src/total.js' }]],
    [duplicate.map(item => ({ ...item, task: 'Fix rounding in src/tax.js only if needed' }))],
    [[first, { ...duplicate[1], tools: ['read', 'grep'] }]],
    [[first, { ...duplicate[1], isolated: true }]],
    [duplicate, 'Mandatory steps; perform both in order.'], [duplicate, 'Continue previous work.'],
    [duplicate, 'Независимые ревью, обязательная проверка.'], [duplicate, 'Продолжение предыдущего исполнения.'],
  ]) {
    const detector = createDelegation();
    for (let id = 1; id <= 2; id++) assert.deepEqual(causes(detector.record(sample(id, tasks, context))), [], context);
  }
  const detector = createDelegation();
  for (let id = 1; id <= 3; id++) assert.deepEqual(causes(detector.record(sample(id, [first]))), []);
});

test('ordinary output, nested tools, steps and single-task schemas do not supply delegation evidence', () => {
  for (const change of [{ toolName: 'read' }, { parentToolCallId: 'outer' }, { input: first },
    { input: { tasks: duplicate } }, { input: { context: '', tasks: [{ steps: ['Edit src/tax.js'] }] } }]) {
    const batch = sample(1);
    Object.assign(batch.event, change, { content: [{ type: 'text', text: JSON.stringify(duplicate) }] });
    assert.deepEqual(createDelegation().record(batch), []);
  }
});

for (const [tasks, cause] of [[linked, 'singleOwner'], [separate, 'splitIndependent']]) {
  test(`${cause} requires three previous visible batches and the current batch`, () => {
    const detector = createDelegation();
    const batches = [1, 2, 3, 4].map(id => sample(id, tasks));
    const history = batches.flatMap(messages);
    for (const batch of batches.slice(0, 3)) assert.deepEqual(causes(detector.record(batch)), []);
    const rows = detector.record(batches[3]);
    assert.deepEqual(causes(rows), [cause]);
    const observation = route(rows);
    assert.deepEqual(observation.cost, { children: 2, childTokens: 580, waitMs: 200, complete: true });
    assert.equal(observation.evidence, 4);
    assert.equal(observation.valid(history), true);
    assert.equal(observation.valid(history.slice(2)), false);
    assert.equal(observation.valid(history.slice(0, -2)), false);
    assert.equal(observation.valid([...history.slice(2, 4), ...history.slice(0, 2), ...history.slice(4)]), false);
    assert.equal(observation.valid([...history.slice(0, 2), { role: 'user' }, ...history.slice(2)]), false);
    history[1].details.results[0].tokens++;
    assert.equal(observation.valid(history), false);
  });
}

test('independent edits can use the same verb but cannot pool costs from a different batch size', () => {
  const detector = createDelegation();
  const tasks = [writer('A', 'Edit src/tax.js'), writer('B', 'Edit src/cart.js', 'src/cart.js')];
  const more = [...tasks, writer('C', 'Edit src/net.js', 'src/net.js')];
  for (const [id, input] of [[1, tasks], [2, tasks], [3, more]]) {
    assert.deepEqual(causes(detector.record(sample(id, input))), []);
  }
  assert.deepEqual(causes(detector.record(sample(4, tasks))), []);
  assert.deepEqual(causes(detector.record(sample(5, tasks))), ['splitIndependent']);
});

test('routing never pools repeated IDs, expired facts, different scopes or models', () => {
  const detector = createDelegation();
  for (const id of [1, 2, 2, 2, 3, 124, 125, 126]) assert.deepEqual(causes(detector.record(sample(id, linked))), []);
  assert.deepEqual(causes(detector.record(sample(127, separate))), []);
  const different = sample(128, linked);
  different.event.details.results[0].resolvedModelIdentity = 'different';
  assert.deepEqual(causes(detector.record(different)), []);
});

test('cost variation within one route is comparable without requiring equal token counts', () => {
  const detector = createDelegation();
  for (const id of [1, 2, 3, 4]) {
    const batch = sample(id, linked);
    batch.event.details.results[0].tokens += 10 * id;
    assert.deepEqual(causes(detector.record(batch)), id === 4 ? ['singleOwner'] : []);
  }
});

function rounds(reviews, hidden = 0, separate = false) {
  const engine = createAdaptive(), history = [], hints = [];
  let usage = 100;
  for (const [index, review] of reviews.entries()) {
    const batch = sample(index + 1, [{ ...first, name: `Owner${index}` }, linked[1]]);
    const metrics = { calls: 1, bytes: 4000 };
    history.push(...messages(batch));
    engine.record({ ...batch, single: true, usage, metrics });
    const hint = engine.hint(history.slice(hidden * 2), batch.stamp, batch.now + 1, metrics);
    if (hint) hints.push(batch.stamp);
    engine.accept(review, batch.now + 2, {});
    if (separate) engine.accept(100, batch.now + 3, {});
    usage = separate ? 100 : review;
  }
  return { hints, route: engine.finish(history.length * 500 + 3, {}).route };
}

test('routing cannot substitute the current result for a missing measured predecessor', () => {
  assert.deepEqual(rounds([100, 100, 100, 100], 1).hints, []);
  assert.deepEqual(rounds([100, 100, 100, 100]).hints, [4]);
});

test('route compares each review once, even when it launches the next batch', () => {
  // Three pairs: 680 -> 680, 680 -> 680, 680 -> 884 or 885. The answer
  // after hint #3 launches batch 7. Its own acceptance is after the next hint.
  const baseline = [100, 100, 100, 100, 100];
  const exact = rounds([...baseline, 304, 5000]);
  assert.deepEqual(exact.hints, [4, 5, 6, 7]);
  assert.equal(exact.route.improved, 3);
  assert.notEqual(exact.route.state, 'paused');
  const above = rounds([...baseline, 305, 100]);
  assert.equal(above.route.reason, 'cost');
  assert.equal(above.route.state, 'paused');
});

test('a costly first answer after advice is not charged to the unassisted baseline', () => {
  const { route } = rounds([100, 100, 100, 2000, 100, 2000, 100]);
  assert.equal(route.reason, 'cost');
});

test('a standalone review and the next launch are separate measured responses', () => {
  const exact = rounds([100, 100, 100, 68, 68, 68, 100], 0, true);
  assert.notEqual(exact.route.state, 'paused');
  const above = rounds([100, 100, 100, 68, 68, 69, 100], 0, true);
  assert.equal(above.route.reason, 'cost');
});

test('missing coordinator review cannot settle a successful task as an improvement', () => {
  const { route } = rounds([100, 100, 100, 100, undefined]);
  assert.equal(route.improved, 0);
  assert.equal(route.unknown, 2);
});

test('a visible batch with missing launch usage cannot count toward three reviewed predecessors', () => {
  const { hints } = rounds([undefined, 100, 100, 100, 100, 100], 1);
  assert.deepEqual(hints, [6]);
});

test('a missing results envelope retains delegation count but invents no child tokens', () => {
  const batch = sample(1, linked);
  delete batch.event.details;
  const rows = createDelegation().record(batch);
  assert.deepEqual(causes(rows), []);
  assert.deepEqual(route(rows).cost, { children: 2, waitMs: 200, complete: false });
});

test('old overhead cannot outvote the last sixteen comparable outcomes', () => {
  const detector = createDelegation();
  detector.record(sample(1, linked));
  detector.record(sample(2, linked));
  for (let id = 3; id < 19; id++) {
    const batch = sample(id, linked);
    batch.elapsedMs = batch.event.details.totalDurationMs;
    assert.deepEqual(causes(detector.record(batch)), []);
  }
  assert.deepEqual(causes(detector.record(sample(19, linked))), []);
});

test('a missing child, a repeated child ID or an unfinished result cannot prove overlapping work', () => {
  for (const change of [
    batch => { batch.event.details.results.pop(); },
    batch => { batch.event.details.results[1].id = 'agent0'; },
    batch => { batch.event.details.results[0].truncated = true; },
    batch => { batch.event.details.results[0].agent = 'reviewer'; },
    batch => { batch.event.details.results[0].retryFailure = { attempt: 2, errorMessage: 'failure' }; },
  ]) {
    const batch = sample(1);
    change(batch);
    assert.deepEqual(causes(createDelegation().record(batch)), []);
  }
});

test('missing or unsettled child costs cannot promote a route, zero billing is not known usage', () => {
  for (const change of [
    row => { row.event.details.results.pop(); },
    row => { row.event.details.results[0].index = 1; },
    row => { row.event.details.results[0].tokens = 0; },
    row => { delete row.event.details.results[0].requests; },
    row => { delete row.event.details.results[0].durationMs; },
    row => { row.event.details.results[0].aborted = true; },
    row => { row.event.details.results[0].structuredOutput = { status: 'invalid' }; },
    row => { row.event.details.results[0].durationMs = 181; },
    row => { row.event.details.results[0].retryFailure = { attempt: 2, errorMessage: 'failure' }; },
    row => { row.event.details.results[0].handedOffJobs = [{}]; },
    row => { row.event.details.progress = [{ retryState: { attempt: 1 } }]; },
    row => { row.event.details.results[0].resolvedModelIsFallback = true; },
    row => { row.event.details.async = { state: 'running', type: 'task', jobId: 'open' }; },
    row => { row.elapsedMs = undefined; },
    row => { delete row.event.details.totalDurationMs; },
    row => { row.event.details.usage = { totalTokens: 0 }; },
  ]) {
    const detector = createDelegation();
    for (let id = 1; id <= 4; id++) {
      const batch = sample(id, linked);
      change(batch);
      const rows = detector.record(batch);
      assert.deepEqual(causes(rows), []);
      assert.equal(route(rows).cost.complete, false);
    }
  }
  const unknown = sample(1);
  unknown.event.details.results[0].tokens = 0;
  const rows = createDelegation().record(unknown);
  assert.deepEqual(causes(rows), ['splitOwnership']);
  assert.equal(route(rows).cost.childTokens, undefined);
});

test('count cumulative child usage once and charge waiting once, not the sum of child durations', () => {
  const batch = sample(1, separate);
  const { details } = batch.event;
  details.usage = { totalTokens: 1100 };
  details.results[0].usage = { totalTokens: 650 };
  details.results[1].usage = { totalTokens: 450 };
  assert.deepEqual(route(createDelegation().record(batch)).cost,
    { children: 2, childTokens: 1100, waitMs: 200, complete: true });
});

test('no inferred overhead, large linked jobs, required checks and unfinished results never trigger routing', () => {
  for (const change of [
    row => { row.elapsedMs = row.event.details.totalDurationMs = 100; },
    row => { row.elapsedMs = row.event.details.totalDurationMs = 190; },
    row => { row.elapsedMs = 160; },
    row => { row.event.details.results[0].requests = 30; },
    row => { row.event.details.results[0].tokens = 100_000; },
    row => { row.event.details.results[0].agent = 'qa'; },
    row => { row.event.input.tasks = [first, { ...linked[1], agent: 'explorer' }]; },
    row => { row.event.input.context = 'Required QA and independent review.'; },
    row => { row.event.input.context = 'The second task depends on the first.'; },
    row => { row.event.details.results[1].exitCode = 1; },
    row => { row.outcome = 'partial'; },
    row => { row.event.isError = true; },
  ]) {
    const detector = createDelegation();
    for (let id = 1; id <= 4; id++) {
      const batch = sample(id, linked);
      change(batch);
      assert.deepEqual(causes(detector.record(batch)), []);
    }
  }
});
