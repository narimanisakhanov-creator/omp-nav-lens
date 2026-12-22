import assert from 'node:assert/strict';
import test from 'node:test';
import { createStats } from '../src/stats.js';
import { createRecovery, lspOperation, outcome } from '../src/outcomes.js';

const text = value => [{ type: 'text', text: value }];
const result = (toolName, input, message, details = {}, isError = false) =>
  ({ toolName, input, content: text(message), details, isError });
const missing = (path = 'hidden-fixture.ts', i) => result('read', { path, i }, `Path '${path}' not found`, {}, true);
const eof = result('read', { path: 'a.ts:8' }, 'Line 8 is beyond end of file (2 lines total). Read an earlier line.',
  { resolvedPath: '/project/a.ts' });
const shell = (command, details, message = '') => result('bash', { command }, message, details);
const classify = event => outcome(event, createStats().record(event, () => ['lsp']));
const args = { action: 'definition', file: 'a.ts', symbol: 'item', line: 8 };
const execute = { mode: 'execute', tool: 'lsp', exitCode: 0, args, inner: { action: 'definition', success: false } };
const trace = { v: 1, history: ['RunStart', 'CmdStart', 'Output', 'CmdEnd', 'RunEnd'].map(kind => ({ kind })) };

test('direct outcomes distinguish useful, empty, incomplete and unconfirmed results without trusting source text', () => {
  for (const [event, expected] of [
    [result('read', { path: 'a.ts' }, "Path 'a.ts' not found"), 'success'],
    [result('read', { path: 'a.ts' }, eof.content[0].text), 'success'],
    [result('read', { path: 'a.ts:2' }, eof.content[0].text, eof.details), 'success'],
    [result('read', { path: 'a.ts' }, 'LSP references timed out after 20s\nCancelled\nNo matches found'), 'success'],
    [missing(), 'failure'], [eof, 'failure'],
    [result('grep', { pattern: 'item' }, 'No matches found', { matchCount: 0, files: [] }), 'empty'],
    [result('grep', { pattern: 'item' }, 'No matches found', { matchCount: 1, files: ['a.ts'] }), 'success'],
    [result('glob', { path: '*.js' }, 'No files found', { files: [] }), 'empty'],
    [result('lsp', args, 'No definitions found'), 'empty'],
    [{ toolName: 'lsp', input: args }, 'unknown'],
    [result('lsp', { action: 'diagnostics' }, 'No issues found'), 'success'],
    [result('read', { path: 'empty.txt' }, ''), 'empty'],
    [result('grep', { pattern: 'x' }, 'No matches found', { matchCount: 0, missingPaths: ['a'] }), 'partial'],
    [result('read', { path: 'a' }, 'body\nCut, stored whole. Call ctx_search({queries:[""], source:"x"})'), 'partial'],
    [result('grep', { pattern: 'x' }, 'body\nCut, 123 B. Call ctx_search(...)'), 'partial'],
    [result('read', { path: 'a' }, 'body', { meta: { truncation: { lines: 5 } } }), 'partial'],
    [shell('true', { exitCode: 0 }), 'success'], [shell('false', { exitCode: 2 }), 'failure'],
    [shell('run', { cancelled: true, exitCode: 1 }), 'cancelled'],
    [shell('run', { status: 'pending' }), 'unknown'],
    [shell('write', { toolCommands: [{ tool: 'write', mode: 'execute', exitCode: 0, inner: { effect: 'unknown' } }] }), 'unknown'],
    [shell('run', { timedOut: true, success: false }), 'timeout'],
    [result('lsp', args, 'LSP error: LSP request textDocument/definition timed out after 20s', {}, true), 'timeout'],
    [result('write', { path: 'a', content: 'v' }, 'stopped', { effect: 'unknown' }, true), 'unknown'],
    [{ toolName: 'read', input: { path: 'a' } }, 'unknown'],
  ]) assert.equal(classify(event), expected, JSON.stringify(event));
});

