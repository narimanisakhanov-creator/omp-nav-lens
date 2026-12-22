import { Buffer } from 'node:buffer';
import { createHash, hash } from 'node:crypto';
import { OPERATIONS } from './metrics.js';

const sourceExtension = /\.(?:[cm]?[jt]sx?|pyi?|go|rs|java|kt|kts|scala|cs|fs|fsx|vb|swift|m|mm|[ch](?:pp|xx|c|h)?|rb|php|lua|dart|exs?|erl|hs|ml|r|jl|vue|svelte|astro|sh|bash|ps1)$/i;
const nonSource = /:\/\/|(?:^|[\\/;])(?:docs?|documentation|configs?)(?:[\\/;]|$)|(?:^|[\\/.;])configs?\./i;
const uri = /^(?![a-z]:[\\/])[a-z][\w+.-]*:/i;

export function isCodePath(path) {
  return typeof path === 'string' && sourceExtension.test(path) && !uri.test(path) && !nonSource.test(path);
}

const identifier = /^(?:[a-z][a-z0-9]*[A-Z][a-zA-Z0-9]*|[A-Z][a-zA-Z0-9]*[a-z][a-zA-Z0-9]*|[a-zA-Z][a-zA-Z0-9]*(?:_[a-zA-Z0-9]+)+)$/;
const emptyNavigation = /^\s*(?:$|No (?:(?:type )?definitions?|references?|implementations?|symbols?) found\b|No hover information\b)/i;
const unavailable = /^\s*(?:(?:LSP )?error:\s*)?(?:unavailable\b|no (?:matching )?(?:language |lsp )?servers?\b|(?:lsp|language server)(?: server)? (?:is )?(?:unavailable|not available|not configured|disabled)\b)/i;
const navigation = new Set(['definition', 'type_definition', 'references', 'implementation', 'symbols', 'hover']);
const tools = new Map([
  ['read', 'read'], ['grep', 'grep'], ['glob', 'glob'], ['bash', 'bash'], ['eval', 'eval'],
  ['lsp', 'lsp'], ['mcp__codegraph_explore', 'codegraph'], ['ast_grep', 'ast'],
]);
const historyLimit = 256;

function noisySearch(input, details) {
  const matches = details?.matchCount;
  const files = details?.files;
  return matches > 0 && (matches >= 10 || details.truncated === true) && !input?.skip &&
    typeof input?.pattern === 'string' && identifier.test(input.pattern) &&
    (!input.path || (!uri.test(input.path) && !nonSource.test(input.path))) &&
    Array.isArray(files) && files.length > 0 && files.every(isCodePath);
}

function sourceRead(path, details) {
  if (typeof path !== 'string' || (details?.meta?.source?.type ?? 'path') !== 'path') return;
  const plain = path.replace(/:raw$/, '');
  const file = plain.replace(/(?::raw)?:[\d,+-]+$/, '');
  if (isCodePath(file) && isCodePath(details?.resolvedPath ?? file)) return file === plain ? 'whole' : 'range';
}

function increment(metrics, key) {
  metrics[key] = (metrics[key] ?? 0) + 1;
}

export function failed(result) {
  return result?.isError === true || result?.success === false ||
    (typeof result?.exitCode === 'number' && result.exitCode !== 0);
}

function count(metrics, tool, error) {
  increment(metrics, 'calls');
  increment(metrics, tool);
  if (error) {
    increment(metrics, 'errors');
    increment(metrics, `${tool}Errors`);
  }
}

export function lspLanguage(file) {
  if (typeof file !== 'string' || !file || file === '*') return 'lspLangUnknown';
  file = file.replace(/:[\d,+-]+$/, '');
  if (/\.[cm]?tsx?$/i.test(file)) return 'lspLangTS';
  if (/\.[cm]?jsx?$/i.test(file)) return 'lspLangJS';
  if (/\.pyi?$/i.test(file)) return 'lspLangPython';
  if (/\.ps(?:1|m1|d1)$/i.test(file)) return 'lspLangPS';
  return 'lspLangOther';
}

export function lspOperationKey(action) {
  const key = typeof action === 'string' ? `lspOp_${action}` : '';
  return Object.hasOwn(OPERATIONS, key) ? key : 'lspOp_other';
}

function failureReason(content, missing) {
  if (missing) return 'lspFailUnavailable';
  const text = content?.find(block => block.type === 'text' && typeof block.text === 'string')?.text;
  if (!text?.trim()) return 'lspFailUnknown';
  if (/^\s*LSP error: Symbol .+? not found on line \d+/i.test(text)) return 'lspFailSymbol';
  if (/^\s*(?:LSP error: )?LSP (?:request [\w/$.-]+|\w+) timed out after \d/i.test(text)) return 'lspFailTimeout';
  return 'lspFailOther';
}

