import { hash } from 'node:crypto';
import { fingerprint, visible } from './evidence.js';
import { sensitive } from './sensitivity.js';
import { failed, mountedContent } from './stats.js';

const none = [];
const commands = event => event.toolName === 'bash' && Array.isArray(event.details?.toolCommands)
  ? event.details.toolCommands : none;
const codeOf = value => value?.error?.code ?? value?.errorCode ?? value?.code;
const cancelled = value => value?.cancelled === true || value?.canceled === true || value?.aborted === true ||
  ['cancelled', 'canceled', 'aborted'].includes(value?.status) || value?.error?.name === 'AbortError' ||
  codeOf(value) === 'ABORT_ERR';
const timeout = value => value?.timedOut === true || value?.timeout === true || value?.status === 'timeout' ||
  codeOf(value) === 'ETIMEDOUT' || value?.error?.name === 'TimeoutError';
const error = value => failed(value) || Boolean(value?.error || value?.errorMessage) ||
  value?.status === 'error' || value?.status === 'failed';
const unsuccessful = value => error(value) || cancelled(value) || timeout(value);

export function lspOperation(event) {
  if (event.parentToolCallId) return;
  const { input, details, content } = event;
  if (event.toolName === 'lsp') {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return;
    return { args: input, details, content: Array.isArray(content) ? content : undefined,
      isError: unsuccessful(event) || unsuccessful(details) };
  }
  const list = commands(event);
  if (list.length !== 1) return;
  const [command] = list;
  if (command?.tool !== 'lsp' || command.mode !== 'execute' || !command.args ||
      typeof command.args !== 'object' || Array.isArray(command.args)) return;
  // A later shell failure is not evidence that the mounted operation failed.
  return { args: command.args, details: command.inner, content: mountedContent(command, details, content),
    isError: unsuccessful(command) || unsuccessful(command.inner) };
}

