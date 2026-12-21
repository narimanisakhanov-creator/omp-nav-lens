import assert from 'node:assert/strict';
import test from 'node:test';
import { createStats } from '../src/stats.js';

const active = () => ['bash', 'lsp'];
const text = value => [{ type: 'text', text: value }];

test('each failed LSP operation contributes one cause, language and action without retaining its input', () => {
  const stats = createStats();
  const result = stats.record({ toolName: 'bash', content: text('unrelated shell output'), details: {
    toolCommands: [
      { tool: 'lsp', mode: 'help' },
      { tool: 'lsp', mode: 'execute', args: { action: 'references', file: 'private.mjs:50-100' },
        inner: { success: false, content: text('No language server for private.mjs') } },
      { tool: 'lsp', mode: 'execute', args: { action: 'hover', file: 'private.PY' },
        inner: { success: false, content: text('LSP error: Symbol "private" not found on line 21') } },
      { tool: 'lsp', mode: 'execute', args: { action: 'references', file: 'private.tsx' },
        inner: { success: false, content: text('LSP references timed out after 20s on typescript-native') } },
      { tool: 'lsp', mode: 'execute', args: { action: 'symbols', file: 'private.ps1' },
        exitCode: 0, inner: { success: false } },
      { tool: 'lsp', mode: 'execute', args: { action: 'private', file: 'private.private' },
        inner: { success: false, content: text('Unexpected private result') } },
      { tool: 'lsp', mode: 'execute', args: { action: 'definition', file: 'private.ts' },
        inner: { success: true, useless: true } },
    ],
  } }, active);
  assert.equal(result.lspErrors, 5);
  assert.equal(result.lspEmpty, 1);
  assert.equal(result.lspOp_references, 2);
  for (const key of ['lspOp_symbols', 'lspOp_hover', 'lspOp_other', 'lspLangTS', 'lspLangPython', 'lspLangJS',
    'lspLangPS', 'lspLangOther', 'lspFailTimeout', 'lspFailUnavailable', 'lspFailSymbol', 'lspFailUnknown', 'lspFailOther']) {
    assert.equal(result[key], 1, key);
  }
  assert.doesNotMatch(JSON.stringify(result), /private|typescript-native|lspOp_definition/);
});

test('one mounted lookup does not own the output of a compound shell invocation or incomplete trace', () => {
  const stats = createStats();
  const toolCommands = [{ tool: 'lsp', mode: 'execute', args: { action: 'definition', file: 'a.ts' },
    exitCode: 0, inner: { success: false } }];
  for (const steps of [undefined, ['RunStart', 'CmdStart', 'Output'],
    ['RunStart', 'CmdStart', 'Output', 'CmdEnd', 'CmdStart', 'CmdEnd', 'RunEnd'],
    ['RunStart', 'Pipeline', 'CmdStart', 'CmdEnd', 'RunEnd']]) {
    const trace = steps && { v: 1, history: steps.map(kind => ({ kind })) };
    const row = stats.record({ toolName: 'bash', content: text('No language server for unrelated.py'),
      details: { trace, toolCommands } }, active);
    assert.equal(row.lspFailUnknown, 1);
    assert.equal(row.lspLangTS, 1);
    assert.equal(row.lspFailUnavailable, undefined);
    assert.equal(row.lspUnavailable, undefined);
  }
});

test('an unavailable status is not a failed lookup; a shared shell response cannot identify the failed server', () => {
  const stats = createStats();
  const status = stats.record({ toolName: 'lsp', input: { action: 'status' },
    content: text('No language servers configured for this project') }, active);
  assert.equal(status.lspUnavailable, 1);
  assert.equal(status.lspErrors, undefined);
  assert.equal(status.lspFailUnavailable, undefined);
  const deadline = stats.record({ toolName: 'lsp', input: { action: 'references', file: 'a.ts:4-6' },
    details: { success: false }, content: text('LSP error: LSP request textDocument/references timed out after 20000ms') }, active);
  assert.equal(deadline.lspFailTimeout, 1);
  assert.equal(deadline.lspLangTS, 1);
  assert.equal(deadline.lspOp_references, 1);
  const batch = stats.record({ toolName: 'bash', content: text('No language server for private.py'), details: {
    toolCommands: [
      { tool: 'lsp', mode: 'execute', inner: { action: 'status', success: true } },
      { tool: 'lsp', mode: 'execute', inner: { action: 'references', success: false } },
    ],
  } }, active);
  assert.equal(batch.lspErrors, 1);
  assert.equal(batch.lspFailUnknown, 1);
  assert.equal(batch.lspLangUnknown, 1);
  assert.equal(batch.lspFailUnavailable, undefined);
  assert.equal(batch.lspUnavailable, undefined);
});
