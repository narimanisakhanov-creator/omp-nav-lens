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
    toolInfo: () => pi.getAllTools(),
  });
  pi.on('session_start', (_, ctx) => { app.start(ctx); });
  for (const name of ['session_switch', 'session_branch', 'session_tree']) {
    pi.on(name, (_, ctx) => { app.start(ctx); });
  }
  pi.on('session_clear', () => app.reset(false));
  pi.on('session_compact', () => app.compact());
  pi.on('agent_start', (_, ctx) => { app.begin(ctx); });
  pi.on('tool_call', (event, ctx) => { app.call(event, ctx); });
  pi.on('message_end', ({ message }, ctx) => { if (message.role === 'assistant') app.message(message, ctx); });
  pi.on('tool_result', (event, ctx) => { app.result(event, ctx); });
  pi.on('context', (event, ctx) => app.context(event.messages, ctx));
  pi.on('agent_end', (event, ctx) => { app.end(event, ctx); });
  pi.on('session_shutdown', () => app.close());
  const { NAV_LENS_LANG, LC_ALL, LC_MESSAGES, LANG } = process.env;
  const locale = NAV_LENS_LANG || LC_ALL || LC_MESSAGES || LANG || Intl.DateTimeFormat().resolvedOptions().locale;
  let language = /^ru(?:$|[-_.])/i.test(locale) ? 'ru' : 'en';
  pi.registerCommand('nav-lens', {
    description: language === 'ru' ? 'Навигация по коду: статистика, состояние и режимы' : 'Code navigation: statistics, health and modes',
    handler: async (args, ctx) => {
      let action = args.trim() || 'status';
      if (action === 'en' || action === 'ru') {
        language = action;
        action = 'status';
      }
      try {
        const state = await app.command(action, ctx, language);
        ctx.ui.notify(render(state.action, state), state.error ? 'warning' : 'info');
      } catch {
        app.fault('HANDLER');
        ctx.ui.notify(language === 'ru' ? 'Nav Lens · сбой команды, оптимизация выключена'
          : 'Nav Lens · command failed, optimization disabled', 'warning');
      }
    },
  });
}
