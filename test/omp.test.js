import assert from 'node:assert/strict';
import test from 'node:test';
import { assertDuplicate, assertPrivate, compareScenarios, runScenario } from './rig.js';

const files = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`item${i}.ts`,
  Array.from({ length: 4 }, (_, j) => `export const item${j} = lookUpPrice("${i}${j}");`).join('\n')]));
const grep = { name: 'grep', args: { pattern: 'lookUpPrice', path: '*.ts' } };
const read = path => ({ name: 'read', args: { path } });
const bash = command => ({ name: 'bash', args: { command } });
const definition = (file, line, symbol) => ({ name: 'lsp', args: { action: 'definition', file, line, symbol } });
const scenario = [[grep], [read('item0.ts:1-2:raw')], [grep]];
const bodies = run => run.requests.at(-1).map(m => m.content);
const dialogs = run => run.measurements.map(m => m.dialogHash);
const history = run => run.messages.filter(m => m.role === 'toolResult');
const sum = (run, field) => run.measurements.reduce((n, m) => n + m[field], 0);
const totalTokens = (run, name) => run.measurements.reduce((n, m) => n + m.encodings[name], 0);

function noHints(run) {
  assert.ok(run.measurements.length > 0);
  assert.equal(sum(run, 'hints'), 0, 'no unsolicited Nav Lens instructions at the provider');
}

function summarize(t, runs) {
  const names = Object.keys(runs.baseline.measurements[0].encodings);
  assert.ok(names.includes('o200k_base') && names.length > 1);
  for (const [mode, run] of Object.entries(runs)) {
    noHints(run);
    for (const m of run.measurements) {
      assert.deepEqual(Object.keys(m.encodings), names);
      assert.ok(m.payloadBytes > m.bytes && m.bytes > 0);
    }
    const counts = names.map(name => `${name}=${totalTokens(run, name)}`).join(' ');
    t.diagnostic(`${mode}: requests=${run.measurements.length} payloadBytes=${sum(run, 'payloadBytes')} ` +
      `dialogBytes=${sum(run, 'bytes')} hints=${sum(run, 'hints')} ` +
      `sharedDialogPrefixBytes=${sum(run, 'prefixBytes')} sharedPromptPrefixBytes=${sum(run, 'promptPrefixBytes')} ` +
      `(proxies, not cache hits); dialog tokens: ${counts}`);
  }
  assert.deepEqual(dialogs(runs.observe), dialogs(runs.baseline));
  const preambles = run => run.measurements.map(m => m.preambleHash);
  assert.deepEqual(preambles(runs.observe), preambles(runs.baseline), 'system and tools unchanged in observe');
  assert.deepEqual(preambles(runs.assist), preambles(runs.baseline), 'system and tools unchanged in assist');
}

function checkOriginal(run) {
  assert.equal(run.requests.length, 4);
  assert.deepEqual(run.results.map(f => [f.toolName, f.isError]), [['grep', false], ['read', false], ['grep', false]]);
  const results = history(run);
  assert.equal(results.length, 3);
  assert.match(results[0].content[0].text, /lookUpPrice/);
  assert.deepEqual(results[0].content, results[2].content, 'OMP history retains the full result');
  assert.equal(results[0].details.matchCount, 20);
  assert.deepEqual(run.requests.at(-1).map(m => m.tool_call_id), results.map(m => m.toolCallId));
}

