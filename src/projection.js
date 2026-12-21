import { Buffer } from 'node:buffer';
import { isCodePath } from './stats.js';

const minBytes = 768;
const maxBytes = 16384;
const maxMarkerBytes = 512;
const fields = new Set(['pattern', 'path', 'case', 'gitignore', 'skip', 'i']);
const readFields = new Set(['path', 'i']);
const globFields = new Set(['path', 'i', 'hidden', 'gitignore', 'limit']);

// Search the literal spelling, never compile the user's regex. Stems also catch
// camelCase, acronyms and joined identifiers; compound terms allow punctuation.
const identity = /auth|(?:log|sign)[^a-z0-9]{0,12}(?:in|out)|credential|creds|secret|token|pass[^a-z0-9]{0,12}(?:word|wd|phrase)|bearer|jwt|cookie|session|mfa|oidc|saml|totp|(?:^|[^a-z])(?:otp|pwd|sso)/i;
const identitySuffix = /Otp|OTP|Pwd|PWD|Sso|SSO/;
const keys = /(?:api|private|signing|ssh|access|encryption|client)[^a-z0-9]{0,12}key|keychain|keystore|keypair|vault|certificate|(?:^|[\\/])keys?[.\\/]|\.ssh|\.pem\b|\.npmrc|\.netrc|id_rsa|database[-_.]?url/i;
const access = /perm|privilege|access|rights|role|admin|acl|rbac|abac|secur|safety|guard|sandbox|(?:white|black)[-_. ]?list|csrf|cors|policy|policies|allow|deny|denied|capabilit|entitlement|isowner|can[-_. ]?(?:read|write|edit|delete|view|manage|modify)/i;
const credentialUrl = /:\/\/[^\s/:@]+:[^\s/@]+@/;
const security = /sensitive[-_. ]?data|protect|vulnerab|exploit|xss|injection|unsafe|untrusted|hardening|encrypt|decrypt|tls|(?:^|[^a-z])(?:cve|csp)\b/i;
const settings = /config|settings?|preferences|cfg|env|feature|flag|toggle|rollout|launchdarkly|argv|experimental|--[a-z]|debug|dry[-_. ]?run|__dev__|(?:is|use)[-_. ]?(?:prod\b|dev\b|staging|production|development)|(?:runtime|kill)[^a-z0-9]{0,12}(?:switch|option|gate|mode)|enable|disable/i;
const protectedIntent = /авторизац|аутентиф|секрет|парол|токен|(?:^|[^а-яё])ключ|уч[её]тн|доступ|(?:^|[^а-яё])прав(?:а|о|у|ами|ил|[^а-яё]|$)|разрешен|привилег|рол(?:ь|е[йв]|и|ям)|безопас|политик|настро[йе]|конфиг|флаг|переключател|фич|окружен/i;
function sensitive(value) {
  return identity.test(value) || identitySuffix.test(value) || keys.test(value) || access.test(value) || security.test(value) ||
    settings.test(value) || protectedIntent.test(value) || credentialUrl.test(value);
}
const nonempty = value => typeof value === 'string' && /\S/.test(value);
const optionalBoolean = value => value == null || typeof value === 'boolean';
const optionalSkip = value => value == null || (Number.isSafeInteger(value) && value >= 0);
const record = value => value !== null && typeof value === 'object' &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

function supportedQuery(args) {
  return record(args) && nonempty(args.pattern) && (args.i === undefined || typeof args.i === 'string') &&
    (args.path == null || (nonempty(args.path) && !args.path.includes('://'))) &&
    optionalBoolean(args.case) && optionalBoolean(args.gitignore) &&
    optionalSkip(args.skip) &&
    Object.keys(args).every(key => fields.has(key)) && !sensitive(args.pattern) &&
    (!args.path || !sensitive(args.path)) && (!args.i || !sensitive(args.i));
}

