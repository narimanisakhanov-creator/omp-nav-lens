import assert from 'node:assert/strict';
import test from 'node:test';
import { createStats } from '../src/stats.js';

const active = () => ['grep', 'lsp'];
const text = value => [{ type: 'text', text: value }];
const grep = {
  toolName: 'grep', input: { pattern: 'getUnitPrice' }, isError: false,
  content: text('цена'), details: { files: ['app.ts'], matchCount: 12 },
};

function check(delta, expected) {
  for (const [key, count] of Object.entries(expected)) assert.equal(delta[key] ?? 0, count, key);
}

test('direct text bytes belong to the wrapper, nested results never inflate totals', () => {
  const stats = createStats();
  const result = stats.record(grep, active);
  check(result, { calls: 1, bytes: 8, grep: 1, grepBytes: 8, noisy: 1, code: 1, lspAvailable: 1, hints: 0 });
  assert.doesNotMatch(JSON.stringify(result), /цена|getUnitPrice|app\.ts/);
  const nested = stats.record({ ...grep, parentToolCallId: 'eval' }, active);
  check(nested, { nested: 1, calls: 0, bytes: 0, grep: 0, repeatRead: 0, repeatGrep: 0, code: 0, lspAvailable: 0 });
  check(stats.record({ toolName: 'custom', parentToolCallId: 'eval', details: { success: false } }, active),
    { nested: 1, nestedErrors: 1, errors: 0, other: 0 });
  const content = [...text('я'), { type: 'image', data: 'ignored' }, ...text('234')];
  check(stats.record({ toolName: 'eval', content }, active), { calls: 1, eval: 1, bytes: 5, evalBytes: 5 });
});

test('mounted execution records semantic errors even on exit 0; help and private names stay out', () => {
  const stats = createStats();
  const result = stats.record({ toolName: 'bash', content: text('output'), details: { toolCommands: [
    { tool: 'lsp', mode: 'help' },
    { tool: 'lsp', mode: 'execute', exitCode: 0, args: { action: 'definition' }, inner: { success: false } },
    { tool: 'lsp', mode: 'execute', exitCode: 0, inner: { action: 'references', useless: true } },
    { tool: 'mcp__codegraph_explore', mode: 'execute', exitCode: 0 },
    { tool: 'ast_grep', mode: 'execute', exitCode: 2 },
    { tool: 'private_command', mode: 'execute', exitCode: 0, inner: { isError: true } },
  ] } }, active);
  check(result, { calls: 6, mounted: 5, bash: 1, bashBytes: 6, bytes: 6, errors: 3, bashErrors: 0,
    lspAvailable: 1, lsp: 2, lspNav: 2, lspErrors: 1, lspEmpty: 1, lspBytes: 0,
    codegraph: 1, ast: 1, astErrors: 1, other: 1, otherErrors: 1, code: 1 });
  assert.doesNotMatch(JSON.stringify(result), /private_command/);
});

test('unrecognized direct tools cannot create metric keys or leak result text', () => {
  for (const toolName of ['__proto__', 'constructor', 'private_name', 'calls']) {
    const result = createStats().record({ toolName, content: text('secret'), isError: true }, () => []);
    check(result, { calls: 1, errors: 1, bytes: 6, other: 1, otherBytes: 6, otherErrors: 1, lspAvailable: 0 });
    assert.deepEqual(Object.keys(result).filter(k => result[k] !== 0).sort(),
      ['bytes', 'calls', 'errors', 'other', 'otherBytes', 'otherErrors']);
  }
});

test('empty navigation, missing servers and failed requests are separate observations', () => {
  const stats = createStats();
  const lookup = (action, message, details = {}, extra = {}) => stats.record({ toolName: 'lsp',
    input: { action, file: 'app.ts' }, details, content: text(message), ...extra }, active);
  for (const [action, message] of [['hover', 'No hover information'], ['references', 'No references found'],
    ['definition', '  '], ['type_definition', 'No type definition found']]) {
    check(lookup(action, message), { lspNav: 1, lspEmpty: 1, lspErrors: 0, lspUnavailable: 0 });
  }
  check(lookup('symbols', 'none', {}, { useless: true }), { lspEmpty: 1 });
  check(lookup('diagnostics', 'No issues found'), { lspNav: 0, lspEmpty: 0, lspErrors: 0 });
  check(lookup('status', 'No language servers configured for this project'), { lspUnavailable: 1, lspErrors: 0 });
  check(lookup('references', 'No LSP server available for app.ts', { success: false }),
    { errors: 1, lspErrors: 1, lspUnavailable: 1, lspNav: 1, lspEmpty: 0 });
  check(lookup('definition', 'Bad input', { success: false }), { lspErrors: 1, lspEmpty: 0, lspUnavailable: 0 });
  check(lookup('references', 'Found 2 references'), { lspEmpty: 0, lspErrors: 0, code: 1 });
  const trace = { v: 1, history: ['RunStart', 'CmdStart', 'Output', 'CmdEnd', 'RunEnd'].map(kind => ({ kind })) };
  const mounted = stats.record({ toolName: 'bash', content: text('No language server for app.ts'),
    details: { trace, toolCommands: [{ tool: 'lsp', mode: 'execute', exitCode: 0,
      inner: { action: 'definition', success: false } }] } }, active);
  check(mounted, { lspErrors: 1, lspUnavailable: 1, lspEmpty: 0 });
});

