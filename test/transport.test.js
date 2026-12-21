import test from 'node:test';
import assert from 'node:assert/strict';
import { project, repeatRejection } from '../src/projection.js';

const source = 'x'.repeat(29996) + 'TAIL';
const batch = (id, text = source.slice(0, 1000)) => [
  { role: 'assistant', content: [{ type: 'toolCall', name: 'grep', id, arguments: { pattern: 'f', path: '*.ts' } }] },
  { role: 'toolResult', toolCallId: id, toolName: 'grep', isError: false, details: { files: ['app.ts'], truncated: false, matchCount: 1 }, content: [{ type: 'text', text }] },
];

function intact(input) {
  const original = structuredClone(input);
  for (const assist of [false, true]) {
    const view = project(input, assist);
    assert.equal(view.messages, input);
    assert.equal(view.duplicates, 0);
    assert.deepEqual(view.matches, []);
    assert.equal(view.bytes, 0);
    assert.deepEqual(input, original);
  }
}

test('keeps huge transport-sensitive originals, even when identical', () => {
  const input = [...batch('a', source), ...batch('b', source)];
  intact(input);
  const [turn, response] = batch('huge', source + ' auth');
  const event = { ...response, input: turn.content[0].arguments };
  const bytes = Buffer.byteLength(response.content[0].text);
  assert.equal(repeatRejection(event, { bytes, code: 1 }), 'repeatSize');
  assert.equal(repeatRejection(event, { bytes, code: 0 }), 'repeatNonCode');
});

test('never elide across a developer boundary, a partial result, or duplicate response id', () => {
  const text = source.slice(0, 1000);
  for (const boundary of [[{ role: 'developer', content: 'next' }], [batch('a', text)[1]], batch('c', text).slice(0, 1)]) {
    const input = [...batch('a', text), ...boundary, ...batch('b', text)];
    intact(input);
  }
});

test('a partial or inconsistent grep result breaks the chain, including nested limits', () => {
  for (const patch of [
    { perFileLimitReached: 10 }, { fileLimitReached: 20 }, { linesTruncated: true }, { truncated: true },
    { perFileLimitReached: 0 }, { linesTruncated: null }, { scopePath: [] }, { revision: '' },
    { options: { skip: -1 } }, { filters: { gitignore: 'true' } }, { meta: { case: 0 } },
    { truncation: { reason: 'output' } }, { meta: { truncation: { lines: 5 } } }, { meta: { truncated: true } },
    { binaryMatches: ['a.ts'] }, { binaryMatches: 1 }, { missingPaths: ['other.ts'] }, { missingPaths: {} },
    { matchCount: '1' }, { matchCount: 0 }, { matchCount: 1.5 }, { matchCount: Infinity },
    { files: [] }, { files: [null] }, { files: ['app.ts', 'app.ts'], matchCount: 2 }, { fileCount: 2 },
    { fileMatches: [{ path: 'other.ts', count: 1 }] }, { fileMatches: [{ path: 'app.ts', count: 2 }] },
    { meta: 'invalid' }, { error: 'failed' }, { isError: true }, { success: false }, { exitCode: 1 },
  ]) {
    const [assistant, response] = batch('middle');
    Object.assign(response.details, patch);
    assert.equal(repeatRejection({ ...response, input: assistant.content[0].arguments }, { code: 1, bytes: 1000 }),
      'repeatIncomplete', JSON.stringify(patch));
    intact([...batch('a'), assistant, response, ...batch('b')]);
  }
});

test('transport notices override a nominally complete result', () => {
  for (const notice of ['[Output truncated]', 'Binary file app.ts matches', 'More than 10 matches in app.ts']) {
    const [assistant, response] = batch('middle');
    response.content[0].text += `\n${notice}`;
    assert.equal(repeatRejection({ ...response, input: assistant.content[0].arguments },
      { code: 1, bytes: Buffer.byteLength(response.content[0].text) }), 'repeatIncomplete');
    intact([...batch('a'), assistant, response, ...batch('b')]);
  }
});

