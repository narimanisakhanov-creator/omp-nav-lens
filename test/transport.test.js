import test from 'node:test';
import assert from 'node:assert/strict';
import { project } from '../src/projection.js';

const source = 'x'.repeat(29996) + 'TAIL';
const batch = (id, text) => [
  { role: 'assistant', content: [{ type: 'toolCall', name: 'grep', id, arguments: { pattern: 'f', path: '*.ts' } }] },
  { role: 'toolResult', toolCallId: id, toolName: 'grep', isError: false, details: { files: ['app.ts'], truncated: false, matchCount: 1 }, content: [{ type: 'text', text }] },
];
test('keeps huge transport-sensitive originals, even when identical', () => {
  const input = [...batch('a', source), ...batch('b', source)];
  assert.equal(project(input, true).messages, input);
});
test('never elide across a developer boundary, a partial result, or duplicate response id', () => {
  const text = source.slice(0, 1000);
  for (const boundary of [[{ role: 'developer', content: 'next' }], [batch('a', text)[1]], batch('c', text).slice(0, 1)]) {
    const input = [...batch('a', text), ...boundary, ...batch('b', text)];
    assert.equal(project(input, true).messages, input);
  }
});
