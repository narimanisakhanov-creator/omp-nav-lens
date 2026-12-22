import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createReading } from '../src/reading.js';
import { outcome } from '../src/outcomes.js';

const blocks = text => [{ type: 'text', text }];
const source = 'export const total = 3;\nexport const tax = 1;\n';
const server = 'typescript-native';
const references = { action: 'references', file: 'calc.ts', line: 2, symbol: 'total' };
const indexing = `calc.ts:1: total\nnote: ${server} is still indexing; results may be incomplete`;
const deadline = `LSP references timed out after 20s on ${server}. The server may still be indexing; try again or pass timeout=<larger>.`;

async function fixture(t, file = 'calc.ts', body = source) {
  const cwd = await mkdtemp(join(tmpdir(), 'nav-reading-'));
  t.after(() => rm(cwd, { force: true, recursive: true, maxRetries: 3 }));
  await writeFile(join(cwd, file), body);
  const messages = [], detector = createReading();
  let stamp = 0;
  function feed(toolName, input, content, details, extra = {}, isError = false) {
    const id = `op-${++stamp}`;
    messages.push({ role: 'assistant', timestamp: stamp, content: [{ type: 'toolCall', id, name: toolName, arguments: input }] });
    const result = { role: 'toolResult', toolName, toolCallId: id, content, details, isError };
    messages.push(result);
    const event = { ...result, input };
    return detector.record({ event, stamp, cwd, now: stamp, outcome: outcome(event), metrics: {}, ...extra })[0];
  }
  function read(path = file, { i, text, details, extra } = {}) {
    const raw = path.endsWith(':raw');
    text ??= raw ? body : body.replace(/\n$/, '');
    const lines = body.trimEnd().split('\n').map((_, n) => n + 1);
    return feed('read', i ? { path, i } : { path }, blocks(text), { fileSize: Buffer.byteLength(body),
      totalLines: lines.length, rowPrefixes: false, ...(raw && { raw }),
      displayContent: { text, startLine: 1, lineNumbers: lines },
      meta: { source: { type: 'path', value: join(cwd, file) }, pagedSource: true }, ...details }, extra);
  }
  function lsp(args, text, { mounted, success = false, details, extra } = {}) {
    const inner = { action: args.action, success, serverName: server, ...details };
    if (!mounted) return feed('lsp', args, blocks(text), inner, extra);
    return feed('bash', { command: 'opaque' }, blocks('unrelated output'), { toolCommands: [
      { tool: 'lsp', mode: 'execute', args, exitCode: 0, inner: { ...inner, content: blocks(text) } },
    ] }, extra);
  }
  return { cwd, messages, feed, read, lsp };
}

test('only an unchanged full read with its exact visible original can refer to the prior result', async t => {
  const { read, messages, cwd } = await fixture(t);
  const first = read();
  assert.equal(first.cause, undefined);
  const again = read();
  assert.equal(again.strategy, 'read');
  assert.equal(again.cause, 'readAgain');
  assert.equal(again.evidence, 2);
  assert.equal(again.previous, 'op-1');
  assert.equal(again.valid(messages), true);
  assert.equal(again.valid(messages.slice(2)), false);
  assert.equal(again.valid([...messages, { role: 'toolResult', toolName: 'edit', toolCallId: 'later' }]), false);
  assert.equal(again.valid([messages[0], { ...messages[1], partial: true }, ...messages.slice(2)]), false);
  const altered = structuredClone(messages);
  altered[0].content[0].arguments.path = 'other.ts';
  assert.equal(again.valid(altered), false);
  altered[0] = messages[0];
  altered[1].content = blocks('other');
  assert.equal(again.valid(altered), false);
  await writeFile(join(cwd, 'calc.ts'), source.replace('tax = 1', 'tax = 2'));
  assert.equal(again.valid(messages), false);
  assert.equal(read()?.cause, undefined, 'an old result racing a same-length edit is not evidence');
});

test('host repeat counts do not change verified bytes; altered suffixes and stale disk bytes fail closed', async t => {
  const body = 'export const x = 2;';
  const { read, messages, cwd } = await fixture(t, 'calc.ts', body);
  const warned = n => `${body}\n\n[You have received this identical output ${n} times. Re-reading 'calc.ts' will not change it — use a narrower selector (path:A-B), or proceed with the edit.]`;
  const repeat = text => read('calc.ts', { text, details: { displayContent: { text: body, startLine: 1, lineNumbers: [1] } } });
  const first = repeat(warned(6));
  const second = repeat(warned(7));
  assert.equal(first.key, second.key);
  assert.equal(second.valid(messages), true);
  assert.equal(repeat(warned(8) + ' more').cause, undefined);
  repeat(warned(9));
  await writeFile(join(cwd, 'calc.ts'), body.replace('2', '3'));
  assert.equal(repeat(warned(10)).cause, undefined);
});