test('a mixed batch with an error or malformed member never projects a valid sibling or bridges a pair', () => {
  for (const change of [
    (_, response) => { response.isError = true; },
    (_, response) => { response.details.perFileLimitReached = 10; },
    (_, response) => { response.parentToolCallId = 'parent'; },
    (_, response) => { response.toolCallId = 'middle'; },
    (_, response) => { response.toolName = 'read'; },
    (_, response) => { response.content = [null]; },
    (_, response) => { response.content[0].data = 'extra'; },
    (_, response) => { response.input = { pattern: 'other', path: '*.ts' }; },
    (call, response) => { response.input = { ...call.arguments, i: 'Checking runtime flags' }; },
    (call, response) => { call.arguments.i = 'Reviewing access policies'; response.input = call.arguments; },
    call => { call.arguments.regex = '[ab]'; },
    call => { call.id = ''; },
    (call, response) => {
      call.name = response.toolName = 'glob'; call.arguments = { path: '*.ts' }; response.details.error = 'failed';
    },
    (call, response) => {
      call.name = response.toolName = 'read'; call.arguments = { path: 'app.ts' }; response.isError = true;
    },
    (call, response) => {
      call.name = response.toolName = 'read'; call.arguments = { path: 'app.ts' };
      response.content[0].text += '\n[Output truncated]';
    },
  ]) {
    const [turn, valid] = batch('middle'), [other, invalid] = batch('other');
    change(other.content[0], invalid);
    turn.content.push(...other.content);
    for (const responses of [[valid, invalid], [invalid, valid]]) {
      const input = [...batch('a'), turn, ...responses, ...batch('b')];
      intact(input);
      const presented = [];
      project(input, false, undefined, (_, id, key, text, candidate) => presented.push([id, candidate]));
      assert.deepEqual(presented, [['a', false], ['b', false]]);
    }
  }
});

test('a clean read between searches preserves the pair, a failed read or malformed turn breaks it', () => {
  const [assistant, response] = batch('read');
  assistant.content[0].name = response.toolName = 'read';
  assistant.content[0].arguments = { path: 'app.ts:1-10' };
  response.details = { resolvedPath: 'app.ts' };
  const input = [...batch('a'), assistant, response, ...batch('b')];
  assert.equal(project(input, true).duplicates, 1);
  response.isError = true;
  intact(input);
  for (const boundary of [null, { role: 'assistant', content: [null] }, { role: 'toolResult' }, { role: 'assistant', content: 'bad' }]) {
    intact([...batch('a'), boundary, ...batch('b')]);
  }
});

test('aborted turns and malformed assistant entries cannot authenticate a result', () => {
  for (const change of [
    turn => { turn.stopReason = 'aborted'; }, turn => { turn.errorMessage = 'request failed'; },
    turn => { turn.content.push(null); }, turn => { turn.content[0].id = 1; },
    turn => { turn.content[0].arguments = null; },
  ]) {
    const [turn, response] = batch('middle');
    change(turn);
    intact([...batch('a'), turn, response, ...batch('b')]);
  }
});

test('a mixed batch with a repeated ledger identity cannot credit its first duplicate', () => {
  const [turn, first] = batch('b'), [other, second] = batch('c');
  turn.content.push(...other.content);
  const input = [...batch('a'), turn, first, second, ...batch('d')];
  const ledger = (_, id) => ({ id: id === 'c' ? 'b' : id, revision: 'r' });
  for (const assist of [false, true]) {
    const view = project(input, assist, ledger);
    assert.equal(view.messages, input);
    assert.deepEqual(view.matches, []);
    assert.equal(view.duplicates, 0);
  }
});

test('a missing ledger entry cannot bridge two otherwise authorized presentations', () => {
  const input = [...batch('a'), ...batch('missing'), ...batch('b')];
  const ledger = (_, id) => id === 'missing' ? undefined : { id, revision: 'r' };
  for (const assist of [false, true]) {
    const view = project(input, assist, ledger);
    assert.equal(view.messages, input);
    assert.deepEqual(view.matches, []);
    assert.equal(view.duplicates, 0);
  }
});