function partial(value) {
  return value?.partial || value?.incomplete || value?.truncated || value?.linesTruncated || value?.truncation ||
    value?.limitReached || value?.perFileLimitReached || value?.fileLimitReached || value?.matchLimitReached ||
    value?.missingPaths?.length || value?.binaryMatches?.length || value?.status === 'partial';
}
const cut = /(?:^|\n)Cut, (?:stored whole|\d+ B)\. Call ctx_search\(/;
const cutContent = value => Array.isArray(value?.content) && value.content.some(b => b?.type === 'text' && cut.test(b.text));
const oneText = blocks => Array.isArray(blocks) && blocks.length === 1 && blocks[0]?.type === 'text' &&
  typeof blocks[0].text === 'string' ? blocks[0].text : '';

// A source line can mimic EOF even for the requested selector. Host EOF lacks page metadata.
function beyondEnd(event) {
  const path = event.input?.path, d = event.details;
  if (event.toolName !== 'read' || typeof path !== 'string' || typeof d?.resolvedPath !== 'string' ||
      d.displayContent != null || d.fileSize != null || d.rowPrefixes != null || d.meta?.pagedSource) return false;
  const match = /^Line (\d+) is beyond end of file \((\d+) lines? total\)\./.exec(oneText(event.content));
  return !!match && (d.totalLines === undefined || d.totalLines === Number(match[2])) && Number(match[1]) > Number(match[2]) &&
    /:(\d+)(?:[-+]\d*)?(?::raw)?$/.exec(path)?.[1] === match[1];
}

const schemaCode = /^(?:INVALID_(?:ARGUMENTS?|PARAMS|INPUT|SCHEMA)|VALIDATION_ERROR|SCHEMA_VALIDATION_FAILED|ERR_INVALID_ARG_(?:TYPE|VALUE)|-32602)$/i;
function rejection(event) {
  const code = codeOf(event.details) ?? codeOf(event);
  if (schemaCode.test(code) || event.details?.validationErrors?.length) return 'checkSchema';
  if (code === 'ENOENT' || code === 'ENOTDIR') return 'checkPath';
  if (event.toolName === 'bash' || !event.isError) return;
  const text = oneText(event.content);
  if (text === `Path '${event.input?.path}' not found` || /^(?:ENOENT|ENOTDIR): /.test(text)) return 'checkPath';
  if (/^(?:Validation failed for tool |Invalid (?:arguments|parameters) for tool |Schema validation failed:)/i.test(text)) return 'checkSchema';
}

// Recognize a simple first command, not redirect-looking text inside a quoted argument.
// Never evaluate a shell expression or infer a write from its stdout.
const redirect = /^(?:printf|echo)(?:[ \t]+(?:'[^'\n]*'|"[^"$`\\\n]*"|[\w.%+/:=-]+))+[ \t]*>>?[ \t]*([\w./-]+)(?=[ \t;\n]|$)/;
const change = /^(?:rm|mkdir|touch|tee|mv|cp)[ \t]+(?:-[a-zA-Z]+[ \t]+)*([\w./-]+)(?=[ \t;\n]|$)/;
function mutation(event) {
  if (event.toolName === 'write' || event.toolName === 'edit') return true;
  if (event.toolName !== 'bash') return false;
  const command = event.input?.command;
  return event.details?.mutating === true || commands(event).some(c => c?.mode === 'execute' &&
    (c.tool === 'write' || c.tool === 'edit')) || (typeof command === 'string' &&
    (redirect.test(command.trimStart()) || change.test(command.trimStart())));
}
function unknown(value) {
  return value?.effect === 'unknown' || value?.effectKnown === false || value?.unknownEffect === true ||
    value?.status === 'unknown' || value?.status === 'pending' || value?.status === 'running';
}
function uncertain(event) {
  const d = event.details;
  return mutation(event) && typeof d?.applied !== 'boolean' && typeof d?.committed !== 'boolean' &&
    !d?.rolledBack && d?.effectKnown !== true && (unknown(d) || !rejection(event));
}

function empty(event, metrics) {
  const { toolName, details, content } = event;
  if (toolName === 'read') return Array.isArray(content) && content.length === 1 &&
    content[0]?.type === 'text' && content[0].text === '';
  if (toolName === 'grep' || toolName === 'glob') {
    const files = details?.files;
    if (files?.length || details?.matchCount > 0 || details?.fileCount > 0) return false;
    if (details?.matchCount === 0 || (toolName === 'glob' && (details?.fileCount === 0 || Array.isArray(files)))) return true;
    return /^(?:No matches found|No files found)\.?\s*$/.test(oneText(event.content));
  }
  if (metrics.lspEmpty) {
    const op = lspOperation(event);
    return op && (op.content?.length || op.details?.useless === true || event.useless === true || commands(event)[0]?.useless === true);
  }
  return false;
}

// One outcome per wrapper. Counters remain per operation, even for mixed batches.
export function outcome(event, metrics = {}) {
  const { details, content } = event;
  const states = [event, details, details?.meta, details?.inner];
  for (const command of commands(event)) {
    if (command?.mode === 'execute') states.push(command, command.inner, command.inner?.meta);
  }
  const failure = metrics.errors > 0 || states.some(error);
  if (states.some(timeout) || metrics.lspFailTimeout) return 'timeout';
  if (states.some(cancelled)) return 'cancelled';
  if (failure) {
    const text = oneText(event.toolName === 'bash' && commands(event).length ? lspOperation(event)?.content : content);
    if (/^(?:LSP error: )?(?:(?:LSP (?:request [\w/$.-]+|\w+)|Command|Operation|Request|Write) )?timed out(?: after \d|\.?$)/i.test(text)) return 'timeout';
    if (/^(?:(?:Command|Operation|Request) )?(?:cancelled|canceled|aborted)(?: by user)?\.?$/i.test(text)) return 'cancelled';
  }
  if (states.some(unknown) || (failure && uncertain(event))) return 'unknown';
  if (failure || beyondEnd(event)) return 'failure';
  if (states.some(partial) || states.some(cutContent)) return 'partial';
  if (empty(event, metrics)) return 'empty';
  if (event.isError === false || states.some(s => s?.success === true || s?.exitCode === 0)) return 'success';
  return 'unknown';
}

const digest = parts => hash('sha256', JSON.stringify(parts));
const supported = new Set(['read', 'grep', 'glob', 'write', 'edit', 'bash']);
const readOnly = new Set(['read', 'grep', 'glob']);

// Lexical normalization only. Keep case, selectors and all effective arguments;
// do not resolve symlinks, expand variables, fold '..' or access the filesystem.
function localPath(path, cwd) {
  if (typeof path !== 'string' || !path.trim() || /[\0\r\n;]|:\/\/|^[\\/]{2}/.test(path)) return;
  if (/^[a-z]:[\\/]/i.test(cwd)) path = path.replaceAll('\\', '/');
  path = path.replace(/^(?:\.\/)+/, '').replaceAll('/./', '/');
  if (path.startsWith(cwd + '/')) path = path.slice(cwd.length + 1);
  if (/^(?:[a-z]:|[\\/~])|(?:^|[\\/])\.\.(?:[\\/]|$)/i.test(path) || sensitive(path)) return;
  return path || '.';
}
function operation(event, cwd) {
  const { input, toolName, details } = event;
  if (!supported.has(toolName) || !input || !cwd) return;
  const list = commands(event);
  if (list.length && (list.length !== 1 || list[0]?.mode !== 'execute' || !supported.has(list[0].tool) ||
      sensitive(JSON.stringify(list[0].args ?? {})))) return;
  for (const path of [details?.resolvedPath, details?.scopePath, details?.searchPath]) {
    if (typeof path === 'string' && sensitive(path)) return;
  }
  const params = [];
  let file;
  for (const key of Object.keys(input).sort()) {
    let value = input[key];
    if (value === undefined) continue;
    if (sensitive(key)) return;
    if (key === 'path' && value !== null) {
      value = localPath(value, cwd);
      if (!value) return;
      file = value.replace(/(?::raw)?(?::[\d,+-]+)?(?::raw)?$/, '');
    }
    if (typeof value === 'string') {
      if (value.length > 16384 || sensitive(value)) return;
    } else if (key === 'i' || (value !== null && typeof value !== 'boolean' && !Number.isFinite(value))) return;
    if (key !== 'i') params.push([key, value]);
  }
  if (toolName === 'bash') {
    const command = typeof input.command === 'string' && input.command.trimStart();
    if (!command || /^lsp(?:\s|$)/.test(command)) return;
    const destination = redirect.exec(command)?.[1];
    file = destination ? localPath(destination, cwd) : command;
    if (!file) return;
  } else if (toolName === 'edit' && typeof input.input === 'string') {
    const paths = input.input.match(/^@{2}:open .+$/gm);
    if (paths?.length !== 1) return;
    file = localPath(paths[0].slice(8), cwd);
    if (!file) return;
  } else if (!file && toolName !== 'grep' && toolName !== 'glob') return;
  return { target: digest([toolName, cwd, file ?? '.']), params };
}

function reason(event, status) {
  if (status === 'unknown' || status === 'cancelled' || status === 'timeout') {
    const confirmed = status !== 'unknown' || error(event) || error(event.details) || unknown(event) || unknown(event.details) ||
      commands(event).some(c => error(c) || error(c.inner) || unknown(c) || unknown(c.inner));
    if (confirmed && uncertain(event)) return 'checkEffect';
  }
  if (status === 'timeout' && !mutation(event) && (timeout(event) || timeout(event.details))) return 'checkStatus';
  if (status !== 'failure') return;
  if (beyondEnd(event)) return 'checkPath';
  const cause = rejection(event);
  if (cause) return cause;
  const mounted = commands(event)[0];
  if (mounted) {
    const inner = rejection({ toolName: 'bash', details: mounted.inner });
    if (inner) return inner;
    if (error(mounted) || error(mounted.inner)) return 'checkStatus';
  }
  if (failed(event.details) || event.details?.status === 'failed' || event.success === false ||
      (Number.isInteger(event.exitCode) && event.exitCode !== 0)) return 'checkStatus';
}

function factKey(event, status, op, cause) {
  const { details, revision, tag, scope } = event;
  const parts = [op.target, op.params, cause ?? status, revision, tag, scope, details?.revision, details?.tag,
    details?.cwd, details?.scopePath, details?.searchPath, details?.toolCommands];
  if (cause && cause !== 'checkEffect') {
    // Ignore volatile trace timings, but not a changed diagnostic or exit status.
    const pathEcho = event.toolName === 'read' && oneText(event.content) === `Path '${event.input.path}' not found`;
    parts.push(codeOf(details), details?.error, details?.errorMessage, details?.status, details?.exitCode, event.exitCode,
      details?.resolvedPath, details?.validationErrors, pathEcho ? 'missing' : event.content);
  }
  return digest(parts);
}

// Only these small receipts survive a call, never the original events or commands.
function inRequest(messages, receipt) {
  const pair = visible(messages, receipt.stamp, receipt.id);
  if (pair && fingerprint(pair.call.arguments, pair.result) === receipt.proof) return pair.ordinal;
}
function validate(current, previous) {
  return messages => {
    const last = inRequest(messages, current);
    return !!last && (!previous || inRequest(messages, previous) < last);
  };
}

export function createRecovery() {
  const recent = new Map();
  function record({ event, cwd, stamp, now, outcome: status }) {
    if (event.parentToolCallId) return [];
    for (const [target, item] of recent) if (now - item.now > 120000 || item.now > now) recent.delete(target);
    const op = Number.isFinite(now) && Number.isFinite(stamp) && event.toolCallId &&
      operation(event, cwd?.replaceAll('\\', '/').replace(/\/$/, ''));
    if (!op) { recent.clear(); return []; }
    const { target } = op;
    const cause = reason(event, status);
    const key = factKey(event, status, op, cause);
    const prior = recent.get(target);
    // A possible mutation breaks all old comparisons, except deduplication of this very operation.
    if (!readOnly.has(event.toolName)) recent.clear();
    else recent.delete(target);
    const previous = prior?.key === key ? prior : undefined;
    const effect = cause === 'checkEffect';
    const repeated = previous && previous.id !== event.toolCallId;
    const observation = { strategy: 'retry', target, key, evidence: effect || repeated ? 2 : 1 };
    if (cause) {
      const current = { now, stamp, id: event.toolCallId, key, proof: fingerprint(event.input, event), told: previous?.told };
      if (!current.told && (effect || repeated)) {
        current.told = true;
        observation.cause = cause;
        observation.valid = validate(current, previous);
      }
      if (recent.size >= 64) recent.delete(recent.keys().next().value);
      recent.set(target, current);
    }
    return [observation];
  }
  return { record };
}
