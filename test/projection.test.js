import assert from 'node:assert/strict';
import test from 'node:test';
import { project, queryKey, repeatRejection } from '../src/projection.js';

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
    assert.equal(projected.messages, messages);
    assert.deepEqual(messages, original);
    assert.equal(projected.duplicates, 0);
    assert.equal(projected.bytes, 0);
    assert.deepEqual(projected.matches, []);
  }
}

function rejection(call, response) {
  return repeatRejection({ ...response, input: call.arguments }, {
    code: 1, bytes: Buffer.byteLength(response.content[0].text),
  });
}

function payload(marker) {
  const prefix = '[Nav Lens: exact duplicate grep ';
  assert.ok(marker.startsWith(prefix) && marker.endsWith(']'));
  assert.doesNotMatch(marker, /[\x00-\x1f\x7f-\x9f\u061c\u2028\u2029]/);
  return JSON.parse(marker.slice(prefix.length, -1));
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
    assert.deepEqual(payload(marker.text), { pattern: 'itemPrice', path: '*.ts' });
    const saved = Buffer.byteLength(text) - Buffer.byteLength(marker.text);
    assert.ok(saved > 0);
    for (const projection of [observed, assisted]) {
      assert.equal(projection.duplicates, 1);
      assert.equal(projection.bytes, saved);
      assert.deepEqual(projection.matches, [{ id: undefined, bytes: saved }]);
    }

    unchanged(assisted.messages);
    const withoutSource = parallel ? [messages[0], messages.at(-1)] : messages.slice(-2);
    unchanged(withoutSource);
  });
}