test('exit 0 does not override inner failure or let an unrelated shell message explain it', () => {
  const message = 'LSP definition timed out after 20s';
  const bash = (toolCommands, trace) => shell('lsp', { exitCode: 0, trace, toolCommands }, message);
  const direct = result('lsp', args, 'failed', { success: false });
  assert.deepEqual(lspOperation(direct), { args, details: direct.details, content: direct.content, isError: true });
  const mixed = bash([execute]);
  assert.equal(classify(mixed), 'failure');
  assert.deepEqual(lspOperation(mixed), { args, details: execute.inner, content: undefined, isError: true });
  const own = bash([execute], trace);
  assert.equal(classify(own), 'timeout');
  assert.deepEqual(lspOperation(own).content, own.content);
  for (const bad of [{ ...trace, v: 2 }, { v: 1, history: trace.history.slice(0, -1) },
    { v: 1, history: [trace.history[0], { kind: 'Pipeline' }, ...trace.history.slice(1)] },
    { v: 1, history: [...trace.history.slice(0, -1), ...trace.history.slice(1)] }]) {
    assert.equal(lspOperation(bash([execute], bad)).content, undefined);
  }
  const inner = { ...execute.inner, content: text('unknown symbol') };
  const privateOutput = bash([{ ...execute, inner }], trace);
  assert.deepEqual(lspOperation(privateOutput).content, inner.content);
  assert.equal(classify(privateOutput), 'failure');
  assert.equal(lspOperation(bash([execute, execute], trace)), undefined);
  assert.equal(lspOperation(bash([{ ...execute, mode: 'help' }], trace)), undefined);
  assert.equal(lspOperation(bash([{ ...execute, args: undefined }], trace)), undefined);
  assert.equal(lspOperation({ ...direct, input: undefined }), undefined);
  assert.equal(lspOperation({ ...direct, parentToolCallId: 'other' }), undefined);
  assert.equal(classify(bash([{ ...execute, inner: { success: true } }])), 'success');
  const laterFailure = bash([{ ...execute, inner: { success: true } }]);
  laterFailure.isError = true;
  assert.equal(lspOperation(laterFailure).isError, false);
  assert.equal(classify(laterFailure), 'failure');
  assert.equal(classify(bash([{ ...execute, inner: { timedOut: true } }])), 'timeout');
  assert.equal(classify(bash([{ ...execute, inner: { aborted: true } }])), 'cancelled');
  assert.equal(classify(bash([{ ...execute, inner: { truncated: true } }])), 'partial');
  assert.equal(classify(bash([{ ...execute, inner: { content: text('Cut, stored whole. Call ctx_search(...)') } }])), 'partial');
  assert.equal(classify(bash([{ ...execute, tool: 'read' }, { ...execute, mode: 'help' }])), 'failure');
});

function sequence() {
  const recovery = createRecovery(), history = [{ role: 'user', content: 'local task', timestamp: 0 }];
  function record(event, now = history.length, id = `call${now}`) {
    const { input, ...response } = event;
    history.push({ role: 'assistant', timestamp: now, content: [{ type: 'toolCall', id, name: event.toolName, arguments: input }] },
      { role: 'toolResult', toolCallId: id, ...response });
    const metrics = createStats().record(event, () => ['lsp']);
    return recovery.record({ event: { ...event, toolCallId: id }, stamp: now, cwd: '/project', now, metrics,
      outcome: outcome(event, metrics), retryAllowed: false })[0];
  }
  return { history, record };
}

test('a matching raw source line cannot become an EOF failure or a repeated path hint', () => {
  const input = { path: 'a.ts:8:raw' }, message = eof.content[0].text;
  for (const metadata of [
    { totalLines: 8, raw: true, fileSize: 120, rowPrefixes: false,
      displayContent: { text: message, startLine: 8, lineNumbers: [8] },
      meta: { source: { type: 'path', value: '/project/a.ts' }, pagedSource: true } },
    { totalLines: 8 }, { totalLines: 3 }, { totalLines: '2' },
    { displayContent: { text: message, startLine: 8, lineNumbers: [8] } },
    { fileSize: 120 }, { rowPrefixes: false }, { meta: { pagedSource: true } },
  ]) {
    const event = result('read', input, message, { ...eof.details, ...metadata });
    const { record } = sequence();
    assert.equal(classify(event), 'success');
    assert.equal(record(event).cause, undefined);
    assert.equal(record(event).cause, undefined);
  }
  assert.equal(classify(result('read', input, message)), 'success');
});

test('host EOF after a shrink needs no successful read metadata', () => {
  const event = result('read', { path: 'a.ts:3-5' }, 'Line 3 is beyond end of file (1 line total).', eof.details);
  const { record, history } = sequence();
  assert.equal(classify(event), 'failure');
  assert.equal(classify({ ...event, details: { ...event.details, totalLines: 1 } }), 'failure');
  assert.equal(record(event).cause, undefined);
  const repeated = record(event);
  assert.equal(repeated.cause, 'checkPath');
  assert.equal(repeated.valid(history), true);
});

test('the second same path failure requires both actual calls and original errors in this request', () => {
  const { record, history } = sequence();
  const first = record(missing('./hidden-fixture.ts', 'Finding source'));
  assert.equal(first.cause, undefined);
  const next = record(missing('hidden-fixture.ts', 'Reading source'));
  assert.equal(next.target, first.target);
  assert.equal(next.strategy, 'retry');
  assert.equal(next.cause, 'checkPath');
  assert.equal(next.evidence, 2);
  assert.equal(next.valid(history), true);
  assert.equal(next.valid(history.slice(2)), false);
  assert.equal(next.valid(history.slice(0, -1)), false);
  const changed = structuredClone(history);
  changed[1].content[0].arguments.i = 'Checking credentials';
  assert.equal(next.valid(changed), false);
  changed[1] = history[1];
  changed[2].content = text('unrelated failure');
  assert.equal(next.valid(changed), false);
  assert.doesNotMatch(JSON.stringify(next), /hidden-fixture|Reading source/);
  const third = record(missing());
  assert.equal(third.key, next.key);
  assert.equal(third.cause, undefined);
  const repaired = record(result('read', { path: 'hidden-fixture.ts:1' }, 'ok'));
  assert.equal(repaired.target, next.target);
  assert.equal(repaired.cause, undefined);
  assert.equal(record(missing()).cause, undefined);
});