test('noisy code searches are passive and exclude regexes, pagination, config and mixed files', () => {
  const stats = createStats();
  for (const input of [{ pattern: 'unit.*Price' }, { pattern: 'UnitPrice', skip: 1 }, { pattern: 'UnitPrice', path: 'omp://docs.ts' }]) {
    check(stats.record({ ...grep, input }, active), { noisy: 0 });
  }
  for (const files of [['a.ts', 'readme.md'], ['webpack.config.js'], ['docs/sample.py'], []]) {
    check(stats.record({ ...grep, details: { ...grep.details, files } }, active), { noisy: 0 });
  }
  check(stats.record(grep, () => ['grep']), { noisy: 1, lspAvailable: 0, hints: 0 });
  check(stats.record({ ...grep, isError: true }, active), { noisy: 0, grepErrors: 1, code: 0 });
});

test('large reads require whole local source; a range is still source interaction', () => {
  const stats = createStats();
  const read = (path, extra) => stats.record({ toolName: 'read', input: { path },
    content: text('я'.repeat(4096)), ...extra }, active);
  for (const path of ['main.py:20-30', 'main.py:1-20:raw']) check(read(path), { large: 0, code: 1 });
  for (const path of ['data.xlsx', 'https://example.test/a.ts', 'local://a.ts', 'docs/a.py']) {
    check(read(path), { large: 0, code: 0 });
  }
  check(read('secret.py', { isError: true }), { large: 0, readErrors: 1, readBytes: 8192 });
  check(read('app.py', { details: { resolvedPath: 'docs/example.py' } }), { large: 0, code: 0 });
  for (const path of ['app.py', 'C:\\src\\ui.tsx', 'another.ts:raw']) check(read(path), { large: 1, hints: 0 });
});

test('repeat queries ignore intent but compare only the latest successful text for the same options', () => {
  const stats = createStats();
  stats.record(grep, active);
  check(stats.record({ ...grep, input: { i: 'different intent', ...grep.input } }, active), { repeatGrep: 1, repeatResults: 1 });
  check(stats.record({ ...grep, input: { ...grep.input, skip: 1 } }, active), { repeatGrep: 0, repeatResults: 0 });
  check(stats.record({ ...grep, content: text('цены') }, active), { repeatGrep: 1, repeatResults: 0 });
  check(stats.record(grep, active), { repeatGrep: 1, repeatResults: 0 });
  const read = { toolName: 'read', input: { path: 'app.ts' }, content: text('цена') };
  check(stats.record(read, active), { repeatRead: 0, repeatResults: 0 });
  check(stats.record(read, active), { repeatRead: 1, repeatResults: 1, repeatReadExact: 1 });
  check(stats.record({ ...read, input: { path: 'app.ts:1-5' } }, active), { repeatRead: 0 });
  check(stats.record({ ...read, content: [...text('це'), ...text('на')] }, active), { repeatRead: 1, repeatResults: 0 });
  for (let i = 0; i < 1024; i++) stats.record({ ...read, input: { path: `f${i}.ts` } }, active);
  check(stats.record(read, active), { repeatRead: 0, repeatResults: 0 });
});

test('scope and future filter options cannot inflate the identical-result counters', () => {
  const stats = createStats();
  for (const [cwd, scopePath, include] of [['one', 'src', '*.ts'], ['two', 'src', '*.ts'],
    ['two', 'src/lib', '*.ts'], ['two', 'src/lib', '*.tsx']]) {
    const input = { ...grep.input, include };
    const details = { ...grep.details, cwd, scopePath };
    check(stats.record({ ...grep, input, details }, active), { repeatGrep: 0, repeatResults: 0 });
    check(stats.record({ ...grep, input: { include, ...grep.input, i: 'recheck' }, details }, active),
      { repeatGrep: 1, repeatResults: 1 });
  }
});

test('exact reads take precedence over subagent grep attribution, including non-code reads', () => {
  const stats = createStats();
  const read = { toolName: 'read', input: { path: 'report.md' }, content: text('цена') };
  for (const event of [read, grep]) {
    check(stats.record(event, active, 'sub'), { repeatResults: 0, repeatReadExact: 0, repeatSubExact: 0 });
  }
  check(stats.record(read, active, 'sub'), { repeatResults: 1, repeatReadExact: 1, repeatSubExact: 0 });
  check(stats.record(grep, active, 'sub'), { repeatResults: 1, repeatReadExact: 0, repeatSubExact: 1 });
  check(stats.record({ ...grep, content: text('other') }, active, 'sub'), { repeatResults: 0, repeatSubExact: 0 });
});