test('real OMP: compare every request, including a scripted extra lookup after a fold', async t => {
  const runs = await compareScenarios({ files, steps: [scenario], extraSteps: [[...scenario, [read('item1.ts:1-2:raw')]]] });
  const { baseline, observe, assist } = runs;
  for (const run of [baseline, observe, assist]) checkOriginal(run);
  summarize(t, runs);
  for (const run of [observe, assist]) {
    assert.deepEqual(history(run).map(m => m.content), history(baseline).map(m => m.content));
    assert.deepEqual(dialogs(run).slice(0, -1), dialogs(baseline).slice(0, -1));
    assert.deepEqual(run.measurements.map(m => m.prefixBytes), baseline.measurements.map(m => m.prefixBytes));
  }
  assert.ok(sum(baseline, 'prefixBytes') > 0);
  assert.ok(sum(assist, 'bytes') < sum(baseline, 'bytes'));
  assert.ok(totalTokens(assist, 'o200k_base') < totalTokens(baseline, 'o200k_base'));
  const original = bodies(baseline);
  assert.equal(original[0], original[2]);
  assert.deepEqual(bodies(observe), original);
  assert.deepEqual(bodies(assist).slice(0, 2), original.slice(0, 2));
  assertDuplicate(bodies(assist)[2], grep.args, 'price lookup');
  assert.match(observe.notices.at(-1), /Nav Lens · observe/);
  assert.match(observe.notices.at(-1), /дубли: 1/);
  assert.match(assist.notices.at(-1), /подсказки: 0/);
  const volume = run => bodies(run).reduce((n, value) => n + Buffer.byteLength(value), 0);
  const saved = volume(baseline) - volume(assist);
  assert.ok(saved > 0);
  assert.ok(assist.notices.at(-1).includes(`свёрнуто: ${saved} Б`));
  t.diagnostic(`Last request: tool text bytes ${volume(baseline)} -> ${volume(assist)}, ` +
    `dialog bytes ${baseline.measurements.at(-1).bytes} -> ${assist.measurements.at(-1).bytes}, ` +
    `o200k_base ${baseline.measurements.at(-1).tokens} -> ${assist.measurements.at(-1).tokens}`);

  // Deliberately unequal workload: bound the cost of one extra round trip, not a model prediction.
  const extra = runs.extra;
  assert.deepEqual(dialogs(extra).slice(0, 4), dialogs(assist));
  assert.equal(extra.requests.length, 5);
  assert.match(bodies(extra).at(-1), /lookUpPrice/);
  assert.ok(totalTokens(extra, 'o200k_base') > totalTokens(baseline, 'o200k_base'));
});

test('real OMP: two large source reads and a range add no instructions or dialog cost', async t => {
  const source = Array.from({ length: 240 }, (_, i) => `export const unitPrice${i} = ${i}; // price in cents`).join('\n');
  const runs = await compareScenarios({ files: { 'a.ts': source, 'b.ts': source }, steps: [
    [[read('a.ts:raw')], [read('b.ts:raw')], [read('a.ts:1-2:raw')]],
  ] });
  summarize(t, runs);
  assert.deepEqual(dialogs(runs.assist), dialogs(runs.baseline));
  for (const output of bodies(runs.assist).slice(0, 2)) assert.equal(output.trim(), source);
  assert.match(runs.assist.notices.at(-1), /крупные чтения: 2/);
});

test('real OMP: repeated non-code searches and empty results never fold', async t => {
  const notes = Array.from({ length: 24 }, (_, i) => `lookUpPrice: договор поставки №${i}, условия доставки`).join('\n');
  const search = pattern => ({ name: 'grep', args: { pattern, path: 'report.md' } });
  const match = search('lookUpPrice');
  const runs = await compareScenarios({ files: { 'report.md': notes }, steps: [
    [[match, { ...match, args: { ...match.args, i: 'Checking duplicate text' } }], [search('absentWord')]],
  ] });
  summarize(t, runs);
  assert.deepEqual(dialogs(runs.assist), dialogs(runs.baseline));
  const { assist } = runs;
  const hits = assist.results.filter(f => f.result.details?.matchCount === 24);
  assert.equal(hits.length, 2);
  assert.ok(assist.results.some(f => /No matches found/.test(f.result.content[0].text)));
  const output = bodies(assist).filter(value => value.includes('доставки'));
  assert.equal(output.length, 2);
  assert.equal(output[0], output[1]);
  assert.ok(Buffer.byteLength(output[0]) > 768);
});

