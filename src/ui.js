import { FAMILIES, REPEATS, REASONS, LANGUAGES, OPERATIONS } from './metrics.js';
import { STRATEGIES, OUTCOMES } from './vocabulary.js';

const ru = {
  language: 'ru', identical: 'Тот же текст', unclassified: 'без разбора',
  effective: 'Действует', requested: 'запрошен', task: 'Текущая задача · основной агент',
  controls: `/nav-lens adaptive — на одну задачу основного агента (OMP 19.8.8/19.8.9, openai-completions)
По умолчанию observe, без автоматического повышения. Выход: /nav-lens observe или /nav-lens off.`,
  limits: `Подсказки: до 240 Б, 1 на запрос, 4 на задачу. Одна на цель и причину до новых данных.
Порог: разные выгодные пары grep, полные замеры затрат для делегирования, иначе сигналы одной цели.
Окно: 120 с / 16 исходов. После паузы: ≥60 с и 3 новых замера.`,
  stop: `Пауза: 2 повтора подряд либо на ≥3 парах больше ошибок, пустых ответов или действий,
рост объёма или токенов >10% либо задержки p95 >25% и >5 мс.`,
  names: { grep: 'grep', read: 'read', retry: 'повтор', lsp: 'LSP', overlap: 'пересечение работ', route: 'делегирование' },
  states: { measure: 'измерение', active: 'активна', paused: 'пауза' },
  causes: {
    waiting: 'ожидание задачи', default: 'по умолчанию', consent: 'явное согласие до конца задачи',
    unsupported: 'нужны OMP 19.8.8/19.8.9 и openai-completions', taskEnded: 'задача завершена',
    reset: 'сброс', compact: 'контекст сжат', changed: 'условия изменились', disabled: 'отключено',
    insufficient: 'мало данных', ready: 'порог достигнут', budget: 'лимит подсказок', cooldown: 'ждём новых замеров',
    errors: 'больше ошибок или пустых ответов', latency: 'выросла задержка', cost: 'выросли затраты',
    repeated: 'проблема повторяется', safety: 'условия защиты', fault: 'сбой, включите заново после исправления',
  },
  columns: 'Замеры/кандидаты/действия/отказы · улучшение/повтор/неизвестно · подсказки', pauses: 'пауз',
  period: 'За период · все режимы · стратегии основного агента', legacy: 'Старые записи без замеров adaptive.',
  outcomes: { success: 'успех', empty: 'пусто', failure: 'ошибка', partial: 'частично', cancelled: 'отмена',
    timeout: 'тайм-аут', unknown: 'неизвестно' },
  direct: 'Прямые результаты', main: 'основной', unflagged: 'без отметки ошибки',
  children: 'Дети с замером токенов', partial: 'неполный охват', incomplete: 'неполных запусков', wait: 'ожидание',
  usage: 'Измерено', tokens: 'токенов', replies: 'ответов', projection: 'контекст',
  gross: 'убрано до маркеров', markers: 'маркеры', measured: 'Только замеры, не счёт за использование. — нет замера.',
  mainErrors: 'Основной агент · ошибок LSP', of: 'из', reasons: 'Причины', files: 'По файлам', actions: 'По действиям',
  checkProject: 'Проверьте маркер проекта и сервер для конкретного файла. Общий status не проверяет файл.',
  checkLine: 'Сверьте строку с текущим файлом через read и укажите точный символ.',
  checkIndex: 'Проверьте lsp status. Повторяйте чтение только при подтверждённой индексации.',
  isolate: 'Для диагностики запускайте по одной команде LSP: общий вывод не определяет причину.',
  help: `/nav-lens — текущая сессия и решение за неделю
/nav-lens ru | en — язык сообщений в этом экземпляре OMP
/nav-lens today | week | report — сегодня, неделя или весь период (UTC)
/nav-lens health | doctor — состояние мониторинга
/nav-lens export — обезличенный отчёт в JSON
/nav-lens observe — только измерения
/nav-lens assist — сворачивать точные дубли grep до смены сессии
  Только основной агент; история не меняется. Подсказок модели нет.
В adaptive возможны свёртки и разовая подсказка к следующему шагу.
Инструменты не блокируются, история не меняется.
/nav-lens off — остановить сбор
/nav-lens reset — сбросить счётчики сессии, не удаляя отчёты`,
  errors: {
    INVALID: 'некорректные данные', BUSY: 'хранилище занято', LIMIT: 'достигнут лимит',
    STORAGE: 'сбой хранилища', REPORT: 'сбой отчёта', HANDLER: 'сбой обработчика',
    VERSION: 'версия OMP неизвестна', INCOMPATIBLE: 'assist недоступен', QUEUE: 'очередь переполнена',
  },
  scope: { help: 'справка', status: 'текущая сессия', health: 'диагностика', export: 'экспорт',
    today: 'сегодня', week: 'неделя', report: 'весь сохранённый период' },
  calls: 'Вызовы', success: 'успешные', errorsLabel: 'ошибки', text: 'текст прямых ответов', unit: 'Б',
  nav: 'навигация', lspErrors: 'ошибки LSP', nested: 'вложенные', noisy: 'Шумный grep', large: 'крупные чтения', hints: 'подсказки',
  checkServer: 'Проверьте сервер языка: действие status в LSP.', checkSymbol: 'Уточните имя символа и номер строки для LSP.',
  references: 'Для поиска ссылок на символ попробуйте lsp references.', narrow: 'Ограничьте grep каталогом или типом файлов.',
  range: 'Читайте нужные строки через read с диапазоном :A-B.', tip: 'Совет', empty: 'Нет данных за этот период.',
  sessions: 'Сессии', relevant: 'основные с кодом', code: 'действий с кодом', mounted: 'команды внутри bash', other: 'прочие',
  lspEmpty: 'пустых ответов', unavailable: 'сервер недоступен', repeat: 'Повторы read', same: 'тот же текст',
  exact: 'Точные дубли grep', potential: 'можно свернуть', folds: 'Свёрток', folded: 'свёрнуто',
  agents: 'Вызовы по агентам — основной', sub: 'субагенты', modes: 'По режимам', families: 'По семействам',
  missing: 'нет данных', check: 'проверка', unchecked: 'не проводилась', access: 'Проверьте доступ на запись в ~/.omp-nav-lens.',
  database: 'База', updated: 'обновлено', hooks: 'Обработчики сессии', mean: 'в среднем', us: 'мкс', ms: 'мс', noHooks: 'нет замеров',
  monitoring: 'Мониторинг', disabled: 'выключен', noCheck: 'Версия OMP не проверялась. Нет замеров и решения.',
  paused: 'новые события сессии не учитываются', active: 'работает', error: 'ошибка',
  exported: 'Обезличенный отчёт сохранён', notSaved: 'Отчёт не сохранён.', decision: 'Решение',
  weekly: 'оценка за неделю', regression: 'Регрессия', reason: 'Причина', weekMain: 'За неделю: основных сессий с кодом',
  duplicates: 'дублей', reduction: 'сокращение', noDecision: 'оценка за неделю недоступна',
  last: 'Последний контекст', hits: 'дубли', noSnapshot: 'нет замера', noReport: 'Отчёт недоступен.',
};

