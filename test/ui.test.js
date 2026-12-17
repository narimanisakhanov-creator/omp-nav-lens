import assert from 'node:assert/strict';
import test from 'node:test';
import { assess } from '../src/policy.js';
import { render } from '../src/ui.js';

const main = { calls: 8, grep: 6, read: 2, code: 8, large: 2, bytes: 19000 };
const sub = { calls: 3, errors: 1, lsp: 3, lspNav: 2, lspErrors: 1 };
const report = {
  from: '2026-08-03', to: '2026-08-06', sessions: 4, relevant: 2,
  updated: '2026-08-06T14:00:00.000Z', bytesOnDisk: 24064,
  totals: { ...main, ...sub, calls: 11, candidates: 4, possibleBytes: 7000, folds: 2, savedBytes: 1600 },
  byRole: { main, sub }, byMode: { observe: sub, assist: main }, byFamily: { astra: main, sol: sub },
};
const state = {
  mode: 'observe', version: '19.6.0', disabled: false, lastCheck: '2026-08-06T14:05:16.000Z',
  totals: { calls: 6, errors: 1, grep: 2, read: 1, large: 1, lsp: 3, lspNav: 2, lspErrors: 1 },
  report, decision: assess(report),
};

test('статус отделяет сессию от недели, а последний снимок — от суммы по запросам', () => {
  const snapshot = { duplicates: 1, bytes: 800, folded: false };
  const text = render('status', { ...state, snapshot });
  assert.match(text, /^Nav Lens · observe/);
  assert.match(text, /недел[а-я]*.*UTC/i);
  assert.match(text, /сесси[яи]/i);
  assert.match(text, /grep: 2\b/);
  assert.match(text, /успешные: 5 · ошибки: 1/);
  assert.match(text, /За неделю: основных сессий с кодом: 2 · дублей: 4 · сокращение: 1600 Б/);
  assert.match(text, /LSP: 3 · навигация: 2 · ошибки LSP: 1/);
  assert.match(text, /крупные чтения: 1/);
  assert.match(text, /подсказки: 0/);
  assert.match(text, /дубли: 1 · можно свернуть: 800 Б/);
  assert.doesNotMatch(text, /свёрнуто:|Совет:|7000 Б/);

  const folded = render('status', { ...state, mode: 'assist', snapshot: { ...snapshot, folded: true } });
  assert.match(folded, /свёрнуто: 800 Б/);
  assert.doesNotMatch(folded, /можно свернуть:/);
});

test('English distinguishes estimates, measured folds, vetoes and storage failures', () => {
  const en = { ...state, language: 'en', decision: assess(report, 'en') };
  const text = render('week', en);
  assert.match(text, /could fold: 7000 B/);
  assert.match(text, /folded: 1600 B/);
  assert.match(text, /Tip: .*language server/);
  assert.doesNotMatch(text, /[а-яё]|undefined|NaN/iu);
  const failed = render('health', { ...en, error: 'STORAGE', report: undefined });
  assert.match(failed, /STORAGE .*storage/i);
  assert.doesNotMatch(failed, /active|[а-яё]|undefined/iu);
  const veto = assess({ totals: { faults: 1 } }, 'en');
  assert.match(render('status', { ...en, decision: veto }), /Regression: extension error/);
});

test('после сброса нет старого снимка или счётчиков из сохранённого отчёта', () => {
  const text = render('status', { ...state, mode: 'assist', totals: {} });
  assert.match(text, /^Nav Lens · assist/);
  assert.match(text, /grep: 0/);
  assert.match(text, /нет замера/i);
  assert.doesNotMatch(text, /дубли:|undefined|NaN/);
});

test('сводки привязаны к выбранному периоду и разделяют потенциальный и фактический объём', () => {
  const today = render('today', { ...state, report: { ...report, from: report.to } });
  assert.match(today, /сегодня.*UTC/i);
  assert.match(today, /2026-08-06/);
  assert.doesNotMatch(today, /2026-08-03/);
  const week = render('week', state);
  assert.match(week, /недел[а-я]*.*UTC/i);
  assert.match(week, /2026-08-03.*2026-08-06/);
  assert.match(week, /сесси[а-я]*: 4.*кодом: 2/i);
  assert.match(week, /основн[а-я]*: 8.*субагент[а-я]*: 3/i);
  assert.match(week, /observe: 3.*assist: 8/);
  assert.match(week, /astra: 8.*sol: 3/s);
  assert.match(week, /можно свернуть: 7000 Б/);
  assert.match(week, /свёрнуто: 1600 Б/);
  assert.match(week, /Совет:.*сервер/i);
  assert.doesNotMatch(week, /lsp references|undefined|NaN/);
  const all = render('report', state);
  assert.match(all, /весь .*период/i);
  assert.match(all, /решение.*недел/i);
});

