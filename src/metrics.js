export const FAMILIES = ['astra', 'sol', 'terra', 'deepseek', 'claude', 'gemini', 'qwen', 'gpt', 'other'];
const tools = ['read', 'grep', 'glob', 'bash', 'eval', 'lsp', 'codegraph', 'ast', 'other'];

// Closed vocabularies: no file names, commands, IDs or arbitrary action strings on disk.
export const REPEATS = {
  repeatReadExact: { ru: 'чтение', en: 'read' },
  repeatSubExact: { ru: 'grep субагента', en: 'subagent grep' },
  repeatNonCode: { ru: 'не код', en: 'non-code' },
  repeatUnsupported: { ru: 'неподдерживаемые параметры или защищённый поиск', en: 'unsupported options or protected search' },
  repeatSize: { ru: 'размер вне лимитов', en: 'outside size limits' },
  repeatIncomplete: { ru: 'неполный результат', en: 'incomplete result' },
  repeatNoPair: { ru: 'нет безопасной пары (возможная причина — изменение файла)', en: 'no safe pair (possible file change)' },
  repeatCandidate: { ru: 'допущено', en: 'eligible' },
};
export const REASONS = {
  lspFailUnavailable: { ru: 'нет сервера', en: 'server unavailable' },
  lspFailSymbol: { ru: 'неверная строка символа', en: 'symbol not found on line' },
  lspFailTimeout: { ru: 'таймаут', en: 'timeout' },
  lspFailUnknown: { ru: 'нет отдельного ответа', en: 'no individual response' },
  lspFailOther: { ru: 'прочие', en: 'other' },
};
export const LANGUAGES = {
  lspLangTS: { ru: 'TS/TSX', en: 'TS/TSX' }, lspLangJS: { ru: 'JS/JSX', en: 'JS/JSX' },
  lspLangPython: { ru: 'Python', en: 'Python' }, lspLangPS: { ru: 'PowerShell', en: 'PowerShell' },
  lspLangOther: { ru: 'другие', en: 'other' }, lspLangUnknown: { ru: 'без файла', en: 'no file' },
};
export const OPERATIONS = Object.fromEntries([
  'references', 'definition', 'type_definition', 'implementation', 'symbols', 'hover', 'diagnostics',
  'code_actions', 'rename', 'rename_file', 'request', 'reload', 'status', 'capabilities', 'other',
].map(name => [`lspOp_${name}`, { ru: name === 'other' ? 'прочие' : name, en: name }]));
export const DETAIL_KEYS = new Set([REPEATS, REASONS, LANGUAGES, OPERATIONS].flatMap(Object.keys));

export const KEYS = [
  'calls', 'errors', 'bytes', ...tools.flatMap(name => [name, `${name}Errors`, `${name}Bytes`]),
  'mounted', 'nested', 'nestedErrors', 'lspNav', 'lspEmpty', 'lspUnavailable', 'lspAvailable',
  'noisy', 'large', 'repeatRead', 'repeatGrep', 'repeatResults', 'code', 'hints',
  'candidates', 'possibleBytes', 'folds', 'savedBytes', 'hooks', 'hookUs', 'slowHooks', 'faults',
];
