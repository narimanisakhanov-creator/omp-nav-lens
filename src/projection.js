import { Buffer } from 'node:buffer';
import { isCodePath } from './stats.js';

const marker = '[Nav Lens: exact duplicate of the same grep result in this request.]';
const markerBytes = Buffer.byteLength(marker);
const minBytes = 768;
const maxBytes = 16384;
const readOnly = new Set(['read', 'grep', 'glob']);
const fields = new Set(['pattern', 'path', 'case', 'gitignore', 'skip', 'i']);

function queryKey(args) {
  if (!args || typeof args.pattern !== 'string' || !args.pattern ||
      (args.path != null && (typeof args.path !== 'string' || args.path.includes('://'))) ||
      Object.keys(args).some(key => !fields.has(key))) return;
  // Match actual search options, not the free-text intent label. No regex rewriting.
  return JSON.stringify([args.pattern, args.path, args.case, args.gitignore, args.skip]);
}

function completeText(result) {
  const { details, content } = result;
  if (result.isError !== false || result.useless || result.excludeFromContext ||
      details?.truncated !== false || !(details.matchCount > 0) || details.truncation ||
      details.meta?.truncation || details.missingPaths?.length || details.binaryMatches?.length ||
      !Array.isArray(details.files) || !details.files.length || !details.files.every(isCodePath) ||
      !Array.isArray(content) || content.length !== 1 || content[0]?.type !== 'text' ||
      typeof content[0].text !== 'string' || Object.keys(content[0]).length !== 2) return;
  return content[0].text;
}

// Derive the projection from this request alone. No cross-request text or hash cache.
export function project(messages, assist, eligible) {
  let output = messages, duplicates = 0, bytes = 0;
  const matches = [], seen = new Map();
  // Require a complete, unambiguous batch. Providers can reuse IDs in later turns.
  for (let index = 0; index < messages.length;) {
    const message = messages[index++];
    if (message.role !== 'assistant' || !Array.isArray(message.content)) {
      seen.clear();
      continue;
    }
    const calls = new Map();
    let safe = true;
    for (const part of message.content) {
      if (part.type !== 'toolCall') continue;
      if (!readOnly.has(part.name) || !part.id || calls.has(part.id)) safe = false;
      calls.set(part.id, part);
    }
    const first = index;
    while (messages[index]?.role === 'toolResult') index++;
    if (!safe || !calls.size || calls.size !== index - first) {
      seen.clear();
      continue;
    }
    const queries = [];
    for (let j = first; j < index; j++) {
      const result = messages[j];
      const call = calls.get(result.toolCallId);
      if (!call || call.name !== result.toolName) { safe = false; break; }
      calls.delete(call.id);
      if (call.name === 'grep') queries.push([j, queryKey(call.arguments)]);
    }
    if (!safe) { seen.clear(); continue; }
    for (const [j, key] of queries) {
      const result = messages[j];
      if (!key) { seen.clear(); continue; }
      const text = completeText(result);
      const size = text && text.length >= minBytes / 3 && text.length <= maxBytes ? Buffer.byteLength(text) : 0;
      if (size < minBytes || size > maxBytes) { seen.delete(key); continue; }
      if (seen.get(key) !== text) { seen.set(key, text); continue; }
      const id = eligible?.(message.timestamp, result.toolCallId);
      if (eligible && !id) continue;
      duplicates++;
      bytes += size - markerBytes;
      matches.push({ id, bytes: size - markerBytes });
      if (!assist) continue;
      if (output === messages) output = messages.slice();
      output[j] = { ...result, content: [{ type: 'text', text: marker }] };
    }
  }
  return { messages: output, duplicates, bytes, matches };
}
