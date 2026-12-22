// Only counters from this closed vocabulary may enter the adaptive side ledger.
export const STRATEGIES = ['grep', 'read', 'retry', 'lsp', 'overlap', 'route'];
export const OUTCOMES = ['success', 'empty', 'failure', 'partial', 'cancelled', 'timeout', 'unknown'];
const metrics = ['samples', 'candidates', 'actions', 'guards', 'hintBytes', 'improved', 'repeated', 'unknown',
  'paused', 'grossBytes', 'markerBytes'];
export const V5_KEYS = new Set([
  ...STRATEGIES.flatMap(name => metrics.map(metric => `${name}_${metric}`)),
  ...OUTCOMES.map(value => `outcome_${value}`),
  'timed', 'elapsedMs', 'children', 'childTokens', 'childKnown', 'waitMs', 'incomplete',
  'usageTokens', 'usageKnown', 'projectionBytes',
].map(name => `v5_${name}`));