// Benign intent changes are not changes to the actual query. No regex rewriting.
const keyOf = args => JSON.stringify([args.pattern, args.path, args.case, args.gitignore, args.skip]);

export function queryKey(args) {
  if (supportedQuery(args)) return keyOf(args);
}

function markerFor(args) {
  const query = JSON.stringify({
    pattern: args.pattern, path: args.path ?? '.', case: args.case ?? undefined,
    gitignore: args.gitignore ?? undefined, skip: args.skip ?? undefined,
  }).replace(/[\x7f-\x9f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g,
    ch => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return `[Nav Lens: exact duplicate grep ${query}]`;
}

const flagged = value => value !== undefined && value !== false;
const partialNotice = /^[\t ]*(?:\[?(?:output |results? )?truncated\b|binary file |missing paths?:|more than \d+ matches in |cut, \d+ B\. Call ctx_search)/im;

function incomplete(data) {
  return data.isError || data.error || data.errorMessage || data.useless || data.excludeFromContext ||
    data.cancelled || data.aborted || data.success === false || data.exitCode || flagged(data.truncated) ||
    flagged(data.linesTruncated) || flagged(data.truncation) || data.partial || data.incomplete || data.limitReached ||
    flagged(data.fileLimitReached) || flagged(data.perFileLimitReached) || data.matchLimitReached || data.binary || data.missing ||
    (data.missingPaths !== undefined && (!Array.isArray(data.missingPaths) || data.missingPaths.length)) ||
    (data.binaryMatches !== undefined && (!Array.isArray(data.binaryMatches) || data.binaryMatches.length));
}

function singleText(result) {
  const { content } = result;
  if (result.isError !== false || result.parentToolCallId || !Array.isArray(content) || content.length !== 1) return;
  const block = content[0];
  if (block?.type === 'text' && typeof block.text === 'string' && Object.keys(block).length === 2) return block.text;
}

// The call, text and observation are checked separately. Compare the remaining
// evidence, including effective paths, filters, file counts and explicit tags.
const transport = new Set(['toolCallId', 'timestamp', 'id', 'input', 'content', 'durationMs', 'toolName', 'role']);
const ignore = (key, depth) => (depth === 0 && transport.has(key)) || (depth === 1 && key === 'displayContent');

// Never use a workspace name as evidence of search intent. Still compare the
// original, case-preserving paths when deciding whether two scopes are equal.
function relativeToWorkspace(value, cwd) {
  if (typeof cwd !== 'string' || value.length < cwd.length) return value;
  if (value.length > cwd.length && value[cwd.length] !== '/' && value[cwd.length] !== '\\' &&
      !cwd.endsWith('/') && !cwd.endsWith('\\')) return value;
  if (!value.startsWith(cwd)) {
    if (!/^[a-z]:[\\/]/i.test(cwd) ||
        value.slice(0, cwd.length).replaceAll('\\', '/').toLowerCase() !== cwd.replaceAll('\\', '/').toLowerCase()) return value;
  }
  return value.slice(cwd.length);
}

function metadataRejection(data, details, depth = 0) {
  if (depth > 10 || (!Array.isArray(data) && !record(data)) || incomplete(data) ||
      (data.meta !== undefined && !record(data.meta))) return 'repeatIncomplete';
  for (const key in data) {
    if (ignore(key, depth)) continue;
    const value = data[key];
    if (value === undefined) continue;
    if (depth > 0 && !Array.isArray(data) && sensitive(key)) return 'repeatUnsupported';
    if ((typeof value === 'number' && !Number.isFinite(value)) || (key === 'skip' && !optionalSkip(value)) ||
        ((key === 'case' || key === 'gitignore') && !optionalBoolean(value))) return 'repeatIncomplete';
    if (key === 'cwd' || key === 'scopePath' || key === 'searchPath' || key === 'tag' || key === 'revision') {
      if (!nonempty(value)) return 'repeatIncomplete';
      if (key === 'cwd' && data === details) continue;
    }
    if (typeof value === 'string') {
      if (sensitive(relativeToWorkspace(value, details?.cwd))) return 'repeatUnsupported';
    } else if (value !== null && typeof value === 'object') {
      const rejection = metadataRejection(value, details, depth + 1);
      if (rejection) return rejection;
    } else if (value !== null && typeof value !== 'boolean' && typeof value !== 'number') {
      return 'repeatIncomplete';
    }
  }
}

function sameEvidence(a, b, depth = 0) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b) ||
      (Array.isArray(a) && a.length !== b.length)) return false;
  for (const key in a) {
    if (!ignore(key, depth) && !sameEvidence(a[key], b[key], depth + 1)) return false;
  }
  for (const key in b) {
    if (!ignore(key, depth) && b[key] !== undefined && !Object.hasOwn(a, key)) return false;
  }
  return true;
}

