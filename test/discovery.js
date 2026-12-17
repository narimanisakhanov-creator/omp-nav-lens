import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';

const binary = process.platform === 'win32' ? 'omp.exe' : 'omp';

// A fresh global check only issues an exact, already registered extension command.
// A missing command must never fall through to a model prompt.
export async function inspect(options, expected, actions = ['status', 'health']) {
  const child = spawn(binary, ['--mode', 'rpc', '--offline', '--no-session', '--no-title',
    '--only-mcp=__none__', '--no-context-files', '--no-skills', '--no-rules',
    ...(options.env ? ['--model=nav-lens-rig/commands'] : [])],
    { ...options, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const closed = once(child, 'close');
  const frames = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const timer = setTimeout(() => child.kill('SIGKILL'), 60000);
  const notices = [];
  let seq = 0;
  async function until(type, id) {
    for (;;) {
      const frame = await frames.next();
      if (frame.done) throw Error(`OMP exited before ${type}`);
      const f = JSON.parse(frame.value);
      if (['extension_error', 'rpc_frame_error', 'agent_start', 'tool_execution_start'].includes(f.type)) throw Error(f.type);
      if (f.type === 'extension_ui_request' && f.method === 'notify' && /Nav Lens/i.test(f.message)) notices.push(f.message);
      if (f.type === type && (!id || f.id === id)) return f;
    }
  }
  async function command(type, fields = {}) {
    const id = String(++seq);
    child.stdin.write(JSON.stringify({ type, id, ...fields }) + '\n');
    const ack = await until('response', id);
    if (!ack.success) throw Error(`RPC ${type} failed`);
    if (type !== 'prompt') return ack.data;
    const result = ack.data?.agentInvoked === false ? ack.data : await until('prompt_result', id);
    if (result.agentInvoked !== false || (result.status && result.status !== 'completed')) {
      throw Error('Not completed as a slash command');
    }
  }
  try {
    await until('ready');
    const { commands } = await command('get_available_commands');
    const matches = commands.filter(c => c.name.replace(/^\//, '') === 'nav-lens' || c.aliases?.includes('nav-lens'));
    if (matches.length !== Number(expected)) throw Error(`Expected ${Number(expected)} registrations; found ${matches.length}`);
    if (expected) {
      const owner = matches[0];
      const descriptions = { ru: 'Навигация по коду: статистика, состояние и режимы', en: 'Code navigation: statistics, health and modes' };
      if (owner.name !== 'nav-lens' || owner.source !== 'extension' || !Object.values(descriptions).includes(owner.description) ||
          (options.env?.NAV_LENS_LANG && owner.description !== descriptions[options.env.NAV_LENS_LANG])) throw Error('Unrecognized /nav-lens owner');
      if (actions.length) {
        const { model } = await command('get_state');
        if (model?.provider !== 'nav-lens-rig' || model.id !== 'commands' || model.baseUrl !== 'http://127.0.0.1:1/v1') {
          throw Error('Slash-command test requires the isolated offline profile');
        }
      }
      for (const action of actions) await command('prompt', { message: `/nav-lens ${action}` });
      await command('get_state');
      if (notices.length !== actions.length) throw Error(`Expected one notice per command; found ${notices.length}`);
    }
    child.stdin.end();
    if ((await closed)[0] !== 0) throw Error('OMP shutdown failed');
    return { registrations: matches.length, notices };
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
    await closed;
  }
}

export async function isolated(root) {
  const { PATH, SystemRoot, ComSpec, WINDIR, PATHEXT } = process.env;
  // Bound upward project discovery even if TEMP lives below a user's .omp/.
  await mkdir(join(root, '.omp'), { recursive: true });
  await writeFile(join(root, '.omp', 'config.yml'), '{}', { flag: 'wx' });
  const home = join(root, 'home');
  const agent = join(home, '.omp', 'agent');
  await mkdir(agent, { recursive: true });
  const env = { PATH, SystemRoot, ComSpec, WINDIR, PATHEXT, HOME: home, USERPROFILE: home,
    APPDATA: join(root, 'roaming'), LOCALAPPDATA: join(root, 'local'), TEMP: root, TMP: root, TMPDIR: root,
    NAV_LENS_LANG: 'ru', OTEL_SDK_DISABLED: 'true', npm_config_offline: 'true', HTTP_PROXY: 'http://127.0.0.1:1',
    HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1' };
  const options = { env, cwd: root, windowsHide: true };
  const cli = (...args) => {
    const result = spawnSync(binary, args, { ...options, encoding: 'utf8', timeout: 30000 });
    if (result.error) throw result.error;
    if (result.status !== 0) throw Error(`OMP ${args[0]} ${args[1]} exited ${result.status}`);
    return result.stdout.trim();
  };
  if (resolve(cli('config', 'path')) !== agent) throw Error('Unexpected agent root');
  await writeFile(join(agent, 'config.yml'), JSON.stringify({ models: { offline: true }, mcp: { shared: false }, lsp: { shared: false } }));
  // OMP requires a selected model even when no generation is permitted by this test.
  await writeFile(join(agent, 'models.yml'), JSON.stringify({ providers: {
    'nav-lens-rig': { api: 'openai-completions', type: 'localai', auth: 'none', baseUrl: 'http://127.0.0.1:1/v1',
      models: [{ id: 'commands', reasoning: false, contextWindow: 128000, maxTokens: 4096 }] },
  } }));
  return { home, options, cli };
}
