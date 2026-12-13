import { FAMILIES } from './metrics.js';

const help = `/nav-lens — текущая сессия и решение за неделю
/nav-lens today | week | report — сегодня, неделя или весь период (UTC)
/nav-lens health | doctor — состояние мониторинга
/nav-lens export — обезличенный отчёт в JSON
/nav-lens observe — только измерения
/nav-lens assist — сворачивать точные дубли grep до смены сессии
Только основной агент; история не меняется. Подсказок модели нет.
/nav-lens off — остановить сбор
/nav-lens reset — сбросить счётчики сессии, не удаляя отчёты`;

const errors = {
  INVALID: 'некорректные данные', BUSY: 'хранилище занято', LIMIT: 'достигнут лимит',
  STORAGE: 'сбой хранилища', REPORT: 'сбой отчёта', HANDLER: 'сбой обработчика',
  VERSION: 'версия OMP неизвестна', INCOMPATIBLE: 'assist недоступен', QUEUE: 'очередь переполнена',
};

function scope(action, report) {
  if (action === 'help') return 'справка';
  if (action === 'status') return 'текущая сессия';
  if (action === 'health') return 'диагностика';
  if (action === 'export') return 'экспорт';
  const period = action === 'today' ? 'сегодня' : action === 'week' ? 'неделя' : 'весь сохранённый период';
  if (!report) return `${period} (UTC)`;
  const { from, to } = report;
  return `${period} (UTC): ${from === to ? to : `${from} — ${to}`}`;
}

function navigation(lines, m) {
  lines.push(
    `Вызовы: ${m.calls ?? 0} · успешные: ${(m.calls ?? 0) - (m.errors ?? 0)} · ошибки: ${m.errors ?? 0} · текст прямых ответов: ${m.bytes ?? 0} Б`,
    `read: ${m.read ?? 0} · grep: ${m.grep ?? 0} · glob: ${m.glob ?? 0}`,
    `LSP: ${m.lsp ?? 0} · навигация: ${m.lspNav ?? 0} · ошибки LSP: ${m.lspErrors ?? 0}`,
    `CodeGraph: ${m.codegraph ?? 0} · ast_grep: ${m.ast ?? 0} · вложенные: ${m.nested ?? 0}`,
    `Шумный grep: ${m.noisy ?? 0} · крупные чтения: ${m.large ?? 0} · подсказки: ${m.hints ?? 0}`,
  );
}

function advice(m) {
  if (m.lspUnavailable || m.lspErrors) return 'Проверьте сервер языка: действие status в LSP.';
  if (m.lspEmpty) return 'Уточните имя символа и номер строки для LSP.';
  if (m.noisy && m.lspAvailable) return 'Для поиска ссылок на символ попробуйте lsp references.';
  if (m.noisy) return 'Ограничьте grep каталогом или типом файлов.';
  if (m.large) return 'Читайте нужные строки через read с диапазоном :A-B.';
}

function summary(lines, report, error) {
  const { sessions, relevant, totals: m, byRole, byMode, byFamily } = report;
  if (!sessions) {
    if (!error) lines.push('Нет данных за этот период.');
    return;
  }
  lines.push(`Сессии: ${sessions} · основные с кодом: ${relevant} · действий с кодом: ${m.code ?? 0}`);
  navigation(lines, m);
  lines.push(
    `bash: ${m.bash ?? 0} · команды внутри bash: ${m.mounted ?? 0} · eval: ${m.eval ?? 0} · прочие: ${m.other ?? 0}`,
    `LSP: пустых ответов: ${m.lspEmpty ?? 0} · сервер недоступен: ${m.lspUnavailable ?? 0}`,
    `Повторы read: ${m.repeatRead ?? 0} · grep: ${m.repeatGrep ?? 0} · тот же текст: ${m.repeatResults ?? 0}`,
    `Точные дубли grep: ${m.candidates ?? 0} · можно свернуть: ${m.possibleBytes ?? 0} Б`,
    `Свёрток: ${m.folds ?? 0} · свёрнуто: ${m.savedBytes ?? 0} Б`,
    `Вызовы по агентам — основной: ${byRole.main?.calls ?? 0} · субагенты: ${byRole.sub?.calls ?? 0}`,
    `По режимам — observe: ${byMode.observe?.calls ?? 0} · assist: ${byMode.assist?.calls ?? 0}`,
  );
  const families = [];
  for (const name of FAMILIES) {
    const calls = byFamily[name]?.calls;
    if (calls) families.push(`${name === 'other' ? 'прочие' : name}: ${calls}`);
  }
  if (families.length) lines.push(`По семействам — ${families.join(' · ')}`);
  const tip = !error && advice(m);
  if (tip) lines.push(`Совет: ${tip}`);
}

function utc(iso) {
  return iso ? `${iso.slice(0, 19).replace('T', ' ')} UTC` : 'нет данных';
}

function health(lines, { version, lastCheck, totals: m, report, error }) {
  lines.push(`OMP ${version} · проверка: ${lastCheck ? utc(lastCheck) : 'не проводилась'}`);
  if (error === 'STORAGE') lines.push('Проверьте доступ на запись в ~/.omp-nav-lens.');
  if (report) lines.push(`База: ${report.bytesOnDisk} Б · обновлено: ${utc(report.updated)}`);
  lines.push(m.hooks
    ? `Обработчики сессии: ${m.hooks} · в среднем: ${Math.round((m.hookUs ?? 0) / m.hooks)} мкс · >5 мс: ${m.slowHooks ?? 0}`
    : 'Обработчики сессии: нет замеров');
}

export function render(action, state) {
  const { mode, disabled, report, decision, totals, snapshot, error } = state;
  const lines = [`Nav Lens · ${mode} · ${scope(action, report)}`];
  if (disabled) {
    lines.push('Мониторинг: выключен (NAV_LENS_DISABLED=1)');
    if (action === 'health') lines.push('Версия OMP не проверялась. Нет замеров и решения.');
  } else if (mode === 'off') lines.push('Мониторинг: выключен · новые события сессии не учитываются');
  else if (action === 'health' && !error) lines.push('Мониторинг: работает');
  if (error) lines.push(`Мониторинг: ошибка ${error} — ${errors[error]}`);
  if (action === 'help') lines.push(help);
  else if (!disabled && action === 'export') {
    lines.push(state.exported ? 'Обезличенный отчёт сохранён: ~/.omp-nav-lens/export.json' : 'Отчёт не сохранён.');
  } else if (!disabled) {
    if (report) {
      lines.push(`Решение: ${decision.decision} · оценка за неделю (UTC)`,
        `${decision.regression ? 'Регрессия' : 'Причина'}: ${decision.reason}`);
      if (action === 'status' || action === 'health') {
        lines.push(`За неделю: основных сессий с кодом: ${report.relevant} · дублей: ${report.totals.candidates ?? 0} · сокращение: ${report.totals.savedBytes ?? 0} Б`);
      }
    } else lines.push(`Решение: ${decision.decision} · оценка за неделю недоступна`);
    if (action === 'health') health(lines, state);
    else if (action === 'status') {
      navigation(lines, totals);
      lines.push(snapshot
        ? `Последний контекст — дубли: ${snapshot.duplicates} · ${snapshot.folded ? 'свёрнуто' : 'можно свернуть'}: ${snapshot.bytes} Б`
        : 'Последний контекст: нет замера');
    } else if (report) summary(lines, report, error);
    else lines.push('Отчёт недоступен.');
  }
  return lines.join('\n');
}
