// A larger byte delta cannot imply better results. No promotion without a quality oracle.
export function assess({ relevant = 0, totals: m = {}, mainByMode = {} }) {
  const { observe, assist } = mainByMode;
  const decision = (reason, regression = false) => ({ decision: 'observe', reason, regression });
  if (m.faults > 0) return decision('ошибка расширения', true);
  if (m.hooks >= 100 && (m.hookUs > 1000 * m.hooks || m.slowHooks > m.hooks * 0.01)) {
    return decision('превышено время обработчиков', true);
  }
  if (assist?.calls >= 100 && observe?.calls >= 100 &&
      (assist.errors ?? 0) * observe.calls > (observe.errors ?? 0) * assist.calls) {
    return decision('выше доля ошибок в assist', true);
  }
  if (relevant < 30 || !(m.code >= 1000) || !(m.candidates >= 100)) {
    return decision('малая выборка: нужны 30 сессий, 1000 действий с кодом и 100 дублей');
  }
  if (!m.bytes || !(m.possibleBytes >= 0.02 * m.bytes)) return decision('потенциальный эффект ниже 2%');
  return decision('качество задач, отсутствие потерь и выигрыш в токенах не доказаны');
}
