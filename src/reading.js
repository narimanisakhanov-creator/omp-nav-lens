import { Buffer } from 'node:buffer';
import { hash } from 'node:crypto';
import { extname, isAbsolute, relative, resolve } from 'node:path';
import { fingerprint, visible } from './evidence.js';
import { lspOperation } from './outcomes.js';
import { fileRevision } from './revision.js';
import { sensitive } from './sensitivity.js';
import { isCodePath } from './stats.js';

const digest = (...parts) => hash('sha256', JSON.stringify(parts));
const lookups = new Set(['references', 'definition', 'type_definition', 'implementation', 'hover', 'symbols', 'diagnostics']);
const protectedRead = /\b(?:qa|tests?|spec|skills?|cut|must|proof|after)\b|audit|verif|validat|check|review|recover|retry|confirm|requir|mandatory|instruction|continu|remaining|truncat|после|обязат|провер|свер|при[её]м|восстан|повтор|дочит|продолж|инструкц|навык/i;
const partial = value => value?.truncated || value?.truncation || value?.partial || value?.incomplete ||
  value?.linesTruncated || value?.excludeFromContext || value?.useless || value?.error || value?.success === false;
const cancelled = value => value?.cancelled || value?.canceled || value?.aborted || value?.error?.name === 'AbortError' ||
  ['cancelled', 'canceled', 'aborted'].includes(value?.status);
const textOf = blocks => Array.isArray(blocks) && blocks.length === 1 && blocks[0]?.type === 'text' &&
  typeof blocks[0].text === 'string' ? blocks[0].text : '';

// Keep case and reject traversals before normalization. fileRevision additionally
// checks physical containment and the exact bytes for each full read.
function localFile(cwd, path) {
  if (typeof path !== 'string' || !path || /^[\\/~]{2}|^~|[\0\r\n*?;{}\[\]]|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(path)) return;
  if (!isAbsolute(path) && /:/.test(path)) return;
  const file = relative(cwd, resolve(cwd, path));
  if (!file || isAbsolute(file) || /:|^\.\.(?:[\\/]|$)/.test(file) || sensitive(file) || !isCodePath(file)) return;
  return file;
}

