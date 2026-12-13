import assert from 'node:assert/strict';
import test from 'node:test';
import { compareScenarios, runScenario } from './rig.js';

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
  assert.match(bodies(assist)[2], /duplicate/i);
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
  assert.match(tools[2].content, /duplicate/i);
  assert.equal(run.report.totals.grep, 3);
  assert.equal(run.report.totals.folds, 1);
});

test('real OMP: missing server, mounted error despite successful exit, explicit grep, reset and off', async () => {
  const run = await runScenario({ commands: true, files, steps: ['/nav-lens assist', [
    [bash('lsp --help')], [bash('lsp definition --file item0.ts --line 1 --symbol lookUpPrice')], [grep],
  ], '/nav-lens', '/nav-lens reset', '/nav-lens off', [[grep], [grep]], '/nav-lens'] });
  noHints(run);
  const dispatch = run.results[1].result.details.toolCommands[0];
  assert.equal(dispatch.inner.success, false);
  assert.equal(dispatch.exitCode, 0);
  assert.equal(run.results[2].isError, false);
  assert.match(run.results[1].result.content[0].text, /No language server|no .*tsconfig/i);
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