function lookup(metrics, action, error, useless, content, file) {
  const nav = navigation.has(action);
  if (nav) increment(metrics, 'lspNav');
  // Mounted commands usually expose details only. Absent stdout isn't an empty lookup.
  const missing = content?.some(block => block.type === 'text' && unavailable.test(block.text));
  if (error) {
    increment(metrics, failureReason(content, missing));
    increment(metrics, lspLanguage(file));
    increment(metrics, lspOperationKey(action));
  }
  if (missing) increment(metrics, 'lspUnavailable');
  else if (nav && !error && (useless || content?.every(block => block.type === 'text' && emptyNavigation.test(block.text)))) {
    increment(metrics, 'lspEmpty');
  }
}

// A single mounted tool may still share stdout with ordinary shell commands.
function singleCommand(trace) {
  const history = trace?.history;
  if (trace?.v !== 1 || !Array.isArray(history) || history[0]?.kind !== 'RunStart' ||
      history.at(-1)?.kind !== 'RunEnd') return false;
  let started = false, ended = false;
  for (const step of history) {
    if (step?.kind === 'Pipeline') return false;
    if (step?.kind === 'CmdStart') {
      if (started) return false;
      started = true;
    }
    if (step?.kind === 'CmdEnd') {
      if (!started || ended) return false;
      ended = true;
    }
  }
  return ended;
}

// Combined shell output cannot be attributed to individual commands.
export function mountedContent(command, details, content) {
  if (Array.isArray(command.inner?.content)) return command.inner.content;
  if (details.toolCommands.length === 1 && Array.isArray(content) && content.length && singleCommand(details.trace)) return content;
}

function mounted(metrics, details, content) {
  for (const command of details.toolCommands) {
    if (command.mode !== 'execute') continue;
    const { inner, args } = command;
    const tool = tools.get(command.tool) ?? 'other';
    const error = failed(command) || failed(inner);
    increment(metrics, 'mounted');
    count(metrics, tool, error);
    if (tool === 'codegraph' || tool === 'ast' || tool === 'lsp' && navigation.has(inner?.action ?? args?.action)) metrics.code = 1;
    if (tool === 'lsp') {
      const output = mountedContent(command, details, content);
      lookup(metrics, inner?.action ?? args?.action, error, inner?.useless || command.useless, output,
        args?.file ?? inner?.request?.file);
    }
  }
}

function queryDigest(tool, input, details) {
  if (tool === 'read' && typeof input?.path === 'string') return hash('sha256', `read:${input.path}`);
  if (tool === 'grep' && typeof input?.pattern === 'string') {
    // Observe even unsupported options, but never confuse a new filter with the last search.
    const options = Object.keys(input).filter(key => key !== 'i' && input[key] != null).sort();
    return hash('sha256', JSON.stringify([details?.cwd, details?.scopePath, details?.searchPath,
      options.map(key => [key, input[key]])]));
  }
}

export function createStats() {
  // Only digests survive a record call. Refresh recency on repeated queries.
  const recent = new Map();

  function record(event, activeTools, role = 'main') {
    const { input, details } = event;
    const error = failed(event) || failed(details);
    if (event.parentToolCallId) return { nested: 1, nestedErrors: Number(error) };

    const tool = tools.get(event.toolName) ?? 'other';
    const metrics = { lspAvailable: Number(activeTools().includes('lsp')) };
    count(metrics, tool, error);
    const content = Array.isArray(event.content) ? event.content : [];
    const query = !error && queryDigest(tool, input, details);
    let digest = query && content.length ? createHash('sha256') : undefined;
    let bytes = 0;
    for (const block of content) {
      if (block.type !== 'text' || typeof block.text !== 'string') {
        digest = undefined;
        continue;
      }
      const size = Buffer.byteLength(block.text);
      bytes += size;
      digest?.update(`${size}:`).update(block.text);
    }
    metrics.bytes = metrics[`${tool}Bytes`] = bytes;
    if (tool === 'bash' && Array.isArray(details?.toolCommands)) mounted(metrics, details, content);
    if (tool === 'lsp') lookup(metrics, input?.action ?? details?.action, error, event.useless || details?.useless,
      content, input?.file ?? details?.request?.file);
    if (error) return metrics;

    if (query) {
      const result = bytes && digest ? digest.digest('hex') : undefined;
      const previous = recent.get(query);
      if (recent.delete(query)) {
        metrics[tool === 'read' ? 'repeatRead' : 'repeatGrep'] = 1;
        if (result && previous === result) {
          metrics.repeatResults = 1;
          if (tool === 'read') metrics.repeatReadExact = 1;
          else if (role === 'sub') metrics.repeatSubExact = 1;
        }
      } else if (recent.size === historyLimit) recent.delete(recent.keys().next().value);
      recent.set(query, result);
    }
    if (tool === 'read') {
      const source = sourceRead(input?.path, details);
      if (source) metrics.code = 1;
      if (source === 'whole' && bytes >= 8192) metrics.large = 1;
    } else if (tool === 'grep' || tool === 'glob') {
      if (isCodePath(input?.path) || (Array.isArray(details?.files) && details.files.some(isCodePath))) metrics.code = 1;
      if (tool === 'grep' && noisySearch(input, details)) metrics.noisy = 1;
    } else if ((tool === 'lsp' && (metrics.lspNav || isCodePath(input?.file))) || tool === 'codegraph' || tool === 'ast') {
      metrics.code = 1;
    }
    return metrics;
  }

  return { record };
}
