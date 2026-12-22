// A larger byte delta cannot imply better results. No promotion without a quality oracle.
// Keep persisted reports in their original language regardless of the interactive command locale.
export function assess({ relevant = 0, totals: m = {}, mainByMode = {} }, language = 'ru') {
  const { observe, assist, adaptive } = mainByMode;
  const decision = (ru, en, regression = false) => ({ decision: 'observe', reason: language === 'en' ? en : ru, regression });
  if (m.faults > 0) return decision('ошибка расширения', 'extension error', true);
  if (m.hooks >= 100 && (m.hookUs > 1000 * m.hooks || m.slowHooks > m.hooks * 0.01)) {
    return decision('превышено время обработчиков', 'handler time exceeded the limit', true);
  }
  if (assist?.calls >= 100 && observe?.calls >= 100 &&
      (assist.errors ?? 0) * observe.calls > (observe.errors ?? 0) * assist.calls) {
    return decision('выше доля ошибок в assist', 'higher error rate in assist', true);
  }
  if (adaptive?.calls >= 100 && observe?.calls >= 100 &&
      (adaptive.errors ?? 0) * observe.calls > (observe.errors ?? 0) * adaptive.calls) {
    return decision('выше доля ошибок в adaptive', 'higher error rate in adaptive', true);
  }
  if (relevant < 30 || !(m.code >= 1000) || !(m.candidates >= 100)) {
    return decision('малая выборка: нужны 30 сессий, 1000 действий с кодом и 100 дублей',
      'small sample: need 30 sessions, 1000 code operations and 100 duplicates');
  }
  if (!m.bytes || !(m.possibleBytes >= 0.02 * m.bytes)) return decision('потенциальный эффект ниже 2%', 'potential reduction below 2%');
  return decision('качество задач, отсутствие потерь и выигрыш в токенах не доказаны',
    'task quality, lossless results and token savings are unproven');
}