for (const kind of ['stored whole', '1000 B']) {
  test(`Cut (${kind}) is never a complete grep or a safe companion`, () => {
    const cut = `${text}\nCut, ${kind}. Call ctx_search({queries:[""], source:"fixture"})`;
    unchanged([calls(grep('a')), result('a', cut), calls(grep('b')), result('b', cut)]);
    const read = { type: 'toolCall', name: 'read', id: 'r', arguments: { path: 'a.ts' } };
    unchanged([calls(grep('a')), result('a'), calls(grep('b'), grep('c'), read), result('b'), result('c'),
      { ...result('r', cut), toolName: 'read', details: {} }]);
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

test('the upper byte limit is inclusive and mixed or unsupported searches stay intact', () => {
  const body = 'я'.repeat(8192);
  const history = ['a', 'b'].flatMap(id => [calls(grep(id)), result(id, body)]);
  assert.equal(project(history, true).duplicates, 1);
  unchanged(['a', 'b'].flatMap(id => [calls(grep(id)), result(id, body + 'x')]));
  for (const change of [
    (call, response) => response.details.files.push('manual.md'),
    call => { call.arguments.unknown = true; },
    call => { call.arguments.path = 'local://a.ts'; },
  ]) {
    const messages = structuredClone(history);
    for (const index of [0, 2]) change(messages[index].content[0], messages[index + 1]);
    unchanged(messages);
  }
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

test('the marker preserves the literal search and options, not the free-text intent', () => {
  const pattern = 'цена"\\s+\n\t\x00\x1b\x7f\x85\u061c\u2028\u2029itemPrice|ｓｔｏｃｋ\u200bCount|open_view';
  for (const [options, expected] of [
    [{}, { path: '.' }],
    [{ path: null, skip: null, gitignore: null, case: null }, { path: '.' }],
    [{ path: 'цены\\*.ts;!tests', case: false, gitignore: true, skip: 0 },
      { path: 'цены\\*.ts;!tests', case: false, gitignore: true, skip: 0 }],
  ]) {
    const messages = ['Checking prices', 'Checking stock'].flatMap((i, id) => {
      const call = grep(String(id));
      call.arguments = { pattern, ...options, i };
      return [calls(call), result(call.id)];
    });
    const original = structuredClone(messages);
    const observed = project(messages, false), assisted = project(messages, true);
    const marker = assisted.messages.at(-1).content[0].text;
    assert.deepEqual(payload(marker), { pattern, ...expected });
    const saved = 768 - Buffer.byteLength(marker);
    assert.equal(observed.messages, messages);
    assert.equal(observed.bytes, saved);
    assert.equal(assisted.bytes, saved);
    assert.deepEqual(messages, original);
  }
});

test('the marker budget is inclusive and measured after UTF-8 encoding', () => {
  const length = 512 - Buffer.byteLength('[Nav Lens: exact duplicate grep {"pattern":"","path":"."}]');
  const pattern = 'я'.repeat(Math.floor(length / 2)) + 'x'.repeat(length % 2);
  const messages = ['a', 'b'].flatMap(id => [calls({ ...grep(id), arguments: { pattern } }), result(id)]);
  const view = project(messages, true);
  assert.equal(view.bytes, 256);
  assert.deepEqual(payload(view.messages.at(-1).content[0].text), { pattern, path: '.' });
  for (const index of [0, 2]) messages[index].content[0].arguments.pattern += 'x';
  unchanged(messages);
});

test('overlong or unprofitable markers never lose part of a query to make it fit', () => {
  for (const options of [{ pattern: 'я'.repeat(250) }, { path: 'x'.repeat(900) }, { pattern: '\x1b'.repeat(100) }]) {
    const messages = ['a', 'b'].flatMap(id => {
      const call = grep(id);
      Object.assign(call.arguments, options);
      assert.equal(rejection(call, result(id)), 'repeatSize');
      return [calls(call), result(id)];
    });
    unchanged(messages);
  }
});

test('unknown and malformed search inputs cannot become comparable query keys', () => {
  for (const args of [null, [], {}, { pattern: '' }, { pattern: 123 }, ...[
    { path: false }, { path: ' ' }, { path: 'local://a.ts' }, { i: {} }, { case: 'false' },
    { gitignore: 1 }, { skip: -1 }, { skip: 1.5 }, { skip: '1' }, { skip: Number.MAX_SAFE_INTEGER + 1 },
    { skip: NaN }, { ignore: true }, { regex: true }, { filters: ['src'] }, { range: [1, 5] },
  ].map(options => ({ pattern: 'stock', ...options }))]) {
    assert.equal(queryKey(args), undefined);
    const messages = ['a', 'b'].flatMap(id => {
      const call = { ...grep(id), arguments: args };
      assert.equal(rejection(call, result(id)), 'repeatUnsupported');
      return [calls(call), result(id)];
    });
    unchanged(messages);
  }
});

for (const [signal, patch] of [
  ['intent', { i: 'Rechecking permissions' }], ['intent in Russian', { i: 'Проверка прав доступа' }],
  ['intent without a keyword in the query', { i: 'Reviewing runtime switches' }],
  ['camel case', { pattern: 'verifyAuthToken' }], ['acronyms', { pattern: 'validateJWT' }],
  ['invisible joiner', { pattern: 'checkAu\u200dth' }], ['variation selector', { pattern: 'to\ufe0fken' }],
  ['fullwidth settings', { path: 'src/Ｓｅｔｔｉｎｇｓ.ts' }], ['mixed width', { pattern: 'readＣonＦig' }],
  ['split auth', { pattern: 'verifyA_u-t.h' }], ['split config', { pattern: 'loadCon[_-]?fig' }],
  ['split secret', { pattern: 'getSe.cret' }], ['split intent', { i: 'Checking p a s s w o r d' }],
  ['split Russian intent', { i: 'Проверка кон-фигов' }], ['split environment', { path: '.e_n_v.local' }],
  ['underscores', { pattern: 'CATALOG_API_KEY' }], ['hyphens', { pattern: 'item-feature-gate' }],
  ['dot paths', { pattern: 'process.env.PRICE' }], ['flags', { pattern: 'runtimeFlags' }],
  ['permissions', { pattern: 'getUserRights' }], ['policies', { pattern: 'PricePolicies' }],
  ['credentials', { pattern: 'passwordHash' }], ['settings', { pattern: 'loadShopSettings' }],
  ['secrets in a path', { path: 'src/secrets/*.ts' }], ['Windows path', { path: 'src\\access-control\\*.ts' }],
  ['excluded paths', { path: 'src;!**/security/**' }], ['config path', { path: 'src/app.config.ts' }],
  ['environment file', { path: '.env.production' }], ['environment variable', { pattern: 'NODE_ENV' }],
  ['access model', { pattern: 'checkRBAC' }], ['permission check', { pattern: 'canEditPrice' }],
  ['keys in regex', { pattern: 'api[_-]?key' }], ['runtime switch', { pattern: 'isPriceRolloutActive' }],
  ['permissions in a compact identifier', { pattern: 'checkPerm' }], ['deny rules', { pattern: 'isDenied' }],
  ['runtime modes', { pattern: 'runtime_mode' }], ['identity provider', { path: 'src/oidc/options.ts' }],
  ['split credential', { path: 'src/reset-pass_word.ts' }], ['capability', { pattern: 'canManageStock' }],
  ['split sign-in', { pattern: 'sign[_-]?in' }], ['runtime options', { i: 'Reviewing runtime options' }],
  ['runtime argument', { pattern: 'process.argv' }], ['switches', { pattern: 'useExperimentalStock' }],
  ['secret file', { path: 'src/keys/price.ts' }], ['security audit', { i: 'Checking CSRF protection' }],
  ['runtime mode constant', { pattern: 'IS_PRODUCTION' }], ['debug mode', { pattern: 'debugMode' }],
  ['security intent', { i: 'Reviewing XSS risks' }], ['runtime CLI flag', { pattern: '--dry-run' }],
  ['rollout provider', { pattern: 'launchDarklyClient' }], ['credential file', { path: '.netrc' }],
  ['runtime environment', { pattern: '__DEV__' }], ['database credential', { pattern: 'DATABASE_URL' }],
  ['authorization rule', { pattern: 'checkEntitlement' }], ['secret in a URL', { pattern: 'https://user:pass@example.com' }],
  ['guest access rule', { pattern: 'allowGuest' }], ['dry-run flag', { pattern: 'isDryRun' }],
  ['service credential', { pattern: 'getUserCreds' }], ['security policy', { pattern: 'requireTLS' }],
  ['OTP identifier', { pattern: 'verifyOtp' }], ['password abbreviation', { pattern: 'pwdHash' }],
  ['SSO path', { path: 'src/ssoRedirect.ts' }], ['TOTP identifier', { pattern: 'verifyTOTP' }],
]) {
  test(`protected lookups stay full and uncounted: ${signal}`, () => {
    const messages = ['a', 'b'].flatMap(id => {
      const call = grep(id);
      Object.assign(call.arguments, patch);
      assert.equal(rejection(call, result(id)), 'repeatUnsupported');
      return [calls(call), result(id)];
    });
    unchanged(messages);
  });
}

test('protected data in the response or effective scope excludes otherwise neutral lookups', () => {
  for (const [details, suffix] of [
    [{ files: ['src/roleChecks.ts'] }], [{ scopePath: 'src/ACL' }],
    [{ cwd: '/repo', searchPath: '/repo/src/featureFlags' }], [{ meta: { source: { path: 'authz.ts' } } }],
    [{ cwd: 'C:\\work', searchPath: 'C:\\work\\credentials' }], [{ files: ['app.ts', 'admin.ts'] }],
    [{ cwd: 'C:\\work', searchPath: 'c:/work/auth' }], [{ cwd: '/repo', searchPath: '/repo-secret' }],
    [{ effectiveScope: { paths: ['src/policy'] } }], [{ filters: ['settings/**'] }],
    [{ filters: { 'src/config/*.ts': true } }],
    [{ files: ['src/co\u2060nfig.ts'] }], [{}, '\nconst Ａｕ\u200bｔｈ = lookup();'],
    [{}, '\nreadSet_tings();'], [{}, '\nconst value = process.e.n.v;'],
    [{ options: { featureFlags: true } }],
    [{ featureFlags: true }], [{ scope: { permissions: true } }],
    [{ cwd: '/repo', scope: { cwd: '/repo/auth' } }], [{ meta: { source: { cwd: '/repo/settings' } } }],
    [{}, '\nverifyOtp(code)'], [{}, '\npwdHash(value)'], [{}, '\nssoRedirect(url)'], [{}, '\nverifyTOTP(code)'],
    [{ searchPath: 'C:/repo/runtime-flags' }], [{ fileMatches: [{ path: 'auth.ts', count: 8 }] }],
    [{}, '\nconst privateKey = lookup();'], [{}, '\nif (isAdmin) allow();'],
    [{}, '\ngetPriceToggle();'], [{}, '\n// Настройки безопасности'],
    [{}, '\nif (process.argv.includes("--dry-run")) return;'],
  ]) {
    const messages = ['a', 'b'].flatMap(id => {
      const response = result(id, text + (suffix ?? ''));
      Object.assign(response.details, details);
      assert.equal(rejection(grep(id), response), 'repeatUnsupported');
      return [calls(grep(id)), response];
    });
    unchanged(messages);
  }
  for (const patch of [{ scope: { permissions: true } }, { cwd: '/repo/security' }]) {
    const messages = ['a', 'b'].flatMap(id => {
      const response = { ...result(id), ...patch };
      assert.equal(rejection(grep(id), response), 'repeatUnsupported');
      return [calls(grep(id)), response];
    });
    unchanged(messages);
  }
  const protectedInput = { ...grep('a').arguments, i: 'Checking API keys' };
  unchanged([calls(grep('a')), { ...result('a'), input: protectedInput }, calls(grep('b')), result('b')]);
  const check = grep('b');
  check.arguments.i = 'Checking authentication';
  unchanged([calls(grep('a')), result('a'), calls(check), result('b'), calls(grep('c')), result('c')]);
});

test('equal text does not hide a different regex, scope, exclusion, range or pagination', () => {
  for (const patch of [
    { pattern: '(?:itemPrice)' }, { path: 'src/*.ts' }, { path: '*.ts;!tests' }, { path: 'a.ts:1-20' },
    { case: false }, { gitignore: false }, { skip: 1 },
  ]) {
    const b = grep('b');
    Object.assign(b.arguments, patch);
    unchanged([calls(grep('a')), result('a'), calls(b), result('b')]);
  }
});

test('actual scope, options, file evidence and explicit revisions matter even without a ledger', () => {
  for (const [key, a, b] of [
    ['scopePath', 'src', 'test'], ['searchPath', '/repo/src', '/repo/test'], ['cwd', '/one', '/two'],
    ['filters', ['!tests'], ['!examples']], ['options', { case: true }, { case: false }],
    ['range', { start: 5 }, { start: 6 }], ['regex', true, false], ['skip', 1, 2],
    ['files', ['a.ts'], ['b.ts']], ['matchCount', 8, 9], ['tag', 'v1', 'v2'],
    ['tags', { 'a.ts': 'r1' }, { 'a.ts': 'r2' }], ['revision', 'v1', undefined],
    ['meta', { source: { revision: 'v1' } }, { source: { revision: 'v2' } }],
  ]) {
    const first = result('a'), second = result('b');
    first.details[key] = a;
    if (b !== undefined) second.details[key] = b;
    assert.equal(rejection(grep('a'), first), undefined, key);
    assert.equal(rejection(grep('b'), second), undefined, key);
    unchanged([calls(grep('a')), first, calls(grep('b')), second]);
  }
  unchanged([calls(grep('a')), { ...result('a'), revision: 'one' }, calls(grep('b')), { ...result('b'), revision: 'two' }]);
  unchanged([calls({ ...grep('a'), tag: 'one' }), result('a'), calls({ ...grep('b'), tag: 'two' }), result('b')]);
  unchanged([{ ...calls(grep('a')), revision: 'one' }, result('a'), { ...calls(grep('b')), revision: 'two' }, result('b')]);
});

test('stock searches in an ordinary scope can fold despite a protected word in the workspace prefix', () => {
  const messages = ['a', 'b'].flatMap(id => {
    const call = grep(id, 'src');
    call.arguments.pattern = 'checkStock';
    call.arguments.i = 'Checking case-sensitive stock matches';
    const response = result(id, text.replaceAll('itemPrice', 'checkStock'));
    Object.assign(response.details, {
      cwd: '/ci/security', scopePath: 'src', searchPath: '/ci/security/src',
      files: ['src/stock.ts'], fileCount: 1, fileMatches: [{ path: 'src/stock.ts', count: 8 }],
      missingPaths: [], binaryMatches: [], linesTruncated: false, perFileLimitReached: undefined,
      caseSensitivity: true, options: { caseSensitive: true }, revision: 'one', displayContent: `UI ${id}`,
    });
    assert.equal(rejection(call, response), undefined);
    return [calls(call), response];
  });
  assert.equal(project(messages, false).duplicates, 1);
  assert.deepEqual(payload(project(messages, true).messages.at(-1).content[0].text), { pattern: 'checkStock', path: 'src' });
  for (const index of [1, 3]) Object.assign(messages[index].details, { cwd: 'C:\\ci\\security', searchPath: 'c:/CI/security/src' });
  assert.equal(project(messages, true).duplicates, 1);
});

test('both sides must be distinct authorized events with matching nonempty revisions', () => {
  const a = { id: 'first', revision: 'one' }, b = { id: 'second', revision: 'one' };
  const messages = [calls(grep('a')), result('a'), calls(grep('b')), result('b')];
  for (const ledger of [
    [undefined, b], [a, undefined], [a, a], [a, { ...b, revision: 'two' }], [a, { ...b, id: '' }],
    [{ id: 'first' }, { id: 'second' }], [{ ...a, revision: '' }, { ...b, revision: '' }], ['first', 'second'],
  ]) {
    for (const assist of [false, true]) {
      const view = project(messages, assist, (_, id) => ledger[id === 'a' ? 0 : 1]);
      assert.equal(view.messages, messages);
      assert.deepEqual(view.matches, []);
      assert.equal(view.duplicates, 0);
      assert.equal(view.bytes, 0);
    }
  }
});

test('the first verified presentation without a partner can still be attributed', () => {
  const messages = [{ ...calls(grep('only')), timestamp: 7 }, result('only')];
  const presentations = [];
  const view = project(messages, true, () => undefined, (...args) => presentations.push(args));
  assert.equal(view.messages, messages);
  assert.deepEqual(presentations, [[7, 'only', queryKey(grep('only').arguments), text, false, messages[1]]]);
});

test('a parallel pair charges the later result, not call order or another use of the same ledger identity', () => {
  const messages = [calls(grep('a'), grep('b')), result('b'), result('a')];
  const view = project(messages, true, (_, callId) => ({ id: `event-${callId}`, revision: 'same' }));
  assert.equal(view.messages[1], messages[1]);
  assert.deepEqual(payload(view.messages[2].content[0].text), { pattern: 'itemPrice', path: '*.ts' });
  assert.deepEqual(view.matches, [{ id: 'event-a', bytes: view.bytes }]);
  const replay = project([...messages, calls(grep('a')), result('a')], true,
    (_, callId) => ({ id: `event-${callId}`, revision: 'same' }));
  assert.deepEqual(replay.matches, view.matches);
  assert.equal(replay.messages.at(-1).content[0].text, text);
});

test('verified events bind to the exact presentation and a revision change starts a fresh pair', () => {
  const messages = [1, 2, 3].flatMap(timestamp => [
    { ...calls(grep('reused')), timestamp }, result('reused'),
  ]);
  const original = structuredClone(messages);
  for (const assist of [false, true]) {
    const presented = [], checked = [];
    const view = project(messages, assist, (timestamp, callId, key, body, response) => {
      assert.equal(response, messages[2 * timestamp - 1]);
      assert.equal(callId, 'reused');
      assert.equal(key, queryKey(messages[2 * timestamp - 2].content[0].arguments));
      assert.equal(body, text);
      checked.push(timestamp);
      return { id: `event${timestamp}`, revision: timestamp === 1 ? 'before' : 'after' };
    }, (...args) => presented.push(args));
    assert.deepEqual(checked, [1, 2, 3]);
    const key = queryKey(messages[0].content[0].arguments);
    assert.deepEqual(presented, [
      [1, 'reused', key, text, false, messages[1]], [2, 'reused', key, text, false, messages[3]],
      [3, 'reused', key, text, true, messages[5]],
    ]);
    assert.deepEqual(view.matches, [{ id: 'event3', bytes: view.bytes }]);
    assert.equal(view.duplicates, 1);
    assert.ok(view.bytes > 0);
    if (assist) {
      assert.deepEqual(view.messages.slice(0, -1), original.slice(0, -1));
      assert.deepEqual(payload(view.messages.at(-1).content[0].text), { pattern: 'itemPrice', path: '*.ts' });
    } else assert.equal(view.messages, messages);
    assert.deepEqual(messages, original);
  }
});