test('совет по шумному поиску учитывает наличие LSP, но не обещает работающий сервер', () => {
  const totals = { noisy: 3, grep: 3, calls: 3 };
  const byMode = { observe: totals, assist: {} };
  const data = { ...report, totals, byMode, byRole: { main: totals, sub: {} }, byFamily: { sol: totals } };
  const plain = render('today', { ...state, report: data });
  assert.match(plain, /Совет:.*grep/);
  assert.doesNotMatch(plain, /lsp references|undefined/);
  const active = { ...totals, lspAvailable: 3 };
  const withLsp = render('today', { ...state, report: { ...data, totals: active } });
  assert.match(withLsp, /Совет:.*lsp references/);
  assert.doesNotMatch(withLsp, /сервер работает/i);
});

test('пустой период не заменяется данными текущей сессии и не порождает советов', () => {
  const empty = { ...report, sessions: 0, relevant: 0, totals: {}, updated: null };
  const text = render('week', { ...state, report: empty, decision: assess(empty) });
  assert.match(text, /нет данных/i);
  assert.doesNotMatch(text, /grep:|Совет:|undefined|NaN/);
});

test('диагностика отличает режим от решения и не выдаёт отсутствие замеров за нулевую задержку', () => {
  const totals = { hooks: 4, hookUs: 8000, slowHooks: 1 };
  const text = render('health', { ...state, mode: 'assist', totals });
  assert.match(text, /OMP 19\.6\.0/);
  assert.match(text, /мониторинг: работает/i);
  assert.match(text, /решение: observe/i);
  assert.match(text, /14:05:16 UTC/);
  assert.match(text, /2000 мкс/);
  assert.match(text, /> ?5 мс: 1/);
  assert.match(text, /24064 Б/);
  const fresh = render('health', { ...state, totals: {}, lastCheck: undefined });
  assert.match(fresh, /нет замеров/i);
  assert.doesNotMatch(fresh, /NaN|Infinity|undefined|0 мкс/);
});

test('при регрессии её причина видна до счётчиков', () => {
  const broken = { ...report, totals: { ...report.totals, faults: 1 } };
  const text = render('status', { ...state, report: broken, decision: assess(broken) });
  assert.match(text, /решение: observe[\s\S]*регресси[яи].*ошибк[а-я]* расширения[\s\S]*grep: 2/i);
});

test('остановка сбора и сбой не выглядят как исправный монитор или пустой отчёт', () => {
  const off = render('status', { ...state, mode: 'off' });
  assert.match(off, /^Nav Lens · off/);
  assert.match(off, /выключен.*сесси/i);
  assert.match(off, /grep: 2/);
  const disabled = render('health', { ...state, mode: 'off', disabled: true });
  assert.match(disabled, /выключен.*NAV_LENS_DISABLED=1/i);
  assert.doesNotMatch(disabled, /работает|24064 Б/);
  const failed = { ...state, report: undefined, error: 'STORAGE' };
  for (const action of ['health', 'week', 'status']) {
    const text = render(action, failed);
    assert.match(text, /ошибк[а-я]*.*STORAGE/i);
    assert.doesNotMatch(text, /работает|нет данных|малая выборка|Совет:/i);
  }
});

test('экспорт не раскрывает домашний каталог и не подтверждает сохранение при ошибке', () => {
  const exported = 'D:\\profiles\\private-user\\.omp-nav-lens\\export.json';
  const success = render('export', { ...state, exported });
  assert.match(success, /~\/\.omp-nav-lens\/export\.json/);
  assert.doesNotMatch(success, /private-user/);
  const failure = render('export', { ...state, error: 'REPORT' });
  assert.match(failure, /REPORT/);
  assert.doesNotMatch(failure, /export\.json|private-user/);
});
