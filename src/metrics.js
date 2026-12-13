export const FAMILIES = ['astra', 'sol', 'terra', 'deepseek', 'claude', 'gemini', 'qwen', 'gpt', 'other'];
const tools = ['read', 'grep', 'glob', 'bash', 'eval', 'lsp', 'codegraph', 'ast', 'other'];
export const KEYS = [
  'calls', 'errors', 'bytes', ...tools.flatMap(name => [name, `${name}Errors`, `${name}Bytes`]),
  'mounted', 'nested', 'nestedErrors', 'lspNav', 'lspEmpty', 'lspUnavailable', 'lspAvailable',
  'noisy', 'large', 'repeatRead', 'repeatGrep', 'repeatResults', 'code', 'hints',
  'candidates', 'possibleBytes', 'folds', 'savedBytes', 'hooks', 'hookUs', 'slowHooks', 'faults',
];