function codeMatches({ files, fileCount, fileMatches, matchCount, truncated }) {
  if (truncated !== false || !Number.isSafeInteger(matchCount) || !Array.isArray(files) ||
      !files.length || matchCount < files.length || (fileCount !== undefined && fileCount !== files.length)) return false;
  for (const file of files) if (!isCodePath(file)) return false;
  const remaining = files.length > 1 && new Set(files);
  if (remaining && remaining.size !== files.length) return false;
  if (fileMatches === undefined) return true;
  if (!Array.isArray(fileMatches) || fileMatches.length !== files.length) return false;
  let total = 0;
  for (const match of fileMatches) {
    if (!Number.isSafeInteger(match?.count) || match.count <= 0 ||
        (remaining ? !remaining.delete(match.path) : match.path !== files[0])) return false;
    total += match.count;
  }
  return total === matchCount;
}

// The event and context paths share a single admission gate. Reuse an already
// inspected text only inside this request; metadata must still be checked anew.
function inspect(args, result, metrics, seen) {
  if (!supportedQuery(args)) return 'repeatUnsupported';
  if (args.pattern.length + (args.path?.length ?? 1) > maxMarkerBytes) return 'repeatSize';
  const key = seen && keyOf(args);
  if (seen && result.input !== undefined && result.input !== args && queryKey(result.input) !== key) return 'repeatUnsupported';
  const previous = seen?.get(key);
  const text = singleText(result);
  const rejection = metadataRejection(result, result.details);
  if (rejection === 'repeatUnsupported') return rejection;
  if (metrics && !metrics.code) return 'repeatNonCode';
  if (rejection || !text || !record(result.details) || !codeMatches(result.details)) return 'repeatIncomplete';
  // One UTF-16 code unit needs at most three UTF-8 bytes. Bound both paths
  // before comparing, measuring or scanning a potentially huge result body.
  if (text.length < minBytes / 3 || text.length > maxBytes) return 'repeatSize';
  const repeated = previous && text === previous.text;
  const size = metrics?.bytes ?? (repeated ? previous.size : Buffer.byteLength(text));
  if (!Number.isSafeInteger(size) || size < minBytes || size > maxBytes) return 'repeatSize';
  if (!repeated && sensitive(text)) return 'repeatUnsupported';
  if (!repeated && (!/\S/.test(text) || partialNotice.test(text))) return 'repeatIncomplete';
  const marker = previous?.marker ?? markerFor(args);
  const markerBytes = previous?.markerBytes ?? Buffer.byteLength(marker);
  if (markerBytes > maxMarkerBytes || markerBytes >= size) return 'repeatSize';
  if (seen) return { key, text, result, size, marker, markerBytes };
}

// Admission applies to originals too; only the controller knows which are repeats.
export function repeatRejection(event, metrics) {
  return inspect(event.input, event, metrics);
}