test('real OMP: changed file in the same turn stays visible, parallel grep IDs remain paired', async () => {
  const changed = files['item0.ts'].replace('"00"', '"revised-00"');
  const run = await runScenario({ files, readReport: true, steps: ['/nav-lens assist', [
    [grep], { rpc: 'mutate', files: { 'item0.ts': changed } }, [grep, { ...grep, args: { ...grep.args, i: 'Checking updated prices' } }],
  ], '/nav-lens'] });
  noHints(run);
  assert.equal(run.results.length, 3);
  const tools = run.requests.at(-1);
  const originals = history(run);
  assert.equal(new Set(tools.map(m => m.tool_call_id)).size, 3);
  assert.deepEqual(tools.map(m => m.tool_call_id), originals.map(m => m.toolCallId));
  assert.doesNotMatch(tools[0].content, /revised-00/);
  for (const result of originals.slice(1)) assert.match(result.content[0].text, /revised-00/);
  assert.equal(tools[1].content, originals[1].content[0].text);
  assertDuplicate(tools[2].content, grep.args, 'updated price lookup');
  assert.equal(run.report.totals.grep, 3);
  assert.equal(run.report.totals.folds, 1);
});

const priceLines = (key = 'lookupAmount', note = 'item subtotal before delivery in cents', count = 9) =>
  Array.from({ length: count }, (_, n) => `export const amount${n} = ${key}("product-${n}", "warehouse-${n}"); // ${note}`).join('\n');
const search = (path, options) => ({ name: 'grep', args: { pattern: 'lookupAmount', ...(path && { path }), ...options } });

// Each expected fold points to an earlier, complete result in this request, not just an equal string.
async function grepTrace(files, batches, folds = {}, truncated = false) {
  const run = await runScenario({ files, captureRequest: true, readReport: true,
    steps: ['/nav-lens assist', batches, '/nav-lens'] });
  noHints(run);
  const turns = batches.filter(Array.isArray), calls = turns.flat();
  const results = new Map(run.results.map(frame => [frame.toolCallId, frame]));
  const saved = history(run), output = [];
  const controls = new Set();
  for (const version of [files, ...batches.filter(step => step.rpc === 'mutate').map(step => step.files)]) {
    for (const [path, source] of Object.entries(version)) {
      controls.add(path);
      for (const line of source.split('\n')) if (line) controls.add(line);
    }
  }
  assert.equal(run.requests.length, turns.length + 1);
  assert.equal(run.measurements.length, run.requests.length);
  assert.equal(run.results.length, calls.length);
  assert.equal(results.size, calls.length);
  assert.equal(saved.length, calls.length);
  for (const [j, call] of calls.entries()) {
    const id = `call_${j + 1}`, frame = results.get(id), message = saved[j];
    const where = `grep ${j + 1}`;
    assert.ok(frame && !frame.parentToolCallId && frame.toolName === 'grep' && frame.isError === false, where);
    const { content, details } = frame.result;
    assert.ok(content.length === 1 && content[0].type === 'text' && typeof content[0].text === 'string', where);
    const text = content[0].text, bytes = Buffer.byteLength(text);
    assert.ok(bytes >= 768 && bytes <= 16384 && details.matchCount > 0 && details.truncated === truncated, where);
    assert.ok(message.toolCallId === id && message.toolName === 'grep' && message.isError === false &&
      JSON.stringify(message.content) === JSON.stringify(content), `${where}: changed saved result`);
    output.push(text);
    for (const value of Object.values(call.args)) if (typeof value === 'string') controls.add(value);
  }
  let count = 0, savedBytes = 0;
  for (const [i, tools] of run.requests.entries()) {
    const sent = run.measurements[i].calls;
    if (i) count += turns[i - 1].length;
    assert.equal(tools.length, count);
    assert.equal(sent.length, count);
    for (const [j, tool] of tools.entries()) {
      const where = `request ${i + 1} grep ${j + 1}`, args = calls[j].args;
      assert.ok(tool.tool_call_id === saved[j].toolCallId && sent[j].id === tool.tool_call_id && sent[j].name === 'grep' &&
        Object.entries(args).every(([k, v]) => sent[j].args[k] === v), `${where}: changed request call`);
      const original = folds[j];
      if (original === undefined) {
        assert.ok(tool.content === output[j], `${where}: lost result`);
      } else {
        assert.ok(original < j && tools[original].content === output[j], `${where}: missing visible original`);
        assertDuplicate(tool.content, calls[original].args, where);
        const bytes = Buffer.byteLength(output[j]) - Buffer.byteLength(tool.content);
        assert.ok(bytes > 0, where);
        if (i === turns.length) savedBytes += bytes;
      }
    }
  }
  const totals = run.report.totals;
  assert.equal(totals.grep, calls.length);
  assert.equal(totals.faults ?? 0, 0);
  assert.equal(totals.candidates ?? 0, Object.keys(folds).length);
  assert.equal(totals.folds ?? 0, Object.keys(folds).length);
  assert.equal(totals.savedBytes ?? 0, savedBytes);
  assertPrivate('assist', run, controls);
  return { run, output, totals };
}

