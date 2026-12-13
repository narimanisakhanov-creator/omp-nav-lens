import assert from 'node:assert/strict';
import test from 'node:test';
import { project } from '../src/projection.js';

const matches = '[a.ts#ABC]\n' + Array.from({ length: 8 }, (_, i) =>
  `${i + 1}: const itemPrice = prices[${i}]; // стоимость товара в рублях\n`
).join('');
const text = matches + 'x'.repeat(768 - Buffer.byteLength(matches));

function grep(id, path = '*.ts') {
  return { type: 'toolCall', id, name: 'grep', arguments: { pattern: 'itemPrice', path } };
}

function calls(...content) {
  return { role: 'assistant', content };
}

function result(toolCallId, body = text) {
  return {
    role: 'toolResult', toolCallId, toolName: 'grep', isError: false,
    details: { truncated: false, files: ['a.ts'], matchCount: 8 },
    content: [{ type: 'text', text: body }],
  };
}

function unchanged(messages) {
  const original = structuredClone(messages);
  for (const assist of [false, true]) {
    const projected = project(messages, assist);
    assert.deepEqual(projected.messages, original);
    assert.deepEqual(messages, original);
    assert.equal(projected.duplicates, 0);
    assert.equal(projected.bytes, 0);
  }
}

for (const parallel of [false, true]) {
  test(`${parallel ? 'parallel' : 'sequential'} grep saves only the later result, net of marker bytes`, () => {
    const messages = parallel
      ? [calls(grep('a'), grep('b')), result('b'), result('a')]
      : [calls(grep('a')), result('a'), calls(grep('b')), result('b')];
    const original = structuredClone(messages);
    const observed = project(messages, false);
    assert.equal(observed.messages, messages);
    assert.deepEqual(messages, original);

    const assisted = project(messages, true);
    assert.deepEqual(messages, original);
    assert.deepEqual(assisted.messages.slice(0, -1), original.slice(0, -1));
    const last = assisted.messages.at(-1);
    assert.equal(last.toolCallId, original.at(-1).toolCallId);
    assert.equal(last.content.length, 1);
    const [marker] = last.content;
    assert.equal(marker.type, 'text');
    assert.ok(marker.text.trim());
    const saved = Buffer.byteLength(text) - Buffer.byteLength(marker.text);
    assert.ok(saved > 0);
    for (const projection of [observed, assisted]) {
      assert.equal(projection.duplicates, 1);
      assert.equal(projection.bytes, saved);
    }

    const again = project(assisted.messages, true);
    assert.deepEqual(again.messages.slice(0, -1), original.slice(0, -1));
    const withoutSource = parallel ? [messages[0], messages.at(-1)] : messages.slice(-2);
    unchanged(withoutSource);
  });
}

for (const [reason, change] of [
  ['different arguments', (call) => { call.arguments.pattern = 'Price'; }],
  ['changed match', (_, r) => { r.content[0].text = text.replace('prices[7]', 'prices[8]'); }],
  ['changed TAG', (_, r) => { r.content[0].text = text.replace('#ABC', '#DEF'); }],
  ['error', (_, r) => { r.isError = true; }],
  ['truncation', (_, r) => { r.details.truncated = true; }],
  ['mixed image', (_, r) => { r.content.push({ type: 'image', mimeType: 'image/png', data: 'AA==' }); }],
]) {
  test(`preserves both results on ${reason}`, () => {
    const a = grep('a'), b = grep('b');
    const first = result('a'), second = result('b');
    change(b, second);
    unchanged([calls(a), first, calls(b), second]);
    unchanged([calls(b), second, calls(a), first]);
  });
}

test('preserves identical documentation searches and results below 768 bytes', () => {
  const docs = ['a', 'b'].flatMap(id => {
    const response = result(id, text.replace('a.ts', 'a.md'));
    response.details.files = ['a.md'];
    return [calls(grep(id, '*.md')), response];
  });
  unchanged(docs);
  const small = text.slice(0, -1);
  unchanged([calls(grep('a')), result('a', small), calls(grep('b')), result('b', small)]);
});

for (const boundary of ['user', 'branchSummary', 'compactionSummary', 'edit']) {
  test(`does not reuse a grep across ${boundary}`, () => {
    const between = boundary === 'edit' ? [
      calls({ type: 'toolCall', id: 'e', name: 'edit', arguments: { path: 'a.ts' } }),
      { role: 'toolResult', toolCallId: 'e', toolName: 'edit', isError: false, content: [{ type: 'text', text: 'Updated' }] },
    ] : [{ role: boundary, content: 'Next task' }];
    unchanged([calls(grep('a')), result('a'), ...between, calls(grep('b')), result('b')]);
  });
}

test('requires an unambiguous call for each result', () => {
  assert.equal(project([calls(grep('a')), result('a'), calls(grep('a')), result('a')], true).duplicates, 1);
  unchanged([calls(grep('a')), result('a'), calls(grep('b'), grep('b')), result('b')]);
  unchanged([calls(grep('a')), result('a'), result('b')]);
  unchanged([result('a'), calls(grep('b')), result('b')]);
});