function companion(call, result) {
  const args = call.arguments, text = singleText(result);
  if (!record(args) || (args.i !== undefined && typeof args.i !== 'string') || !text ||
      incomplete(result) || partialNotice.test(text)) return false;
  const { details } = result;
  if (details !== undefined && (!record(details) || incomplete(details) ||
      (details.meta !== undefined && (!record(details.meta) || incomplete(details.meta))))) return false;
  if (call.name === 'read') return nonempty(args.path) && Object.keys(args).every(key => readFields.has(key));
  return call.name === 'glob' && (args.path == null || nonempty(args.path)) &&
    optionalBoolean(args.hidden) && optionalBoolean(args.gitignore) &&
    (args.limit == null || (Number.isSafeInteger(args.limit) && args.limit > 0)) &&
    Object.keys(args).every(key => globFields.has(key));
}

// Validate the whole batch before projecting or attributing even its first result.
function batch(message, messages, first, end, seen) {
  if (first === end || !Array.isArray(message.content) || incomplete(message) ||
      ['error', 'aborted', 'length'].includes(message.stopReason)) return;
  const calls = new Map();
  for (const part of message.content) {
    if ((part?.type === 'text' && typeof part.text === 'string') || part?.type === 'thinking') continue;
    if (part?.type !== 'toolCall' || !nonempty(part.id) || calls.has(part.id) || incomplete(part)) return;
    calls.set(part.id, part);
  }
  if (calls.size !== end - first) return;
  const queries = [];
  for (let j = first; j < end; j++) {
    const result = messages[j];
    const call = calls.get(result.toolCallId);
    if (!call || call.name !== result.toolName) return;
    calls.delete(call.id);
    if (call.name !== 'grep') {
      if (!companion(call, result)) return;
      continue;
    }
    const query = inspect(call.arguments, result, undefined, seen);
    if (typeof query === 'string') return; // Reject this batch, including previously validated siblings.
    query.call = call;
    query.message = message;
    query.index = j;
    queries.push(query);
  }
  return queries;
}

// Derive the projection from this request alone. No cross-request text or hash cache.
export function project(messages, assist, eligible, presented) {
  let output = messages, duplicates = 0, bytes = 0;
  const matches = [], seen = new Map();
  const events = eligible && new Set();
  for (let index = 0; index < messages.length;) {
    const message = messages[index++];
    if (message?.role !== 'assistant') { seen.clear(); continue; }
    const first = index;
    while (messages[index]?.role === 'toolResult') index++;
    const queries = batch(message, messages, first, index, seen);
    if (!queries) { seen.clear(); continue; }
    // Resolve every member before committing a fold. A replayed observation or
    // an unverified sibling cannot serve as evidence anywhere in this batch.
    let authorized = true;
    if (eligible) for (const query of queries) {
      const { result, key, text } = query;
      const event = eligible(message.timestamp, result.toolCallId, key, text, result);
      if (!nonempty(event?.id) || !nonempty(event.revision) || events.has(event.id)) {
        authorized = false;
        continue;
      }
      events.add(event.id);
      query.id = event.id;
      query.revision = event.revision;
    }
    if (!authorized) seen.clear();
    for (const query of queries) {
      const { result, key, text, marker, index: j } = query;
      const previous = seen.get(key);
      const duplicate = previous !== undefined && previous.text === text && previous.revision === query.revision &&
        previous.call.tag === query.call.tag && previous.call.revision === query.call.revision &&
        previous.message.tag === message.tag && previous.message.revision === message.revision &&
        sameEvidence(previous.result, result);
      presented?.(message.timestamp, result.toolCallId, key, text, duplicate, result);
      if (!authorized) continue;
      if (!duplicate) { seen.set(key, query); continue; }
      const saved = query.size - query.markerBytes;
      duplicates++;
      bytes += saved;
      matches.push({ id: query.id, bytes: saved });
      if (!assist) continue;
      if (output === messages) output = messages.slice();
      output[j] = { ...result, content: [{ type: 'text', text: marker }] };
    }
  }
  return { messages: output, duplicates, bytes, matches };
}
