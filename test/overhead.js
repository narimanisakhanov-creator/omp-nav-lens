import { performance } from 'node:perf_hooks';
import { mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { controller } from '../src/controller.js';

// Synthetic calls only; these never enter a user's live aggregates.
const ctx = { sessionManager: { getSessionId: () => 'bench' }, model: { api: 'openai-completions', id: 'local' }, agent: { kind: 'main', id: 'main' } };
const input = { path: '*.ts', pattern: 'itemPrice' };
const result = { role: 'toolResult', isError: false, toolName: 'grep', input,
  content: [{ type: 'text', text: 'const x = itemPrice();\n'.repeat(100) }],
  details: { files: ['app.ts'], truncated: false, matchCount: 100 } };
const count = 512;
const summarize = samples => {
  samples.sort((a, b) => a - b);
  const percentiles = samples.length >= 100 ? [.50, .95, .99] : [.50];
  return { n: samples.length, mean: Number((samples.reduce((a, b) => a + b, 0) / samples.length).toFixed(2)),
    ...Object.fromEntries(percentiles.map(q => [`p${q * 100}`, Number(samples[Math.ceil(q * samples.length) - 1].toFixed(2))])) };
};
for (const mode of ['observe', 'assist']) {
ctx.cwd = await mkdtemp(join(tmpdir(), 'nav-perf-'));
const dir = join(ctx.cwd, 'state');
const app = controller({ dir, activeTools: () => ['grep'], host: async () => ({ compatible: true, version: '19.6.0' }) });
const resultUs = [], contextUs = [], flushMs = [], messageUs = [];
try {
  await writeFile(join(ctx.cwd, 'app.ts'), result.content[0].text);
  let before, after, state;
  try {
    await app.start(ctx);
    assert.equal((await app.command(mode, ctx)).mode, mode);
    before = process.memoryUsage();
    await measure();
    state = await app.command('week', ctx);
    after = process.memoryUsage();
  } finally { await app.close(); }
  assert.equal(state.report.totals.calls, count);
  assert.equal(state.report.totals.candidates, count - count / 32);
  const m = state.report.totals;
  if (state.decision.regression) assert.equal(state.mode, 'observe');
  else assert.equal(m.folds ?? 0, mode === 'assist' ? m.candidates : 0);
  const handlers = resultUs.concat(contextUs);
  let filesBytes = 0;
  for (const f of await readdir(dir)) filesBytes += (await stat(join(dir, f))).size;
  console.log(JSON.stringify({ runtime: process.version, count, mode, lastMode: state.mode,
    handlersUs: summarize(handlers), over5msFraction: handlers.filter(x => x > 5000).length / handlers.length,
    messageUs: summarize(messageUs), resultUs: summarize(resultUs), contextUs: summarize(contextUs),
    flushMs: summarize(flushMs), filesBytes, heapChange: after.heapUsed - before.heapUsed, rssChange: after.rss - before.rss,
    peakProcessRSSKiB: process.resourceUsage().maxRSS }));
} finally { await rm(ctx.cwd, { recursive: true, force: true, maxRetries: 3 }); }

async function measure() {
  for (let i = 0; i < count; i += 32) {
    const messages = [];
    for (let j = i; j < i + 32; j++) {
      const id = `c${j}`;
      const assistant = { role: 'assistant', timestamp: j, content: [{ type: 'toolCall', id, name: 'grep', arguments: input }] };
      const event = { ...result, toolCallId: id };
      messages.push(assistant, event);
      let start = performance.now();
      app.message(assistant, ctx);
      messageUs.push((performance.now() - start) * 1000);
      start = performance.now();
      app.result(event, ctx);
      resultUs.push((performance.now() - start) * 1000);
      start = performance.now();
      app.context(messages, ctx);
      contextUs.push((performance.now() - start) * 1000);
    }
    const start = performance.now();
    await app.flush();
    flushMs.push(performance.now() - start);
  }
}
}
