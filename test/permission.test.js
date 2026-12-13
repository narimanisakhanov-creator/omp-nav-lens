import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('read-only Node permission scope: no writes or assist, process continues', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'nav-denied-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const moduleUrl = new URL('../src/controller.js', import.meta.url);
  const code = `
    import { controller } from ${JSON.stringify(moduleUrl.href)};
    import assert from 'node:assert/strict';
    assert.equal(process.permission.has('fs.write', process.argv[1]), false);
    const app = controller({ dir: process.argv[1], activeTools: () => [], host: async () => ({ compatible: true, version: '19.6.0' }) });
    const ctx = { sessionManager: { getSessionId: () => 'restricted' }, agent: { kind: 'main' }, model: { api: 'openai-completions' } };
    await app.start(ctx);
    const state = await app.command('assist', ctx);
    assert.equal(state.mode, 'observe'); assert.ok(state.error);
    app.result({toolCallId: 'denied', toolName:'read', content: []}, ctx);
    assert.equal(app.context([], ctx), undefined);
    await app.close();
    console.log('continued');`;
  const run = spawnSync(process.execPath, ['--permission', '--allow-fs-read=*', '--input-type=module', '-e', code, dir],
    { cwd: fileURLToPath(new URL('../', import.meta.url)), encoding: 'utf8', windowsHide: true });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /continued/);
  assert.deepEqual(await readdir(dir), []);
});