test('raw is a distinct complete view, not a continuation or a new reason to reread', async t => {
  const { read, messages } = await fixture(t);
  read();
  assert.equal(read('calc.ts:raw')?.cause, undefined);
  const again = read('calc.ts:raw');
  assert.equal(again.cause, 'readAgain');
  assert.equal(again.valid(messages), true);
  const range = read('calc.ts:1-1:raw');
  assert.equal(range.target, again.target, 'a narrower follow-up is still comparable');
  assert.equal(range.cause, undefined);
  assert.equal(read('calc.ts:2-2:raw')?.cause, undefined);
  assert.equal(read('calc.ts:raw')?.cause, undefined);
});

test('required reads, QA, cuts, corrective reads and fresh intervening facts are not duplicate evidence', async t => {
  const { read, feed } = await fixture(t);
  for (const [path, options] of [
    ['skill://reading'], ['../calc.ts'], ['calc.ts', { i: 'Required instruction' }], ['calc.ts', { i: 'QA review' }],
    ['calc.ts', { i: 'Recovering failed edit' }], ['calc.ts', { i: 'Проверка после изменения' }],
    ['calc.ts', { i: 'Retrying after failure' }], ['calc.ts', { i: 'Reading remaining code' }],
    ['calc.ts', { details: { truncated: true } }], ['calc.ts', { details: { totalLines: 5 } }],
    ['calc.ts', { details: { resolvedPath: 'another.ts' } }], ['calc.ts', { details: { raw: true } }],
    ['calc.ts', { details: { displayContent: { startLine: 2, lineNumbers: [2, 3] } } }],
    ['calc.ts', { text: 'Cut, stored whole. Call ctx_search({queries:[""], source:"s1"})' }],
  ]) {
    read(path, options);
    assert.equal(read(path, options)?.cause, undefined, path);
  }
  read();
  feed('grep', { pattern: 'total' }, blocks('new match'), { matchCount: 1 });
  assert.equal(read().cause, undefined);
  assert.equal(read('calc.ts', { extra: { now: 121_000 } }).cause, undefined);
});

test('a confirmed wrong-line lookup resolves against the complete original, including mounted #N', async t => {
  for (const [file, body, symbol, occurrence, mounted] of [
    ['order.py', 'import prices\nprices.look_up_price()\npass\n', 'look_up_price', 1, false],
    ['total.tsx', 'const subtotal = 0;\nreturn <b>{total + total}</b>;\n', 'total#2', 2, true],
    ['total.js', 'const subtotal = 0;\nreturn total;\n', 'total', 1, false],
    ['total.ps1', '$amount = 1\nGet-Total $amount\n', 'Get-Total', 1, true],
  ]) {
    const { read, lsp, messages } = await fixture(t, file, body);
    read(file + ':raw');
    const name = symbol.split('#')[0];
    const point = lsp({ ...references, file, line: 1, symbol }, `LSP error: Symbol "${name}" not found on line 1`, { mounted });
    assert.equal(point.valid(messages), true, file);
    assert.deepEqual(point.resolve(messages), { cause: 'lspLine', line: 2, occurrence }, file);
    assert.equal(point.valid(messages.slice(2)), false);
    assert.doesNotMatch(JSON.stringify(point), /look_up_price|Get-Total|total\.|order\.py|opaque/);
  }
});

test('multiple possible positions, stale text and a partial first view never authorize a guessed line', async t => {
  const error = 'LSP error: Symbol "total" not found on line 2';
  for (const body of ['total + total\npass\n', 'total\npass\ntotal\n', 'subtotal\npass\n']) {
    const { read, lsp, messages } = await fixture(t, 'calc.ts', body);
    read();
    const point = lsp(references, error);
    assert.equal(point.valid(messages), true);
    assert.deepEqual(point.resolve(messages), { cause: 'lspAmbiguous' });
  }
  const repeated = await fixture(t, 'calc.ts', 'total + total\npass\ntotal + total\n');
  repeated.read();
  const ambiguous = repeated.lsp({ ...references, symbol: 'total#2' }, error);
  assert.deepEqual(ambiguous.resolve(repeated.messages), { cause: 'lspAmbiguous' });
  const { read, lsp, messages, cwd } = await fixture(t);
  read('calc.ts:1-1:raw');
  assert.equal(lsp(references, error).cause, 'lspAmbiguous');
  read();
  assert.equal(lsp(references, 'LSP error: Symbol "other" not found on line 2').cause, undefined);
  assert.equal(lsp(references, error, { details: { request: { ...references, line: 1 } } }).cause, undefined);
  const point = lsp(references, error);
  await writeFile(join(cwd, 'calc.ts'), source.replace('tax = 1', 'tax = 2'));
  assert.equal(point.valid(messages), false);
});