const en = {
  language: 'en', identical: 'Identical text', unclassified: 'no breakdown',
  effective: 'Effective', requested: 'requested', task: 'Current task · main agent',
  controls: `/nav-lens adaptive — for one main-agent task (OMP 19.8.8/19.8.9, openai-completions)
Default: observe, no automatic promotion. Exit: /nav-lens observe or /nav-lens off.`,
  limits: `Hints: up to 240 B, 1 per request, 4 per task. Once per target and reason until new evidence.
Threshold: distinct net-positive grep pairs, complete routing costs, otherwise signals for one target.
Window: 120 s / 16 outcomes. Resume after ≥60 s and 3 new samples.`,
  stop: `Pause on 2 consecutive repeats or, over ≥3 pairs, more errors, empty results or actions,
volume or tokens up >10%, or p95 latency up >25% and >5 ms.`,
  names: { grep: 'grep', read: 'read', retry: 'retry', lsp: 'LSP', overlap: 'work overlap', route: 'routing' },
  states: { measure: 'measuring', active: 'active', paused: 'paused' },
  causes: {
    waiting: 'waiting for a task', default: 'default mode', consent: 'explicit consent until task end',
    unsupported: 'requires OMP 19.8.8/19.8.9 and openai-completions', taskEnded: 'task ended',
    reset: 'reset', compact: 'context compacted', changed: 'conditions changed', disabled: 'disabled',
    insufficient: 'too few samples', ready: 'threshold met', budget: 'hint limit', cooldown: 'waiting for new samples',
    errors: 'more errors or empty results', latency: 'higher latency', cost: 'higher cost',
    repeated: 'problem repeated', safety: 'safety check', fault: 'fault; enable again after fixing it',
  },
  columns: 'Samples/candidates/actions/guards · improved/repeated/unknown · hints', pauses: 'pauses',
  period: 'Period · all modes · main-agent strategies', legacy: 'Older records have no measurements for adaptive.',
  outcomes: { success: 'success', empty: 'empty', failure: 'failure', partial: 'partial', cancelled: 'cancelled',
    timeout: 'timeout', unknown: 'unknown' },
  direct: 'Direct results', main: 'main', unflagged: 'not flagged as errors',
  children: 'Children with token counts', partial: 'partial coverage', incomplete: 'incomplete runs', wait: 'wait',
  usage: 'Measured', tokens: 'tokens', replies: 'replies', projection: 'context',
  gross: 'removed before markers', markers: 'markers', measured: 'Measurements only, not billing. — not measured.',
  mainErrors: 'Main agent · LSP errors', of: 'of', reasons: 'Reasons', files: 'By file type', actions: 'By action',
  checkProject: 'Check the project marker and language server for the specific file. General status does not check the file.',
  checkLine: 'Use read to verify the line in the current file and specify the exact symbol.',
  checkIndex: 'Check lsp status. Retry the lookup only if indexing is confirmed.',
  isolate: 'Run one LSP command at a time to diagnose failures. Combined output does not identify the cause.',
  help: `/nav-lens — current session and weekly decision
/nav-lens ru | en — switch message language in this OMP instance
/nav-lens today | week | report — today, this week or all retained data (UTC)
/nav-lens health | doctor — monitoring health
/nav-lens export — save an aggregate JSON report
/nav-lens observe — measure only
/nav-lens assist — fold exact grep duplicates until the session changes
  Main agent only; history stays intact. No model hints.
Adaptive can fold duplicates and add a one-time hint for the next step.
Tools are not blocked and history stays intact.
/nav-lens off — pause collection
/nav-lens reset — clear live counters without deleting reports`,
  errors: {
    INVALID: 'invalid data', BUSY: 'storage busy', LIMIT: 'limit reached', STORAGE: 'storage failure',
    REPORT: 'report failed', HANDLER: 'handler failed', VERSION: 'unknown OMP version',
    INCOMPATIBLE: 'assist unavailable', QUEUE: 'queue full',
  },
  scope: { help: 'help', status: 'current session', health: 'health', export: 'export',
    today: 'today', week: 'this week', report: 'all retained data' },
  calls: 'Calls', success: 'successful', errorsLabel: 'errors', text: 'direct response text', unit: 'B',
  nav: 'navigation', lspErrors: 'LSP errors', nested: 'nested', noisy: 'Noisy grep', large: 'large reads', hints: 'hints',
  checkServer: 'Check the language server with the LSP status action.', checkSymbol: 'Check the symbol name and line number for LSP.',
  references: 'Try lsp references to find symbol references.', narrow: 'Limit grep to a directory or file type.',
  range: 'Read just the lines you need with read and a :A-B range.', tip: 'Tip', empty: 'No data for this period.',
  sessions: 'Sessions', relevant: 'main sessions with code', code: 'code operations', mounted: 'commands inside bash', other: 'other',
  lspEmpty: 'empty results', unavailable: 'server unavailable', repeat: 'Repeated read', same: 'identical text',
  exact: 'Exact grep duplicates', potential: 'could fold', folds: 'Folds', folded: 'folded',
  agents: 'Calls by agent — main', sub: 'subagents', modes: 'By mode', families: 'By family',
  missing: 'no data', check: 'checked', unchecked: 'not yet', access: 'Check write access to ~/.omp-nav-lens.',
  database: 'Database', updated: 'updated', hooks: 'Session hooks', mean: 'mean', us: 'µs', ms: 'ms', noHooks: 'no samples',
  monitoring: 'Monitoring', disabled: 'off', noCheck: 'OMP version not checked. No measurements or decision.',
  paused: 'new session events are not counted', active: 'active', error: 'error',
  exported: 'Aggregate report saved', notSaved: 'Report not saved.', decision: 'Decision',
  weekly: 'weekly assessment', regression: 'Regression', reason: 'Reason', weekMain: 'This week: main sessions with code',
  duplicates: 'duplicates', reduction: 'reduction', noDecision: 'weekly assessment unavailable',
  last: 'Last context', hits: 'duplicates', noSnapshot: 'not measured', noReport: 'Report unavailable.',
};