test('real OMP: same-size rename outside the grep output starts a new revision before the next fold', async () => {
  const path = 'src/prices.ts', call = search(path);
  const before = `${priceLines()}${'\n'.repeat(16)}export const priorAmount = 27;`;
  const after = before.replace('priorAmount', 'laterAmount');
  assert.equal(Buffer.byteLength(after), Buffer.byteLength(before));
  const { run, output, totals } = await grepTrace({ [path]: before }, [
    [call], { rpc: 'mutate', files: { [path]: after } }, [call], [call], [call],
  ], { 2: 1, 3: 1 });
  assert.deepEqual(run.rpcResults.map(step => [step.rpc, step.success]), [['mutate', true]]);
  assert.ok(output.every(text => text === output[0] && text.includes('lookupAmount') && !/priorAmount|laterAmount/.test(text)));
  assert.equal(totals.repeatNoPair, 1);
  assert.equal(totals.repeatCandidate, 2);
});

test('real OMP: equal hits in different ranges, filters and scopes remain full; exact options survive a replay', async () => {
  const path = 'src/prices.ts', hits = priceLines();
  const source = `${hits}${'\n'.repeat(16)}export const otherAmount = 27;`;
  const options = { case: false, gitignore: true, skip: 0 };
  const { output } = await grepTrace({ [path]: source }, [
    [search(`${path}:1-12`), search(`${path}:1-14`)],
    [search('src'), search('src/*.ts')],
    [search('src;!src/archive*.ts'), search('src;!src/legacy*.ts')],
    [search(path, { case: true }), search(path, { case: false })],
    [search(path, { gitignore: false }), search(path, { gitignore: true })],
    [search(path), search(path, { pattern: '(?:lookupAmount)' })],
    [search(undefined, options)], [search(undefined, { ...options, i: 'Rechecking amounts' })],
    [search(path, { skip: 0 })],
  ], { 13: 12 });
  for (let j = 0; j < 14; j += 2) assert.ok(output[j] === output[j + 1], `unequal control pair ${j / 2 + 1}`);
  assert.ok(output[10] === output[14], 'explicit pagination must not reuse an implicit lookup');
  for (const line of hits.split('\n')) assert.ok(output.every(text => text.includes(line)), 'missing price hit');
});