test('a cold status and unassigned shell output do not establish a missing file server', async t => {
  const { lsp, feed, messages } = await fixture(t);
  const absent = "No language server for .ts:\n  typescript-native: no tsconfig.json in the file's directory or its parents";
  assert.equal(lsp({ action: 'status', file: 'calc.ts' }, 'No language servers configured for this project', { success: true })?.cause, undefined);
  assert.equal(feed('bash', { command: 'lsp references' }, blocks(absent), { toolCommands: [
    { tool: 'lsp', mode: 'execute', args: references, inner: { success: false } },
  ] })?.cause, undefined);
  const point = lsp(references, absent, { mounted: true, details: { serverName: undefined } });
  assert.equal(point.cause, 'lspRoot');
  assert.equal(point.valid(messages), true);
  assert.equal(lsp(references, 'No language server handles .py files')?.cause, undefined);
  assert.equal(lsp({ ...references, file: '../calc.ts' }, 'No language server handles .ts files')?.cause, undefined);
  assert.equal(lsp({ ...references, file: 'secret.ts' }, 'No language server handles .ts files')?.cause, undefined);
});

test('only one policy-authorized standard read timeout can use a visible live indexing response for this file', async t => {
  const { lsp, messages, feed, cwd } = await fixture(t);
  const allowed = { extra: { retryAllowed: true }, details: { root: cwd } };
  assert.equal(lsp(references, deadline, allowed).cause, undefined);
  lsp(references, indexing, { success: true, mounted: true, details: { rootPath: cwd } });
  const point = feed('lsp', references, blocks(deadline), allowed.details, allowed.extra, true);
  assert.equal(point.cause, 'lspIndex');
  assert.equal(point.valid(messages), true);
  assert.equal(point.valid(messages.slice(-2)), false);
  assert.equal(lsp(references, deadline, allowed).cause, undefined);
  lsp({ action: 'diagnostics', file: 'calc.ts' }, `OK\n! calc.ts: ${server} is still indexing (imports); diagnostics may be incomplete, retry once it finishes`, { success: true, details: { projectRoot: cwd } });
  assert.equal(lsp(references, deadline, allowed).cause, 'lspIndex');
});

test('a shared cwd cannot replace an explicit unambiguous server root on both results', async t => {
  const { lsp, feed, cwd } = await fixture(t);
  const allowed = { retryAllowed: true };
  const confirmed = { root: cwd };
  for (const invalid of [undefined, { cwd }, { root: '' }, { root: '.' }, { root: 42 },
    { root: cwd, projectRoot: join(cwd, 'nested') }]) {
    for (const [first, second] of [[invalid, invalid], [invalid, confirmed], [confirmed, invalid]]) {
      lsp(references, indexing, { success: true, details: first });
      assert.equal(feed('lsp', references, blocks(deadline), second, allowed, true).cause, undefined);
    }
  }
});

test('status alone, another root, a different server, cancellation, writes or a chosen timeout never justify retry', async t => {
  const { lsp: lookup, cwd } = await fixture(t);
  const lsp = (args, text, options) => lookup(args, text, { ...options, details: { root: cwd, ...options.details } });
  const allowed = { retryAllowed: true };
  lsp({ action: 'status', file: 'calc.ts' }, `Language servers: ${server} (indexing: imports)`, { success: true });
  assert.equal(lsp(references, deadline, { extra: allowed }).cause, undefined);
  lsp(references, indexing, { success: true, details: { root: join(cwd, 'one') } });
  assert.equal(lsp(references, deadline, { extra: allowed, details: { root: join(cwd, 'two') } }).cause, undefined);
  lsp(references, indexing, { success: true });
  lsp({ action: 'status' }, `Language servers: ${server} (configured, not started)`, { success: true });
  assert.equal(lsp(references, deadline, { extra: allowed }).cause, undefined);
  lsp(references, indexing, { success: true });
  assert.equal(lsp(references, deadline, { extra: allowed, details: { cancelled: true, timedOut: true } }).cause, undefined);
  lsp(references, indexing, { success: true, details: { request: { ...references, file: 'other.ts' } } });
  assert.equal(lsp(references, deadline, { extra: allowed }).cause, undefined);
  lsp(references, indexing, { success: true });
  assert.equal(lsp(references, deadline, { extra: allowed, details: { request: { action: 'rename' } } }).cause, undefined);
  for (const [args, extra, text] of [
    [{}, {}], [{}, { ...allowed, cwd: join(cwd, 'other') }], [{ file: 'other/calc.ts' }, allowed],
    [{}, allowed, deadline.replace(server, 'pyright')], [{}, { ...allowed, outcome: 'cancelled' }],
    [{ timeout: 20 }, allowed], [{}, allowed, deadline.replace('20s', '30s')],
    [{}, { ...allowed, now: 121_000 }], [{}, allowed, deadline.replace('references', 'symbols')],
    ...['rename', 'rename_file', 'request', 'reload', 'code_actions'].map(action =>
      [{ action }, allowed, deadline.replace('references', action)]),
  ]) {
    lsp(references, indexing, { success: true });
    assert.equal(lsp({ ...references, ...args }, text ?? deadline, { extra })?.cause, undefined);
  }
});