function scope(action, report, t) {
  const name = t.scope[action];
  if (!['today', 'week', 'report'].includes(action)) return name;
  if (!report) return `${name} (UTC)`;
  const { from, to } = report;
  return `${name} (UTC): ${from === to ? to : `${from} — ${to}`}`;
}

function navigation(lines, m, t, adaptive) {
  lines.push(
    `${t.calls}: ${m.calls ?? 0} · ${adaptive ? t.unflagged : t.success}: ${(m.calls ?? 0) - (m.errors ?? 0)} · ${t.errorsLabel}: ${m.errors ?? 0} · ${t.text}: ${m.bytes ?? 0} ${t.unit}`,
    `read: ${m.read ?? 0} · grep: ${m.grep ?? 0} · glob: ${m.glob ?? 0}`,
    `LSP: ${m.lsp ?? 0} · ${t.nav}: ${m.lspNav ?? 0} · ${t.lspErrors}: ${m.lspErrors ?? 0}`,
    `CodeGraph: ${m.codegraph ?? 0} · ast_grep: ${m.ast ?? 0} · ${t.nested}: ${m.nested ?? 0}`,
    `${t.noisy}: ${m.noisy ?? 0} · ${t.large}: ${m.large ?? 0} · ${t.hints}: ${m.hints ?? 0}`,
  );
}