test('only matching proven path, schema or status failures qualify; changed conditions break the pair', () => {
  const schema = result('grep', { path: 'src', pattern: 'x', skip: -1 }, 'invalid skip', { error: { code: 'INVALID_ARGUMENTS' } }, true);
  const failed = shell('run', { exitCode: 17 }, 'Path not found');
  const inner = shell('glob', { exitCode: 0, toolCommands: [{ mode: 'execute', tool: 'glob', args: { path: '*.js' },
    exitCode: 0, inner: { success: false } }] });
  assert.equal(classify(inner), 'failure');
  for (const [event, cause] of [[schema, 'checkSchema'], [failed, 'checkStatus'], [inner, 'checkStatus'], [eof, 'checkPath']]) {
    const { record } = sequence();
    assert.equal(record(event).cause, undefined);
    assert.equal(record(event).cause, cause);
  }
  for (const [before, after] of [
    [schema, { ...schema, input: { ...schema.input, skip: -2 } }],
    [schema, { ...schema, details: { ...schema.details, scopePath: 'new' } }],
    [failed, shell('run', { exitCode: 19 }, 'Path not found')],
    [inner, shell('glob', { exitCode: 0, toolCommands: [{ mode: 'execute', tool: 'glob', args: { path: '*.ts' },
      exitCode: 0, inner: { success: false } }] })],
    [missing(), missing('other.ts')], [missing(), { ...missing(), revision: 'new' }],
    [eof, { ...eof, input: { path: 'a.ts:9' } }],
  ]) {
    const { record } = sequence();
    record(before);
    assert.equal(record(after)?.cause, undefined);
  }
  const { record } = sequence();
  record(missing(), 1, 'reused');
  assert.equal(record(missing(), 2, 'reused')?.cause, undefined);
  assert.equal(record(missing(), 120003)?.cause, undefined);
  record(result('write', { path: 'hidden-fixture.ts', content: 'body' }, 'saved'), 120004);
  assert.equal(record(missing(), 120005)?.cause, undefined);
});

test('do not advise on speculation, protected intent, nested work or LSP operations', () => {
  for (const event of [missing('token.ts'), missing('file.ts', 'Проверка прав доступа'),
    { ...missing(), parentToolCallId: 'parent' }, result('read', { path: 'x' }, 'unexpected', {}, true),
    { ...missing(), details: { resolvedPath: '/project/.env' } },
    shell('echo', {}, 'Command timed out after 1s'),
    result('read', { path: 'a' }, "Path 'a' not found"), result('lsp', args, 'timeout', { timedOut: true }, true),
    shell('lsp', { toolCommands: [execute], exitCode: 1 }), shell('echo failed', { exitCode: 0 }, 'Validation failed'),
  ]) {
    const { record } = sequence();
    assert.equal(record(event)?.cause, undefined);
    assert.equal(record(event)?.cause, undefined);
  }
  const { record } = sequence();
  record(missing());
  assert.equal(record(missing('hidden-fixture.ts', 'Inspecting secrets'))?.cause, undefined);
  assert.equal(record(missing())?.cause, undefined);
  const bounded = sequence();
  bounded.record(missing());
  for (let i = 0; i < 64; i++) bounded.record(missing(`f${i}.ts`));
  assert.equal(bounded.record(missing()).cause, undefined);
});

test('uncertain mutations merit one immediate effect check, never a blind retry or a guessed write', () => {
  const write = result('write', { path: 'a.txt', content: 'v' }, 'Write timed out', { timedOut: true }, true);
  const append = shell("printf 'x' >> disposable.txt; (exit 17)", { exitCode: 17 });
  assert.equal(classify(append), 'unknown');
  const edit = { input: ['open a.txt', 'find\na', 'rep\nb'].map(part => `@@:${part}`).join('\n') };
  for (const event of [write, append, result('edit', edit, 'stopped', { effect: 'unknown' }, true)]) {
    const { record, history } = sequence();
    const once = record(event);
    assert.equal(once.evidence, 2);
    assert.equal(once.cause, 'checkEffect');
    assert.equal(once.valid(history), true);
    assert.equal(once.valid([]), false);
    assert.equal(record(event)?.cause, undefined);
    assert.doesNotMatch(JSON.stringify(once), /printf|disposable|a\.txt|@@:/);
  }
  for (const event of [{ ...write, details: { timedOut: true, applied: false } }, shell("printf 'x'", { timedOut: true }),
    shell("echo 'x >> file'", { timedOut: true }), shell('cat a', { timedOut: true }),
    result('write', write.input, 'rejected', { code: 'INVALID_ARGUMENTS' }, true),
    { toolName: 'write', input: write.input },
    result('write', write.input, 'saved', { applied: true }),
    result('write', write.input, 'saved')]) assert.equal(sequence().record(event)?.cause, undefined);
});
