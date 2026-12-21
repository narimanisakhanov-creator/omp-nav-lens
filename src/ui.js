import { FAMILIES, REPEATS, REASONS, LANGUAGES, OPERATIONS } from './metrics.js';

const ru = {
  language: 'ru', identical: 'Тот же текст', unclassified: 'без разбора',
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

function navigation(lines, m, t) {
  lines.push(
    `${t.calls}: ${m.calls ?? 0} · ${t.success}: ${(m.calls ?? 0) - (m.errors ?? 0)} · ${t.errorsLabel}: ${m.errors ?? 0} · ${t.text}: ${m.bytes ?? 0} ${t.unit}`,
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

function summary(lines, report, error, t) {
  const { sessions, relevant, totals: m, byRole, byMode, byFamily } = report;
  if (!sessions) {
    if (!error) lines.push(t.empty);
    return;
  }
  lines.push(`${t.sessions}: ${sessions} · ${t.relevant}: ${relevant} · ${t.code}: ${m.code ?? 0}`);
  navigation(lines, m, t);
  lines.push(
    `bash: ${m.bash ?? 0} · ${t.mounted}: ${m.mounted ?? 0} · eval: ${m.eval ?? 0} · ${t.other}: ${m.other ?? 0}`,
    `LSP: ${t.lspEmpty}: ${m.lspEmpty ?? 0} · ${t.unavailable}: ${m.lspUnavailable ?? 0}`,
    `${t.repeat}: ${m.repeatRead ?? 0} · grep: ${m.repeatGrep ?? 0} · ${t.same}: ${m.repeatResults ?? 0}`,
    `${t.exact}: ${m.candidates ?? 0} · ${t.potential}: ${m.possibleBytes ?? 0} ${t.unit}`,
    `${t.folds}: ${m.folds ?? 0} · ${t.folded}: ${m.savedBytes ?? 0} ${t.unit}`,
    `${t.agents}: ${byRole.main?.calls ?? 0} · ${t.sub}: ${byRole.sub?.calls ?? 0}`,
    `${t.modes} — observe: ${byMode.observe?.calls ?? 0} · assist: ${byMode.assist?.calls ?? 0}`,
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
  const { mode, disabled, report, decision, totals, snapshot, error } = state;
  const t = state.language === 'en' ? en : ru;
  const lines = [`Nav Lens · ${mode} · ${scope(action, report, t)}`];
  if (disabled) {
    lines.push(`${t.monitoring}: ${t.disabled} (NAV_LENS_DISABLED=1)`);
    if (action === 'health') lines.push(t.noCheck);
  } else if (mode === 'off') lines.push(`${t.monitoring}: ${t.disabled} · ${t.paused}`);
  else if (action === 'health' && !error) lines.push(`${t.monitoring}: ${t.active}`);
  if (error) lines.push(`${t.monitoring}: ${t.error} ${error} — ${t.errors[error]}`);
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
      navigation(lines, totals, t);
      lines.push(snapshot
        ? `${t.last} — ${t.hits}: ${snapshot.duplicates} · ${snapshot.folded ? t.folded : t.potential}: ${snapshot.bytes} ${t.unit}`
        : `${t.last}: ${t.noSnapshot}`);
    } else if (report) summary(lines, report, error, t);
    else lines.push(t.noReport);
  }
  return lines.join('\n');
}