function breakdown(lines, title, labels, m, total, t) {
  if (!total) return;
  const parts = [];
  let rest = total;
  for (const [key, label] of Object.entries(labels)) {
    if (!m[key]) continue;
    parts.push(`${label[t.language]}: ${m[key]}`);
    rest -= m[key];
  }
  if (rest > 0) parts.push(`${t.unclassified}: ${rest}`);
  lines.push(`${title} — ${parts.join(' · ')}`);
}

function advice(m, t) {
  if (m.lspFailUnavailable || m.lspUnavailable) return t.checkProject;
  if (m.lspFailSymbol) return t.checkLine;
  if (m.lspFailTimeout) return t.checkIndex;
  if (m.lspFailUnknown) return t.isolate;
  if (m.lspErrors) return t.checkServer;
  if (m.lspEmpty) return t.checkSymbol;
  if (m.noisy) return m.lspAvailable ? t.references : t.narrow;
  if (m.large) return t.range;
}

function strategyCounts(m, prefix, t) {
  const value = key => m[prefix + key] ?? '—';
  return `${value('samples')}/${value('candidates')}/${value('actions')}/${value('guards')} · ` +
    `${value('improved')}/${value('repeated')}/${value('unknown')} · ${value('hintBytes')} ${t.unit}`;
}

function currentTask(lines, { strategies }, t) {
  lines.push(t.task, t.columns);
  for (const key of STRATEGIES) {
    const s = strategies?.[key];
    const label = `${t.names[key]} ≥${key === 'route' ? 3 : 2}`;
    if (!s) {
      lines.push(`${label} · ${t.states.measure}: ${t.causes.insufficient}`);
      continue;
    }
    let row = `${label} · ${t.states[s.state] ?? '—'}: ${t.causes[s.reason] ?? '—'} · ${strategyCounts(s, '', t)}`;
    if (s.p50 != null || s.p95 != null) row += ` · p50/p95: ${s.p50 ?? '—'}/${s.p95 ?? '—'} ${t.ms}`;
    lines.push(row);
  }
  lines.push(t.limits, t.stop);
}

function resultCount(m) {
  let count;
  for (const outcome of OUTCOMES) {
    const n = m?.[`outcome_${outcome}`];
    if (n != null) count = (count ?? 0) + n;
  }
  return count ?? '—';
}

