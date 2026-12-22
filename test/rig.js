import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { hash } from 'node:crypto';
import { once } from 'node:events';
import { lstatSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { isolated } from './discovery.js';

const omp = process.platform === 'win32' ? 'omp.exe' : 'omp';
const packageDir = resolve(process.env.NAV_LENS_PACKAGE || fileURLToPath(new URL('../', import.meta.url)));
const provider = 'nav-lens-rig';
const modelId = 'scripted';
const tools = ['read', 'grep', 'bash', 'lsp', 'glob', 'eval', 'task'];

// Decode the provider's marker independently of the extension. Never print its input on failure.
export function assertDuplicate(content, args, where) {
  const prefix = '[Nav Lens: exact duplicate grep ';
  assert.ok(typeof content === 'string' && content.startsWith(prefix) && content.endsWith(']'), where);
  let query;
  try { query = JSON.parse(content.slice(prefix.length, -1)); } catch { assert.fail(`${where}: invalid marker JSON`); }
  const expected = { pattern: args.pattern, path: args.path ?? '.' };
  for (const key of ['case', 'gitignore', 'skip']) if (args[key] != null) expected[key] = args[key];
  assert.ok(query && typeof query === 'object' && Object.keys(query).length === Object.keys(expected).length &&
    Object.entries(expected).every(([key, value]) => query[key] === value), `${where}: wrong marker query`);
}

export function assertPrivate(mode, run, controls) {
  assert.ok(run.daily && run.weekly && run.notices.length, `${mode}: missing publication or notices`);
  const artifacts = { daily: run.daily, weekly: run.weekly, notices: run.notices };
  if (run.report) artifacts.report = run.report;
  for (const [kind, artifact] of Object.entries(artifacts)) {
    const serialized = JSON.stringify(artifact);
    for (const value of controls) {
      assert.ok(!serialized.includes(JSON.stringify(value).slice(1, -1)), `${mode}: fixture data leaked into ${kind}`);
    }
  }
}

async function fixtures(cwd, files) {
  for (const [name, content] of Object.entries(files)) {
    const path = resolve(cwd, name);
    const rel = relative(cwd, path);
    if (!rel || isAbsolute(name) || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`) || name.includes(':')) {
      throw new Error('Fixture must be relative to the test workspace');
    }
    let target = cwd;
    for (const part of rel.split(sep)) {
      target = join(target, part);
      const entry = lstatSync(target, { throwIfNoEntry: false });
      if (!entry) break;
      if (entry.isSymbolicLink() || entry.isFile() && entry.nlink > 1) throw new Error('Fixture cannot overwrite links');
    }
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  }
}

async function workspace(root, cwd, { commands, config, withExtension, adaptive, profile }, baseUrl) {
  // isolated verifies `omp config path` against the temporary HOME before any link.
  const { home, options, cli } = profile ?? await isolated(root);
  if (adaptive) assert.match(cli('--version'), /^omp\/19\.8\.[89]$/, 'adaptive RPC requires a verified host');
  options.cwd = cwd;
  await mkdir(join(cwd, '.omp'), { recursive: true });
  await writeFile(join(cwd, '.omp', 'config.yml'), '{}');
  Object.assign(options.env, { PI_BUILD_URL: baseUrl, PI_GRAMMARS_URL: baseUrl, PI_DISABLE_LSPMUX: '1' });
  const agent = join(home, '.omp', 'agent');
  await writeFile(join(agent, 'config.yml'), JSON.stringify({
    ...config,
    tools: { commands, ...config.tools }, models: { ...config.models, offline: true },
    mcp: { ...config.mcp, shared: false }, lsp: { ...config.lsp, shared: false },
    enabledModels: [`${provider}/${modelId}`],
  }));
  await writeFile(join(agent, 'models.yml'), JSON.stringify({ providers: {
    [provider]: { api: 'openai-completions', type: 'localai', auth: 'none', baseUrl,
      models: [{ id: modelId, reasoning: false, contextWindow: 128000, maxTokens: 4096 }] },
  } }));
  if (withExtension === 'linked' && !profile) {
    const manifest = JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf8'));
    if (manifest.name !== 'omp-nav-lens' || !manifest.omp?.extensions?.includes('./src/index.js')) {
      throw new Error('Not the expected Nav Lens package');
    }
    const link = join(home, '.omp', 'plugins', 'node_modules', manifest.name);
    if (lstatSync(link, { throwIfNoEntry: false })) throw Error('Occupied link destination');
    cli('plugin', 'link', packageDir);
    if (await realpath(link) !== await realpath(packageDir)) throw new Error('Unexpected isolated plugin target');
  }
  return options;
}

async function countTokens(options, input) {
  // One exact input per invocation: concatenating JSON bodies changes token boundaries.
  const path = join(options.env.TEMP, 'measurement.json');
  await writeFile(path, input, { mode: 0o600, flag: 'wx' });
  let child;
  try {
    child = spawnSync(omp, ['toks', path, '--json'], { ...options, encoding: 'utf8', timeout: 30000 });
  } finally { await rm(path); }
  if (child.error || child.status !== 0) throw new Error('Offline tokenizer failed');
  let result;
  try { result = JSON.parse(child.stdout); } catch { throw new Error('Invalid offline tokenizer JSON'); }
  if (result?.source?.kind !== 'file' || result.bytes !== Buffer.byteLength(input) || !Array.isArray(result.encodings)) {
    throw new Error('Tokenizer did not confirm the measured file');
  }
  const encodings = Object.fromEntries(result.encodings.map(({ name, tokens }) => {
    if (typeof name !== 'string' || !Number.isSafeInteger(tokens) || tokens < 0) throw new Error('Invalid token count');
    return [name, tokens];
  }));
  if (!encodings.o200k_base || result.encodings.length < 2 || Object.keys(encodings).length !== result.encodings.length) {
    throw new Error('Missing or ambiguous offline tokenizers');
  }
  return encodings;
}

// OMP serializes a non-displayed agent custom as a trailing synthetic user message.
// Return its entire text to the scenario for exact, case-specific verification. Never
// strip arbitrary user/system messages, metadata, or mixed content from the envelope.
function advisoryText(messages, hints) {
  const tail = messages.at(-1), part = tail?.content?.[0];
  if (hints !== 1 || messages.at(-2)?.role !== 'tool' || tail?.role !== 'user' || Object.keys(tail).length !== 2 ||
      !Array.isArray(tail.content) || tail.content.length !== 1 || part?.type !== 'text' || Object.keys(part).length !== 2 ||
      typeof part.text !== 'string') throw new Error('Unexpected advisory carrier');
  const wrapped = /^<system-reminder>\s*(Nav Lens: [^<>\r\n]+?)\s*<\/system-reminder>$/.exec(part.text);
  const hint = wrapped?.[1] ?? part.text;
  if (!/^Nav Lens: [^<>\r\n]+$/.test(hint) || Buffer.byteLength(hint) > 240) throw new Error('Invalid advisory text');
  return hint;
}

function scriptedProvider(observed, cwd, tokenize, captureRequest) {
  const { requests, measurements } = observed;
  const full = captureRequest || tokenize === 'request';
  let batches, next, callId = 0, compact = false, previous, previousPreamble, failure, dispatched;
  const pending = tokenize ? new Map() : undefined;
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
      if (full && req.method === 'POST') failure = new Error('Unexpected provider endpoint');
      res.writeHead(404).end();
      return;
    }
    try {
      const batchMs = dispatched == null ? undefined : performance.now() - dispatched;
      dispatched = undefined;
      const raw = await text(req);
      const body = JSON.parse(raw);
      if (body?.model !== modelId || !Array.isArray(body.messages) || (!compact && !batches)) {
        if (full) throw new Error('Unexpected request');
        res.writeHead(400).end();
        return;
      }
      const auxiliary = compact || !body.tools?.length;
      const start = body.messages.findIndex(m => m.role === 'user');
      if ((!auxiliary && (start < 0 || next > batches.length)) || (auxiliary && (full || tokenize))) {
        if (full) throw new Error('Unexpected turn');
        res.writeHead(400).end();
        return;
      }
      requests.push(body.messages.filter(m => m.role === 'tool'));
      const payloadBytes = Buffer.byteLength(raw);
      // Compaction may send separate summary instructions. Never store or tokenize them.
      const hints = (raw.match(/Nav Lens: (?!exact duplicate)/gi) ?? []).length;
      if (auxiliary) {
        measurements.push({ auxiliary, payloadBytes, hints });
      } else if (full) {
        if (!Array.isArray(body.tools) || !body.messages.slice(0, start).some(m => ['system', 'developer'].includes(m.role)) ||
            (req.headers['content-length'] && Number(req.headers['content-length']) !== payloadBytes)) {
          throw new Error('Incomplete provider request');
        }
        const calls = [];
        for (const message of body.messages) if (message.role === 'assistant') {
          for (const call of message.tool_calls ?? []) {
            calls.push({ id: call.id, name: call.function.name, args: JSON.parse(call.function.arguments) });
          }
        }
        // Independently check all tool content and the single optional terminal hint.
        // Tokenize and size the *unmodified* request, including the hint and its carrier.
        const advisory = hints ? advisoryText(body.messages, hints) : undefined;
        const toolMessages = new Set(requests.at(-1));
        const envelopeHash = hash('sha256', JSON.stringify(body, function (key, value) {
          if (advisory && this === body && key === 'messages') return value.slice(0, -1);
          return key === 'content' && toolMessages.has(this) ? null : value;
        }));
        const payloadHash = tokenize && hash('sha256', raw);
        measurements.push({ payloadBytes, payloadHash, hints, advisory, envelopeHash, calls, batchMs });
        pending?.set(payloadHash, raw);
      } else {
        const messages = body.messages.slice(start);
        if (tokenize && messages.some(m => m.role === 'system' || m.role === 'developer')) {
          throw new Error('Unexpected privileged message inside benchmark dialog');
        }
        const dialog = Buffer.from(JSON.stringify(messages));
        const dialogHash = hash('sha256', dialog);
        let prefixBytes = 0;
        // Adjacent serialized dialog prefix only; not a provider cache or a billing estimate.
        const limit = previous ? Math.min(previous.length, dialog.length) : 0;
        while (prefixBytes < limit && previous[prefixBytes] === dialog[prefixBytes]) prefixBytes++;
        previous = dialog;
        const measurement = { bytes: dialog.length, payloadBytes, prefixBytes, hints, dialogHash };
        if (tokenize) {
          // Conservative proxy: count a tools + pre-user preamble only if it matches in full.
          // Only the digest survives the request; compare across modes without logging inputs.
          const preamble = JSON.stringify([body.tools, body.messages.slice(0, start)]);
          const digest = hash('sha256', preamble);
          measurement.preambleHash = digest;
          measurement.promptPrefixBytes = digest === previousPreamble ? Buffer.byteLength(preamble) + prefixBytes : 0;
          previousPreamble = digest;
        }
        measurements.push(measurement);
        pending?.set(dialogHash, dialog);
      }
      // Request received: the previous batch is complete and the next has not been dispatched.
      if (!auxiliary && batches[next]?.rpc === 'mutate') {
        const files = batches[next++].files;
        await fixtures(cwd, files);
        for (const [path, content] of Object.entries(files)) {
          if (await readFile(join(cwd, path), 'utf8') !== content) throw new Error('Fixture mutation did not persist');
        }
        observed.rpcResults.push({ rpc: 'mutate', success: true, data: undefined });
      }
      const batch = auxiliary ? 'Fixture summary complete.' : batches[next++];
      const calls = Array.isArray(batch);
      const delta = calls ? { tool_calls: batch } : { content: batch ?? 'Done.' };
      const chunk = (delta, finish_reason) => `data: ${JSON.stringify({
        id: `chatcmpl-${requests.length}`, object: 'chat.completion.chunk', model: modelId,
        created: Math.floor(Date.now() / 1000), choices: [{ index: 0, delta, finish_reason }],
      })}\n\n`;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (full && calls) dispatched = performance.now();
      res.end(chunk({ role: 'assistant', ...delta }, null) + chunk({}, calls ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
    } catch {
      // Do not surface parse errors containing provider input.
      failure = new Error('Rejected scripted provider input or fixture mutation');
      res.writeHead(400).end();
    }
  });
  return {
    server,
    begin(step) {
      compact = step.rpc === 'compact';
      next = 0;
      if (!Array.isArray(step)) return;
      batches = step.map(batch => {
        if (typeof batch === 'string' || batch.rpc === 'mutate') return batch;
        return batch.map(({ name, args }, index) => {
          if (!tools.includes(name)) throw new Error('Tool outside the scenario allowlist');
          return { index, id: `call_${++callId}`, type: 'function', function: { name, arguments: JSON.stringify(args) } };
        });
      });
    },
    end() {
      if (failure) throw failure;
      if (batches && next !== batches.length + 1) throw new Error('Incomplete scripted turn');
      batches = null;
      compact = false;
    },
    async finish(options, cache) {
      if (failure) throw failure;
      if (!tokenize) return;
      for (const m of measurements) {
        const key = full ? m.payloadHash : m.dialogHash;
        if (!cache.has(key)) cache.set(key, await countTokens(options, pending.get(key)));
        pending.delete(key);
        m.encodings = cache.get(key);
        m.tokens = m.encodings.o200k_base;
      }
    },
  };
}

async function rpc(options, { withExtension, commands, persistent, baseUrl, script, steps, adaptive }, observed, session) {
  const extension = withExtension === 'linked' ? [] : ['--no-extensions', ...(withExtension ? ['-e', packageDir] : [])];
  const child = spawn(omp, [
    '--mode', 'rpc', '--offline', `--model=${provider}/${modelId}`, ...extension, '--no-title',
    ...(persistent ? [] : ['--no-session']), ...(session.resume ? [`--resume=${session.resume}`] : []),
    '--no-context-files', '--no-skills', '--no-rules', '--only-mcp=__none__',
    // OMP 19.6 pins explicitly named tools at top level, even with tools.commands enabled.
    ...(commands ? [] : [`--tools=${tools.join(',')}`]),
  ], { ...options, stdio: ['pipe', 'pipe', 'ignore'] });
  const closed = new Promise(resolve => child.once('close', resolve));
  let failure;
  function fail(error) {
    failure ??= error;
    child.kill('SIGKILL');
  }
  child.once('error', fail);
  child.stdin.once('error', fail);
  const timer = setTimeout(() => fail(new Error('OMP RPC timed out')), 60000);
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const started = observed.toolMs && new Map();
  let sequence = 0;
  async function waitFor(type, id) {
    for (;;) {
      const { value, done } = await lines.next();
      if (done) throw failure ?? new Error(`OMP exited before ${type}`);
      let frame;
      try { frame = JSON.parse(value); } catch { throw new Error('Invalid RPC frame'); }
      if (frame.type === 'tool_execution_start' && started) {
        if (!frame.toolCallId || started.has(frame.toolCallId)) throw new Error('Invalid tool execution start');
        started.set(frame.toolCallId, performance.now());
      }
      if (frame.type === 'tool_execution_end') {
        if (started) {
          const began = started.get(frame.toolCallId);
          if (began == null) throw new Error('Missing tool start');
          observed.toolMs.push(performance.now() - began);
          started.delete(frame.toolCallId);
        }
        observed.results.push(frame);
      }
      if (frame.type === 'extension_ui_request' && frame.method === 'notify') observed.notices.push(frame.message);
      if (frame.type === 'extension_error' || frame.type === 'rpc_frame_error') throw new Error(frame.type);
      if (frame.type === 'response' && !frame.success) throw new Error(`RPC ${frame.command} failed`);
      if (frame.type === type && frame.id === id) return frame;
    }
  }
  async function command(type, fields) {
    const id = String(++sequence);
    child.stdin.write(JSON.stringify({ ...fields, id, type }) + '\n');
    return waitFor('response', id);
  }
  async function state() {
    const { model, sessionId } = (await command('get_state')).data;
    if (model.provider !== provider || model.id !== modelId || model.baseUrl !== baseUrl) {
      throw new Error('OMP did not select the loopback model');
    }
    if (adaptive) assert.equal(model.api, 'openai-completions', 'adaptive RPC requires the verified model API');
    return sessionId;
  }
  async function control({ rpc, fields, files }) {
    let data;
    if (rpc === 'mutate') {
      await fixtures(options.cwd, files);
    } else if (rpc === 'remember') {
      session.id = await state();
      if (!session.id) throw new Error('Missing OMP session ID');
      data = { sessionId: session.id };
    } else if (rpc === 'restore') {
      if (!session.id) throw new Error('No remembered session');
      data = (await command('switch_session', { sessionId: session.id })).data;
      if (await state() !== session.id) throw new Error('Wrong restored session');
    } else if (['new_session', 'fork', 'compact', 'clear_context', 'set_auto_compaction'].includes(rpc)) {
      data = (await command(rpc, fields)).data;
      if (rpc === 'new_session' || rpc === 'fork') await state();
    } else {
      throw new Error('RPC step outside the scenario allowlist');
    }
    if (data?.cancelled) throw new Error(`RPC ${rpc} cancelled`);
    observed.rpcResults.push({ rpc, success: true, data });
  }
  try {
    await waitFor('ready');
    const id = await state();
    if (session.resume && id !== session.resume) throw new Error('Wrong resumed session');
    for (const step of steps) {
      script.begin(step);
      const invoke = Array.isArray(step);
      if (!invoke && typeof step !== 'string') {
        await control(step);
      } else {
        const ack = await command('prompt', { message: invoke ? `Scenario ${++session.turn}` : step });
        const result = ack.data?.agentInvoked === false ? ack.data : await waitFor('prompt_result', ack.id);
        if (result.agentInvoked !== invoke || (result.status && result.status !== 'completed')) {
          throw new Error(`Unexpected OMP prompt outcome (${result.status}, invoked=${result.agentInvoked})`);
        }
        if (result.sessionSettled === false) await waitFor('session_settled');
      }
      script.end();
    }
    const { messages } = (await command('get_messages')).data;
    if (started?.size) throw new Error('Unfinished tool execution');
    child.stdin.end();
    const code = await closed;
    if (failure) throw failure;
    if (code !== 0) throw new Error(`OMP exited with code ${code}`);
    return messages;
  } finally {
    clearTimeout(timer);
    if (!child.stdin.writableEnded) child.kill('SIGKILL');
    await closed;
  }
}

async function execute(root, cwd, { withExtension = true, commands = false, config = {}, persistent = false,
  readReport = false, steps, tokenize = false, captureRequest = false, disabled = false, profile }, cache = new Map()) {
  const observed = { requests: [], results: [], notices: [], measurements: [], rpcResults: [] };
  if (captureRequest || tokenize === 'request') observed.toolMs = [];
  const script = scriptedProvider(observed, cwd, tokenize, captureRequest);
  const { server } = script;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
    const adaptive = steps.includes('/nav-lens adaptive');
    const options = await workspace(root, cwd, { commands, config, withExtension, adaptive, profile }, baseUrl);
    if (disabled) options.env.NAV_LENS_DISABLED = '1';
    const session = { turn: 0 };
    const processSteps = part => rpc(options, { withExtension, commands, persistent, baseUrl, script, steps: part, adaptive }, observed, session);
    const restart = steps.findIndex(step => step.rpc === 'restart');
    const rpcStart = performance.now();
    if (restart !== -1) {
      if (!persistent) throw new Error('Restart requires a persistent isolated profile');
      observed.beforeRestart = await processSteps(steps.slice(0, restart));
      if (!session.id) throw new Error('Restart requires a remembered session');
      session.resume = session.id;
      observed.rpcResults.push({ rpc: 'restart', success: true, data: { sessionId: session.id } });
    }
    observed.messages = await processSteps(restart === -1 ? steps : steps.slice(restart + 1));
    observed.rpcMs = Math.round(performance.now() - rpcStart);
    const dir = join(options.env.HOME, '.omp-nav-lens');
    observed.reports = [];
    if (lstatSync(dir, { throwIfNoEntry: false })) {
      const entries = await readdir(dir, { recursive: true, withFileTypes: true });
      observed.reports = entries.filter(entry => entry.isFile()).map(entry => relative(dir, join(entry.parentPath, entry.name))).sort();
    }
    if (readReport) {
      if (!observed.reports.includes('nav-lens.sqlite')) throw new Error('Missing Nav Lens database after exit');
      // Opening the store can repair a missed publication. Inspect the original output first.
      for (const period of ['daily', 'weekly']) {
        const file = observed.reports.findLast(name => name.startsWith(`${period}-`) && name.endsWith('.json'));
        if (file) observed[period] = JSON.parse(await readFile(join(dir, file), 'utf8'));
      }
      // The paired black-box experiment uses only the files published by OMP itself.
      if (readReport !== 'published') {
        const { openStore } = await import('../src/store.js');
        const store = openStore(dir);
        try { observed.report = await store.view('all'); } finally { await store.close(); }
      }
    }
    await script.finish(options, cache);
    return observed;
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

// One disposable HOME survives the whole upgrade chain. Keep CLI operations
// rooted in the original sandbox, separate from the tool working directory.
export async function linkedReads(root, profile, adaptive) {
  const cwd = join(root, 'work');
  await mkdir(cwd, { recursive: true });
  await fixtures(cwd, { 'item.ts': 'export const item = 42;' });
  const read = { name: 'read', args: { path: 'item.ts' } };
  const files = ['config.yml', 'models.yml'].map(name => join(profile.home, '.omp', 'agent', name));
  const original = await Promise.all(files.map(file => readFile(file)));
  try {
    return await execute(root, cwd, { withExtension: 'linked', readReport: 'published', captureRequest: true,
      profile: { ...profile, options: { ...profile.options, env: { ...profile.options.env } } },
      steps: [...(adaptive ? ['/nav-lens adaptive'] : []), [[read], [read]], '/nav-lens health'] });
  } finally {
    // The discovery-only RPC uses the original offline commands model.
    await Promise.all(files.map((file, i) => writeFile(file, original[i])));
  }
}

// Trusted fixtures only: bash and the other tools execute in the real OMP runtime.
export async function runScenario(options) {
  const root = await mkdtemp(join(tmpdir(), 'nav-lens-'));
  try {
    const cwd = join(root, 'work');
    await mkdir(cwd);
    await fixtures(cwd, options.files ?? {});
    return await execute(root, cwd, options);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

// Independent scripts share a single controlled profile and a single SQLite file.
export async function sharedSessions(scenarios) {
  const root = await mkdtemp(join(tmpdir(), 'nav-shared-'));
  const scripts = scenarios.map(() => {
    const observed = { requests: [], results: [], notices: [], measurements: [], rpcResults: [] };
    return { observed, script: scriptedProvider(observed, root, false) };
  });
  const server = createServer((req, res) => {
    const route = /^\/(\d+)(\/v1\/chat\/completions)$/.exec(req.url);
    const item = route && scripts[Number(route[1])];
    if (!item) return res.writeHead(404).end();
    req.url = route[2];
    item.script.server.emit('request', req, res);
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;
    const options = await workspace(root, join(root, 'work'), { withExtension: 'linked', commands: false, config: {} }, `${base}/0/v1`);
    const profiles = await Promise.all(scenarios.map(async ({ files }, index) => {
      const cwd = join(root, `work-${index}`);
      await mkdir(cwd);
      const agent = join(root, `agent-${index}`);
      await mkdir(agent);
      const original = join(options.env.HOME, '.omp', 'agent');
      const catalog = JSON.parse(await readFile(join(original, 'models.yml'), 'utf8'));
      const url = `${base}/${index}/v1`;
      catalog.providers[provider].baseUrl = url;
      await writeFile(join(agent, 'models.yml'), JSON.stringify(catalog));
      await writeFile(join(agent, 'config.yml'), await readFile(join(original, 'config.yml')));
      await fixtures(cwd, { ...files, '.omp/config.yml': '{}' });
      return { cwd, env: { ...options.env, PI_CODING_AGENT_DIR: agent }, url };
    }));
    const results = await Promise.allSettled(profiles.map(({ cwd, env, url }, index) => {
      const { script, observed } = scripts[index];
      return rpc({ cwd, env, windowsHide: true }, { withExtension: 'linked', baseUrl: url, script,
        steps: scenarios[index].steps }, observed, { turn: 0 });
    }));
    for (const result of results) if (result.status === 'rejected') throw result.reason;
    const dir = join(options.env.HOME, '.omp-nav-lens');
    const names = await readdir(dir);
    const read = async prefix => JSON.parse(await readFile(join(dir, names.find(n => n.startsWith(prefix))), 'utf8'));
    const daily = await read('daily-'), weekly = await read('weekly-');
    const { openStore } = await import('../src/store.js');
    const store = openStore(dir);
    try { return { daily, weekly, report: await store.view('all'), runs: scripts.map(s => s.observed) }; }
    finally { await store.close(); }
  } finally {
    server.close(); server.closeAllConnections();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

// Audit before teardown; no request body, profile path or system text in the return value.
export async function pairedScenarios({ files, steps, modes = ['baseline', 'observe', 'assist', 'adaptive'],
  tokenize = true, adaptiveSteps, persistent = false }, audit) {
  const root = await mkdtemp(join(tmpdir(), 'nav-pair-'));
  try {
    const cwd = join(root, 'work'), cache = new Map(), runs = {};
    for (const mode of modes) {
      if (!['baseline', 'observe', 'assist', 'adaptive'].includes(mode)) throw new Error('Invalid paired profile');
      // Same absolute path in the first user reminder, but no surviving workspace, profile,
      // session or store. The only shared cache maps exact request digests to token counts.
      await mkdir(cwd);
      await fixtures(cwd, files);
      const enabled = mode !== 'baseline';
      const command = mode === 'observe' ? '/nav-lens' : `/nav-lens ${mode}`;
      const script = mode === 'adaptive' && adaptiveSteps ? adaptiveSteps : enabled ? [command, ...steps, '/nav-lens'] : steps;
      runs[mode] = await execute(join(root, mode), cwd, { withExtension: enabled, captureRequest: true, persistent,
        tokenize: tokenize && 'request', readReport: enabled && 'published', steps: script }, cache);
      await rm(cwd, { recursive: true, maxRetries: 5 });
    }
    return await audit(runs);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

// Reuse only the read-only fixture cwd (OMP may include it in the first user reminder).
// Each run still gets a fresh OMP process, HOME, provider, session and extension store.
export async function compareScenarios({ files, steps, extraSteps }) {
  const root = await mkdtemp(join(tmpdir(), 'nav-lens-'));
  try {
    const cwd = join(root, 'work');
    await mkdir(cwd);
    await fixtures(cwd, files);
    const cache = new Map();
    const run = (mode, script) => execute(join(root, mode), cwd, {
      withExtension: mode !== 'baseline', steps: script, tokenize: true,
    }, cache);
    const baseline = await run('baseline', steps);
    const observe = await run('observe', [...steps, '/nav-lens']);
    const assist = await run('assist', ['/nav-lens assist', ...steps, '/nav-lens']);
    const runs = { baseline, observe, assist };
    if (extraSteps) runs.extra = await run('extra', ['/nav-lens assist', ...extraSteps]);
    return runs;
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}
