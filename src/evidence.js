import { createHash } from 'node:crypto';

// A toolCallId alone is not unique across turns, sessions, or providers. Require
// a complete assistant batch, its actual replies and a single unambiguous owner.
export function visible(messages, stamp, id) {
  if (!Array.isArray(messages) || !id) return;
  const start = messages.findLastIndex(m => m?.role === 'user') + 1;
  let found, ordinal = 0;
  // Number all visible results, but never borrow evidence from a previous task.
  for (let i = 0; i < start; i++) if (messages[i]?.role === 'toolResult') ordinal++;
  for (let i = start; i < messages.length; i++) {
    const turn = messages[i];
    if (turn?.role === 'toolResult') {
      if (turn.toolCallId === id) return;
      ordinal++;
      continue;
    }
    if (turn?.role !== 'assistant' || !Array.isArray(turn.content)) continue;
    const call = turn.content.find(p => p?.type === 'toolCall' && p.id === id);
    if (!call) continue;
    if (found || (stamp != null && stamp !== turn.timestamp) || !Number.isFinite(turn.timestamp) ||
        turn.isError || turn.aborted || ['aborted', 'length', 'error'].includes(turn.stopReason)) return;
    const calls = new Map();
    for (const part of turn.content) {
      if (part?.type === 'text' || part?.type === 'thinking') continue;
      if (part?.type !== 'toolCall' || !part.id || !part.name || part.partial || calls.has(part.id)) return;
      calls.set(part.id, part.name);
    }
    while (messages[i + 1]?.role === 'toolResult') {
      const result = messages[++i];
      ordinal++;
      if (!calls.has(result.toolCallId) || calls.get(result.toolCallId) !== result.toolName ||
          result.parentToolCallId || result.excludeFromContext || !Array.isArray(result.content)) return;
      calls.delete(result.toolCallId);
      if (result.toolCallId === id) found = { call, result, ordinal };
    }
    if (calls.size) return;
  }
  return found;
}

// Ephemeral only. displayContent is a separate TUI rendering omitted by OMP.
export function fingerprint(input, result) {
  // OMP materializes absent error details as {} when constructing history.
  const details = result.toolName === 'read' && result.isError && result.details === undefined ? {} : result.details;
  return createHash('sha256').update(JSON.stringify([input, result.toolName, result.isError,
    result.content, details, result.tag, result.revision, result.scope],
  (name, value) => name === 'displayContent' ? undefined : value)).digest('hex');
}