function periodDetails(lines, adaptive, t) {
  if (!adaptive) {
    lines.push(t.legacy);
    return;
  }
  const { totals: m, byRole, byMode } = adaptive;
  lines.push(t.period, t.legacy);
  let samples = false;
  for (const key of STRATEGIES) {
    const prefix = `${key}_`;
    if (!['samples', 'candidates', 'actions', 'guards', 'improved', 'repeated', 'unknown', 'hintBytes', 'paused']
      .some(metric => m[prefix + metric] > 0)) continue;
    if (!samples) lines.push(t.columns);
    samples = true;
    let row = `${t.names[key]} · ${strategyCounts(m, prefix, t)}`;
    if (m[prefix + 'paused'] != null) row += ` · ${t.pauses}: ${m[prefix + 'paused']}`;
    lines.push(row);
  }
  if (!samples) lines.push(t.noHooks);
  if (m.grep_grossBytes != null || m.grep_markerBytes != null) {
    lines.push(`grep · ${t.gross}: ${m.grep_grossBytes ?? '—'} ${t.unit} · ${t.markers}: ${m.grep_markerBytes ?? '—'} ${t.unit}`);
  }
  const results = [];
  for (const outcome of OUTCOMES) {
    const n = m[`outcome_${outcome}`];
    if (n != null) results.push(`${t.outcomes[outcome]}: ${n}`);
  }
  if (results.length) {
    lines.push(`${t.direct} · ${t.main}: ${resultCount(byRole.main)} · ${t.sub}: ${resultCount(byRole.sub)} · ` +
      `observe: ${resultCount(byMode.observe)} · assist: ${resultCount(byMode.assist)} · adaptive: ${resultCount(byMode.adaptive)}`,
      results.join(' · '));
  }
  if (m.timed && m.elapsedMs != null) lines.push(`${t.direct}: ${m.timed} · ${t.mean}: ${Math.round(m.elapsedMs / m.timed)} ${t.ms}`);
  if (m.children || m.incomplete) {
    const partial = m.incomplete || m.childKnown !== m.children;
    const tokens = m.childKnown ? m.childTokens : undefined;
    lines.push(`${t.children}${partial ? ` (${t.partial})` : ''}: ${m.childKnown ?? '—'}/${m.children ?? '—'} · ` +
      `${tokens ?? '—'} ${t.tokens} · ${t.wait}: ${m.waitMs ?? '—'} ${t.ms}`);
    if (m.incomplete) lines.push(`${t.incomplete}: ${m.incomplete}`);
  }
  if (m.usageKnown) lines.push(`${t.usage}: ${m.usageTokens ?? '—'} ${t.tokens} · ${t.replies}: ${m.usageKnown}`);
  if (m.projectionBytes != null) lines.push(`${t.projection}: ${m.projectionBytes} ${t.unit}`);
  lines.push(t.measured);
}

function summary(lines, report, error, t) {
  const { sessions, relevant, totals: m, byRole, byMode, byFamily } = report;
  if (!sessions) {
    if (!error) lines.push(t.empty);
    return;
  }
  lines.push(`${t.sessions}: ${sessions} · ${t.relevant}: ${relevant} · ${t.code}: ${m.code ?? 0}`);
  navigation(lines, m, t, report.adaptive);
  lines.push(
    `bash: ${m.bash ?? 0} · ${t.mounted}: ${m.mounted ?? 0} · eval: ${m.eval ?? 0} · ${t.other}: ${m.other ?? 0}`,
    `LSP: ${t.lspEmpty}: ${m.lspEmpty ?? 0} · ${t.unavailable}: ${m.lspUnavailable ?? 0}`,
    `${t.repeat}: ${m.repeatRead ?? 0} · grep: ${m.repeatGrep ?? 0} · ${t.same}: ${m.repeatResults ?? 0}`,
    `${t.exact}: ${m.candidates ?? 0} · ${t.potential}: ${m.possibleBytes ?? 0} ${t.unit}`,
    `${t.folds}: ${m.folds ?? 0} · ${t.folded}: ${m.savedBytes ?? 0} ${t.unit}`,
    `${t.agents}: ${byRole.main?.calls ?? 0} · ${t.sub}: ${byRole.sub?.calls ?? 0}`,
    `${t.modes} — observe: ${byMode.observe?.calls ?? 0} · assist: ${byMode.assist?.calls ?? 0}` +
      (byMode.adaptive ? ` · adaptive: ${byMode.adaptive.calls ?? '—'}` : ''),
  );
  breakdown(lines, t.identical, REPEATS, m, m.repeatResults, t);
  const primary = byRole.main;
  if (primary?.lsp) {
    lines.push(`${t.mainErrors}: ${primary.lspErrors ?? 0} ${t.of} ${primary.lsp}`);
    breakdown(lines, t.reasons, REASONS, primary, primary.lspErrors, t);
    breakdown(lines, t.files, LANGUAGES, primary, primary.lspErrors, t);
    breakdown(lines, t.actions, OPERATIONS, primary, primary.lspErrors, t);
  }
  const families = [];
  for (const name of FAMILIES) {
    const calls = byFamily[name]?.calls;
    if (calls) families.push(`${name === 'other' ? t.other : name}: ${calls}`);
  }
  if (families.length) lines.push(`${t.families} — ${families.join(' · ')}`);
  const tip = !error && advice(m, t);
  if (tip) lines.push(`${t.tip}: ${tip}`);
  periodDetails(lines, report.adaptive, t);
}