function fullRead({ event, cwd, outcome }, file, raw) {
  const { input, content, details: d } = event;
  const source = d?.meta?.source, display = d?.displayContent;
  if (outcome !== 'success' || event.isError !== false || !d || source?.type !== 'path' ||
      source.value !== resolve(cwd, file) || (d.resolvedPath != null && localFile(cwd, d.resolvedPath) !== file) ||
      (d.cwd != null && d.cwd !== cwd) || (d.raw ?? false) !== raw ||
      d.rowPrefixes || !Number.isSafeInteger(d.fileSize) || d.fileSize < 1 || d.fileSize > 262144 ||
      [event, d, d.meta, display].some(partial) || Object.keys(input).some(k => k !== 'path' && k !== 'i') ||
      protectedRead.test(file) || (input.i != null && (typeof input.i !== 'string' || protectedRead.test(input.i) || sensitive(input.i)))) return;
  let text = textOf(content);
  // OMP counts repeated outputs across tasks. Keep the actual warning in
  // the receipt; only the separately rendered, disk-verified body is stable.
  if (!raw && typeof display?.text === 'string' && display.text.length <= d.fileSize &&
      text.length > d.fileSize && text.startsWith(display.text)) {
    const suffix = text.slice(display.text.length);
    const count = /^\n\n\[You have received this identical output (\d{1,9}) times\./.exec(suffix)?.[1];
    if (Number(count) >= 3 && suffix === `\n\n[You have received this identical output ${count} times. Re-reading '${input.path}' will not change it — use a narrower selector (path:A-B), or proceed with the edit.]`) text = display.text;
  }
  if (!text || text.length > d.fileSize || !/\S/.test(text) || sensitive(text) ||
      /^(?:Cut, |\[Some lines truncated|\[?Output truncated)/im.test(text)) return;
  const delta = d.fileSize - Buffer.byteLength(text);
  if (delta < 0 || delta > (raw ? 0 : 2)) return;
  let lines = raw && text.endsWith('\n') ? 0 : 1;
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) lines++;
  if (d.totalLines !== lines || (display && (display.startLine !== 1 || !Array.isArray(display.lineNumbers) ||
      display.lineNumbers.length !== lines || display.lineNumbers.some((n, i) => n !== i + 1)))) return;
  return fileRevision(cwd, { files: [file], raw }, text);
}

// Receipts, not history entries or source texts, survive a call. Bind both ends
// to the actual arguments on assistant.toolCall, including mounted invocations.
function receipt({ stamp, event }) {
  return { stamp, id: event.toolCallId, proof: fingerprint(event.input, event) };
}
function original(messages, ref) {
  const pair = visible(messages, ref.stamp, ref.id);
  if (pair && !pair.result.partial && !pair.result.incomplete && !pair.result.truncated &&
      !cancelled(pair.result) && fingerprint(pair.call.arguments, pair.result) === ref.proof) return pair;
}
function validate(current, prior, file, adjacent = false) {
  return messages => {
    const last = original(messages, current);
    if (!last || last.result !== messages.at(-1)) return false;
    if (!prior) return true;
    const first = original(messages, prior);
    if (!first || first.ordinal >= last.ordinal || (adjacent && first.ordinal + 1 !== last.ordinal)) return false;
    return !file || fileRevision(file.cwd, { files: [file.path] }) === prior.revision;
  };
}

function symbolFailure({ symbol, line }, text) {
  if (!Number.isSafeInteger(line) || line < 1 || typeof symbol !== 'string' || !symbol.trim() || /[\r\n"]/.test(symbol)) return;
  const match = /^(.+)#(\d+)$/.exec(symbol);
  const name = match ? match[1] : symbol, occurrence = match ? Number(match[2]) : 1;
  if (!Number.isSafeInteger(occurrence) || occurrence < 1) return;
  const prefix = `LSP error: Symbol "${name}" `;
  if (text === `${prefix}not found on line ${line}` || (match &&
      text.startsWith(`${prefix}occurrence ${occurrence} is out of bounds on line ${line} `) && /\(found \d+\)$/.test(text))) {
    return { name, line, occurrence, explicit: !!match };
  }
}

// OMP's #N selects the Nth non-overlapping match *on the line*. Bare
// identifiers have word boundaries (including $); other symbols are literal.
function count(line, name, bare) {
  let matches = 0;
  for (let start = 0; ; ) {
    const index = line.indexOf(name, start);
    if (index < 0) return matches;
    const end = index + name.length;
    if (bare && (/[\w$]/.test(line.charAt(index - 1)) || /[\w$]/.test(line.charAt(end)))) start = index + 1;
    else { matches++; start = end; }
  }
}
function coordinates(text, { name, occurrence, explicit, line }) {
  const ambiguous = { cause: 'lspAmbiguous' };
  const bare = /^[$A-Za-z_][\w$]*$/.test(name), lower = name.toLowerCase();
  let found, number = 0, start = 0;
  while (start < text.length) {
    const end = text.indexOf('\n', start);
    const row = text.slice(start, end < 0 ? text.length : end);
    start += row.length + 1;
    number++;
    const exact = count(row, name, bare);
    // OMP can fall back to case-insensitive matches on a given line. Don't
    // infer the intended spelling or ignore such a competing location.
    if (!exact && count(row.toLowerCase(), lower, bare) >= occurrence) return ambiguous;
    if (exact < occurrence) continue;
    if (found || number === line || (!explicit && exact > 1)) return ambiguous;
    found = number;
  }
  return found ? { cause: 'lspLine', line: found, occurrence } : ambiguous;
}
function resolveLine(current, prior) {
  return messages => {
    const result = original(messages, prior)?.result;
    const pair = original(messages, current);
    if (!result || !pair) return;
    const op = lspOperation({ ...pair.result, input: pair.call.arguments });
    const spec = op && symbolFailure(op.args, textOf(op.content).trim());
    if (spec) return coordinates(textOf(result.content), spec);
  };
}

function missingServer(text, file) {
  const ext = extname(file);
  return text === `No language server handles ${ext} files` || text.startsWith(`No language server for ${ext}:\n  `) ||
    text === `No language server for ${file}` || text === `No LSP server available for ${file}` ||
    text === 'No language server found for this file' || text === 'No language servers configured' ||
    text === 'No language servers configured for this project';
}
function indexing(text, file, server, action) {
  if (typeof server !== 'string' || !/^[\w.-]+$/.test(server)) return false;
  if (action !== 'diagnostics') return ['references', 'definition', 'implementation', 'type_definition'].includes(action) &&
    text.endsWith(`\nnote: ${server} is still indexing; results may be incomplete`);
  const last = text.slice(text.lastIndexOf('\n') + 1).replace(/^\S+\s+/, '');
  return last.startsWith(`${file}: ${server} is still indexing (`) &&
    /\); diagnostics (?:not available yet|may be incomplete), retry once it finishes$/.test(last);
}
function conflicts(args, request) {
  return request != null && (typeof request !== 'object' || Array.isArray(request) ||
    ['action', 'file', 'symbol', 'line', 'apply', 'new_name', 'payload', 'timeout'].some(k =>
      request[k] != null && request[k] !== args[k]));
}
// A working directory can contain several language-server projects.
function serverRoot(details) {
  const root = details?.root ?? details?.rootPath ?? details?.projectRoot;
  if (typeof root !== 'string' || !isAbsolute(root) || /[\0\r\n]/.test(root)) return;
  if ((details.rootPath != null && details.rootPath !== root) ||
      (details.projectRoot != null && details.projectRoot !== root)) return;
  return digest(root);
}
function standardDeadline(text, action, server) {
  const match = /^(?:LSP error: )?LSP (\w+) timed out after 20s on ([\w.-]+?)(?:\. The server may still be indexing; try again or pass timeout=<larger>\.)?$/.exec(text);
  return match && match[1] === action && (!server || match[2] === server) && digest(match[2]);
}

export function createReading() {
  const facts = new Map();
  let lastRead;
  function save(key, fact) {
    facts.delete(key);
    if (facts.size >= 64) facts.delete(facts.keys().next().value);
    facts.set(key, fact);
  }
  function record(sample) {
    const { event, stamp, cwd, now, outcome } = sample;
    if (event.parentToolCallId) return [];
    const last = lastRead;
    lastRead = undefined;
    if (!Number.isFinite(now) || !Number.isFinite(stamp) || !event.toolCallId || !cwd || !isAbsolute(cwd)) {
      facts.clear(); return [];
    }
    for (const [key, fact] of facts) if (now < fact.now || now - fact.now > 120000) facts.delete(key);
    if (event.toolName === 'read') {
      const path = event.input?.path, raw = typeof path === 'string' && path.endsWith(':raw');
      if (typeof path !== 'string') return [];
      const plain = raw ? path.slice(0, -4) : path;
      const base = plain.replace(/(?::raw)?:[\d,+-]+$/, '');
      const file = localFile(cwd, base);
      if (!file) return [];
      const target = digest(cwd, file), prior = facts.get(target);
      const revision = base === plain ? fullRead(sample, file, raw) : undefined;
      const current = revision && receipt(sample);
      const key = digest(target, path, event.input.i, revision, outcome, event.tag, event.revision, event.scope,
        event.details?.tag, event.details?.revision, event.details?.scope);
      const point = { strategy: 'read', target, key, evidence: 1 };
      facts.delete(target);
      if (revision) {
        if (prior && prior.key === last && last === key && current.id !== prior.id) {
          point.evidence = 2;
          point.cause = 'readAgain';
          point.previous = prior.id;
          point.valid = validate(current, prior, { cwd, path: file }, true);
        }
        save(target, { ...current, now, key, revision });
        lastRead = key;
      }
      return [point];
    }
    const op = lspOperation(event);
    if (!op?.args) {
      if (!['grep', 'glob'].includes(event.toolName)) facts.clear();
      return [];
    }
    const { args, details, isError } = op, { action, symbol, line } = args;
    const file = localFile(cwd, args.file), target = digest(cwd, action === 'status' ? 'status' : file ?? args.file);
    const text = textOf(op.content).trim(), read = facts.get(target);
    const key = digest(target, action, symbol, line, args.query, args.timeout, outcome, text, read?.revision);
    const point = { strategy: 'lsp', target, key, evidence: 1 };
    if (!lookups.has(action)) {
      // Status ignores its file argument. It cannot authorize a retry or
      // preserve earlier liveness in the face of a contradictory report.
      if (action === 'status') {
        for (const [id, fact] of facts) if (fact.server) facts.delete(id);
      } else facts.clear();
      return [point];
    }
    const activeKey = digest('indexing', target);
    const active = facts.get(activeKey);
    facts.delete(activeKey);
    if (!file || !text || args.apply || args.new_name || args.payload || (details?.action && details.action !== action) ||
        (details?.cwd && details.cwd !== cwd) || conflicts(args, details?.request) ||
        sensitive(symbol ?? '') || sensitive(args.i ?? '') || sensitive(args.query ?? '') ||
        [event, event.details, event.details?.toolCommands?.[0], details].some(cancelled)) return [point];
    const server = details?.serverName;
    if (!isError && outcome === 'success' && details?.success === true && indexing(text, file, server, action)) {
      const root = serverRoot(details);
      if (root) save(activeKey, { ...receipt(sample), now, server: digest(server), root });
    } else if (isError && details?.success !== true && outcome === 'timeout' && sample.retryAllowed === true &&
        args.timeout == null && active && active.id !== event.toolCallId &&
        active.root === serverRoot(details) && active.server === standardDeadline(text, action, server)) {
      point.cause = 'lspIndex';
      point.evidence = 2;
      point.valid = validate(receipt(sample), active);
    } else if (isError && details?.success === false && outcome === 'failure') {
      const current = receipt(sample);
      if (missingServer(text, file)) {
        point.cause = 'lspRoot';
        point.evidence = 2;
        point.valid = validate(current);
      } else if (action !== 'symbols' && action !== 'diagnostics' && symbolFailure(args, text)) {
        point.cause = 'lspAmbiguous';
        point.valid = validate(current, read, read && { cwd, path: file });
        if (read && read.id !== current.id) {
          point.evidence = 2;
          point.resolve = resolveLine(current, read);
        }
      }
    }
    return [point];
  }
  return { record };
}