test('real OMP: auth, policies, settings and feature or runtime flags remain visible despite identical hits', async () => {
  const cases = [
    [search('auth.ts'), priceLines()],
    [search('routing.ts', { pattern: 'applyPolicy' }), priceLines('applyPolicy')],
    [search('orders.ts', { i: 'Checking project settings' }), priceLines()],
    [search('shipping.ts'), priceLines('lookupAmount', 'read the featureFlags before calculating totals')],
    [search('delivery.ts', { i: 'Checking runtime flags' }), priceLines()],
  ];
  const files = Object.fromEntries(cases.map(([call, source]) => [call.args.path, source]));
  const batches = cases.flatMap(([call]) => [[call], [call]]);
  const { output, totals } = await grepTrace(files, batches);
  for (const [index, [, source]] of cases.entries()) {
    const first = output[2 * index];
    assert.ok(first === output[2 * index + 1] && source.split('\n').every(line => first.includes(line)), `case ${index + 1}`);
  }
  assert.equal(totals.repeatUnsupported, cases.length);
});

test('real OMP: a per-file cap marks the result truncated and prevents folding', async () => {
  const call = search('src/*.ts');
  const { run, output, totals } = await grepTrace({ 'src/prices.ts': priceLines('lookupAmount', 'item subtotal in cents', 16) },
    [[call], [call]], {}, true);
  assert.ok(output[0] === output[1]);
  for (const { result: { details } } of run.results) {
    assert.ok(details.perFileLimitReached > 0 && details.matchCount < 16);
  }
  assert.equal(totals.repeatIncomplete, 1);
});

test('real OMP: missing server, mounted error despite successful exit, explicit grep, reset and off', async () => {
  const run = await runScenario({ commands: true, readReport: true, files, steps: ['/nav-lens assist', [
    [bash('lsp --help')], [bash('lsp definition --file item0.ts --line 1 --symbol lookUpPrice')], [grep],
  ], '/nav-lens', '/nav-lens reset', '/nav-lens off', [[grep], [grep]], '/nav-lens'] });
  noHints(run);
  const dispatch = run.results[1].result.details.toolCommands[0];
  assert.equal(dispatch.inner.success, false);
  assert.equal(dispatch.exitCode, 0);
  assert.equal(run.results[2].isError, false);
  assert.match(run.results[1].result.content[0].text, /No language server|no .*tsconfig/i);
  const main = run.report.byRole.main;
  assert.equal(main.lspErrors, 1);
  assert.equal(main.lspFailUnavailable, 1);
  assert.equal(main.lspLangTS, 1);
  assert.equal(main.lspOp_definition, 1);
  assert.equal(run.requests[3].at(-1).content, run.results[2].result.content[0].text);
  assert.match(run.requests[3].at(-1).content, /lookUpPrice/);
  assert.match(run.notices[1], /LSP: 1 .*ошибки LSP: 1/);
  assert.match(run.notices[1], /подсказки: 0/);
  assert.match(run.notices[2], /grep: 0/);
  assert.match(run.notices[2], /Nav Lens · assist/);
  assert.match(run.notices.at(-1), /Вызовы: 0/);
  assert.match(run.notices.at(-1), /off/);
  assert.equal(bodies(run).at(-1), bodies(run).at(-2));
  assert.match(bodies(run).at(-1), /lookUpPrice/);
});

test('real OMP: a configured server exiting on startup cannot suppress a later grep', async () => {
  const run = await runScenario({ files: { ...files, 'price.broken': 'lookUpPrice()', 'lsp.json': JSON.stringify({
    servers: { 'fixture-broken': { command: process.execPath, args: ['-e', 'process.exit(17)'],
      fileTypes: ['.broken'], rootMarkers: ['price.broken'] } },
  }) }, steps: ['/nav-lens assist', [[{ name: 'lsp', args: { action: 'status' } }],
    [definition('price.broken', 1, 'lookUpPrice')], [grep]], '/nav-lens'] });
  noHints(run);
  assert.match(bodies(run)[0], /fixture-broken/);
  const failure = run.results[1];
  assert.ok(failure.isError || failure.result.details?.success === false);
  assert.match(bodies(run)[1], /exit|closed|fail|error/i);
  assert.match(bodies(run)[2], /lookUpPrice/);
  assert.match(run.notices.at(-1), /LSP: 2 .*навигация: 1 .*ошибки LSP: 1/);
});