function utc(iso, t) {
  return iso ? `${iso.slice(0, 19).replace('T', ' ')} UTC` : t.missing;
}

function health(lines, { version, lastCheck, totals: m, report, error }, t) {
  lines.push(`OMP ${version} · ${t.check}: ${lastCheck ? utc(lastCheck, t) : t.unchecked}`);
  if (error === 'STORAGE') lines.push(t.access);
  if (report) lines.push(`${t.database}: ${report.bytesOnDisk} ${t.unit} · ${t.updated}: ${utc(report.updated, t)}`);
  lines.push(m.hooks
    ? `${t.hooks}: ${m.hooks} · ${t.mean}: ${Math.round((m.hookUs ?? 0) / m.hooks)} ${t.us} · >5 ${t.ms}: ${m.slowHooks ?? 0}`
    : `${t.hooks}: ${t.noHooks}`);
}

export function render(action, state) {
  if (action === 'doctor') action = 'health';
  const { mode, requestedMode, adaptive, disabled, report, decision, totals, snapshot, error } = state;
  const t = state.language === 'en' ? en : ru;
  const lines = [`Nav Lens · ${mode} · ${scope(action, report, t)}`];
  if (disabled) {
    lines.push(`${t.monitoring}: ${t.disabled} (NAV_LENS_DISABLED=1)`);
    if (action === 'health') lines.push(t.noCheck);
  } else if (mode === 'off') lines.push(`${t.monitoring}: ${t.disabled} · ${t.paused}`);
  else if (action === 'health' && !error) lines.push(`${t.monitoring}: ${t.active}`);
  if (error) {
    const message = error === 'INCOMPATIBLE' && requestedMode === 'adaptive' ? t.causes.unsupported : t.errors[error];
    lines.push(`${t.monitoring}: ${t.error} ${error} — ${message}`);
  }
  if (action !== 'export' && adaptive) {
    lines.push(`${t.effective}: ${mode} · ${t.requested}: ${requestedMode ?? '—'} · ${t.causes[adaptive.reason] ?? '—'}`);
  }
  if (action === 'help') lines.push(t.help);
  else if (!disabled && action === 'export') {
    lines.push(state.exported ? `${t.exported}: ~/.omp-nav-lens/export.json` : t.notSaved);
  } else if (!disabled) {
    if (report) {
      lines.push(`${t.decision}: ${decision.decision} · ${t.weekly} (UTC)`,
        `${decision.regression ? t.regression : t.reason}: ${decision.reason}`);
      if (action === 'status' || action === 'health') {
        lines.push(`${t.weekMain}: ${report.relevant} · ${t.duplicates}: ${report.totals.candidates ?? 0} · ${t.reduction}: ${report.totals.savedBytes ?? 0} ${t.unit}`);
      }
    } else lines.push(`${t.decision}: ${decision.decision} · ${t.noDecision}`);
    if (action === 'health') health(lines, state, t);
    else if (action === 'status') {
      navigation(lines, totals, t, adaptive);
      lines.push(snapshot
        ? `${t.last} — ${t.hits}: ${snapshot.duplicates} · ${snapshot.folded ? t.folded : t.potential}: ${snapshot.bytes} ${t.unit}`
        : `${t.last}: ${t.noSnapshot}`);
    } else if (report) summary(lines, report, error, t);
    else lines.push(t.noReport);
  }
  if (action !== 'export' && (adaptive || action === 'help')) {
    if (adaptive) currentTask(lines, adaptive, t);
    lines.push(t.controls);
  }
  return lines.join('\n');
}
