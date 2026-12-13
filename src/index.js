import { homedir } from 'node:os';
import { join } from 'node:path';
import { controller } from './controller.js';
import { hostVersion } from './health.js';
import { render } from './ui.js';

/** @param {import('@oh-my-pi/pi-coding-agent').ExtensionAPI} pi */
export default function navLens(pi) {
  const retention = Number(process.env.NAV_LENS_RETENTION_DAYS ?? 30);
  const app = controller({
    dir: join(homedir(), '.omp-nav-lens'), host: hostVersion,
    retention: Number.isInteger(retention) && retention >= 1 && retention <= 365 ? retention : 30,
    disabled: process.env.NAV_LENS_DISABLED === '1', activeTools: () => pi.getActiveTools(),
  });
  pi.on('session_start', (_, ctx) => { app.start(ctx); });
  for (const name of ['session_switch', 'session_branch', 'session_tree']) {
    pi.on(name, (_, ctx) => { app.start(ctx); });
  }
  pi.on('session_clear', () => app.reset(false));
  pi.on('session_compact', () => app.compact());
  pi.on('message_end', ({ message }, ctx) => { if (message.role === 'assistant') app.message(message, ctx); });
  pi.on('tool_result', (event, ctx) => { app.result(event, ctx); });
  pi.on('context', (event, ctx) => app.context(event.messages, ctx));
  pi.on('agent_end', () => { app.flush(); });
  pi.on('session_shutdown', () => app.close());
  pi.registerCommand('nav-lens', {
    description: 'Навигация по коду: статистика, состояние и режимы',
    handler: async (args, ctx) => {
      const action = args.trim() || 'status';
      try {
        const state = await app.command(action, ctx);
        ctx.ui.notify(render(state.action, state), state.error ? 'warning' : 'info');
      } catch {
        app.fault('HANDLER');
        ctx.ui.notify('Nav Lens · сбой команды, оптимизация выключена', 'warning');
      }
    },
  });
}