const typescript = process.env.NAV_LENS_TYPESCRIPT === '1';
const python = process.env.NAV_LENS_PYTHON === '1';
const tsFiles = {
  'tsconfig.json': '{}', 'price.ts': 'export function lookUpPrice() { return 49; }',
  'use.ts': 'import { lookUpPrice } from "./price";\nexport const price = lookUpPrice();\nmissingFixtureFunction();',
};
const pyFiles = {
  'pyrightconfig.json': '{}', 'prices.py': 'def look_up_price():\n    return 32',
  'order.py': 'from prices import look_up_price\nprice = look_up_price()\nmissing_fixture_function()',
};

test('real OMP: wrong line and corrected Python reference stay distinct in the public report', {
  skip: !python && 'set NAV_LENS_PYTHON=1 with pyright on PATH',
}, async () => {
  const reference = line => ({ name: 'lsp', args: { action: 'references', file: 'order.py', line, symbol: 'look_up_price' } });
  const run = await runScenario({ readReport: true, files: pyFiles, steps: [
    [[reference(3)], [reference(2)]], '/nav-lens week',
  ] });
  assert.equal(run.results[0].result.details.success, false);
  assert.equal(run.results[1].result.details.success, true);
  assert.match(bodies(run)[1], /order\.py:2:/);
  assert.equal(run.weekly.byRole.main.lspErrors, 1);
  assert.equal(run.weekly.byRole.main.lspFailSymbol, 1);
  assert.equal(run.weekly.byRole.main.lspOp_references, 1);
  assert.equal(run.weekly.byRole.main.lspLangPython, 1);
  assert.match(run.notices.at(-1), /неверная строка символа: 1/);
  assert.doesNotMatch(JSON.stringify(run.weekly), /look_up_price|order\.py|missing_fixture/);
});
test('real OMP: TypeScript cross-file navigation through a mounted tool', {
  skip: !typescript && 'set NAV_LENS_TYPESCRIPT=1 with typescript-language-server and TypeScript on PATH',
}, async () => {
  const run = await runScenario({ commands: true, files: tsFiles, steps: [
    [[bash('lsp definition --file use.ts --line 2 --symbol lookUpPrice')]], '/nav-lens',
  ] });
  noHints(run);
  assert.equal(run.results[0].result.details.toolCommands[0].inner.success, true);
  assert.match(bodies(run)[0], /price\.ts:1:/);
  assert.match(run.notices.at(-1), /LSP: 1 .*навигация: 1 .*ошибки LSP: 0/);
});

test('real OMP: direct cross-file definitions and empty navigation in one project (mixed when both enabled)', {
  skip: !python && !typescript && 'set NAV_LENS_PYTHON=1 with pyright or NAV_LENS_TYPESCRIPT=1 with TypeScript LSP',
}, async () => {
  const lookups = [];
  if (python) lookups.push([definition('order.py', 2, 'look_up_price'), /prices\.py:1:/]);
  if (typescript) lookups.push([definition('use.ts', 2, 'lookUpPrice'), /price\.ts:1:/]);
  const empty = python ? definition('order.py', 3, 'missing_fixture_function') : definition('use.ts', 3, 'missingFixtureFunction');
  const run = await runScenario({ readReport: true, files: { ...(python && pyFiles), ...(typescript && tsFiles) },
    steps: ['/nav-lens assist', [lookups.map(([call]) => call), [empty]], '/nav-lens'] });
  noHints(run);
  const wire = bodies(run);
  for (const [, location] of lookups) assert.ok(wire.some(value => location.test(value)), `missing ${location}`);
  assert.match(run.results.at(-1).result.content[0].text, /No definition found/i);
  assert.equal(run.report.totals.lspNav, lookups.length + 1);
  assert.equal(run.report.totals.lspEmpty, 1);
  assert.equal(run.report.totals.lspErrors ?? 0, 0);
});
