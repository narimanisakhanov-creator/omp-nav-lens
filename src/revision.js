import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';

// A revision belongs to a completed operation. Adaptive read evidence must also
// match the bytes returned by the host, not just two later snapshots of a file.
const maxBytes = 256 * 1024;
const maxFiles = 16;
const statOptions = /** @type {const} */ ({ bigint: true });
const readFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

function sameFile(a, b) {
  return b.isFile() && a.dev === b.dev && a.ino === b.ino && a.size === b.size &&
    a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

export function fileRevision(cwd, details, expectedText) {
  return revision(cwd, details, expectedText, !details.raw);
}

export function grepRevision(cwd, details, text) {
  const { files, fileMatches, matchCount, fileCount, truncated } = details ?? {};
  if (!Array.isArray(files) || !files.length || files.length > maxFiles ||
      (fileCount !== undefined && fileCount !== files.length) || truncated !== false ||
      !Number.isSafeInteger(matchCount) || matchCount < files.length ||
      typeof text !== 'string' || !text || text.length > maxBytes || Buffer.byteLength(text) > maxBytes ||
      /[\uD800-\uDFFF]/u.test(text)) return;
  // Legacy unnumbered results have no trustworthy offsets. Require the exact
  // file, including its final newline, unlike the non-raw read projection.
  if (fileMatches === undefined) {
    if (files.length !== 1 || typeof files[0] !== 'string' || /^(?:#+ |\*?\d+\|)/m.test(text)) return;
    return revision(cwd, details, text, false);
  }
  if (!Array.isArray(fileMatches) || fileMatches.length !== files.length ||
      new Set(files).size !== files.length || text.includes('\r')) return;
  const sections = new Map();
  let total = 0;
  for (const match of fileMatches) {
    if (typeof match?.path !== 'string' || !files.includes(match.path) || sections.has(match.path) ||
        !Number.isSafeInteger(match.count) || match.count <= 0) return;
    sections.set(match.path, { hits: match.count, lines: [] });
    total += match.count;
  }
  if (total !== matchCount || !parseGrep(text, sections)) return;
  return revision(cwd, details, undefined, false, sections);
}

// Headers select only paths already supplied by the host, never disk targets.
function parseGrep(text, sections) {
  let dir = '', section, gap = false, separator = false;
  if (sections.size === 1 && !text.startsWith('# ')) section = sections.values().next().value;
  for (const row of text.split('\n')) {
    if (row.startsWith('# ') || row.startsWith('## ')) {
      if (gap || (section && section.hits)) return false;
      if (row.startsWith('# ')) {
        if (dir && !section) return false;
        dir = '';
        if (row.endsWith('/')) {
          dir = row.slice(2);
          section = undefined;
          continue;
        }
        section = sections.get(row.slice(2));
      } else {
        if (!dir) return false;
        section = sections.get(dir + row.slice(3));
      }
      if (!section || section.lines.length) return false;
      separator = false;
      continue;
    }
    if (!section || separator) return false;
    const previous = section.lines.at(-1)?.number;
    if (!row || row === '...') {
      if (!previous || gap) return false;
      gap = row === '...';
      separator = !row;
      continue;
    }
    const prefix = /^(\*?)([1-9]\d*)\|/.exec(row);
    if (!prefix) return false;
    const number = Number(prefix[2]);
    if (number > maxBytes || (previous && (gap ? number <= previous + 1 : number !== previous + 1))) return false;
    if (prefix[1] && --section.hits < 0) return false;
    section.lines.push({ number, text: row.slice(prefix[0].length) });
    gap = false;
  }
  return section && !separator && !gap && [...sections.values()].every(item => item.hits === 0);
}

function matchesLines(buffer, lines) {
  let start = 0, number = 1;
  for (const line of lines) {
    while (number < line.number) {
      const end = buffer.indexOf(10, start);
      if (end < 0) return false;
      start = end + 1;
      number++;
    }
    if (start >= buffer.length) return false;
    const newline = buffer.indexOf(10, start);
    let end = newline < 0 ? buffer.length : newline;
    if (newline > start && buffer[newline - 1] === 13) end--;
    if (!buffer.subarray(start, end).equals(Buffer.from(line.text))) return false;
    start = end === buffer.length ? end : newline + 1;
    number++;
  }
  return true;
}

function revision(cwd, { files, cwd: searchedFrom }, expectedText, allowNewline, sections = undefined) {
  if (!cwd || !isAbsolute(cwd) || /^[\\/]{2}/.test(cwd) || (searchedFrom != null && searchedFrom !== cwd) ||
      !files.length || files.length > maxFiles) return;
  let expected;
  if (expectedText !== undefined) {
    if (files.length !== 1 || typeof expectedText !== 'string' || Buffer.byteLength(expectedText) > maxBytes) return;
    expected = Buffer.from(expectedText);
  }
  const hash = createHash('sha256');
  hash.update(JSON.stringify([cwd, files]));
  let remaining = maxBytes, buffer;
  try {
    // Resolve the host root once (including a Windows 8.3 spelling). Check opened
    // targets against that root, not a path supplied in the tool arguments.
    const root = realpathSync.native(cwd);
    if (/^[\\/]{2}/.test(root) || !lstatSync(cwd).isDirectory()) return;
    for (const file of files) {
      // Only local regular files reached under the host's working directory. Never follow a
      // junction, a relative escape, a Windows stream/device or a tool-supplied absolute path.
      if (isAbsolute(file) || /[:\0]/.test(file) || (process.platform !== 'win32' && file.includes('\\'))) return;
      const parts = file.split(/[\\/]/);
      let path = root;
      for (const part of parts) {
        if (!part || part === '.' || part === '..' || /[. ]$/.test(part) ||
            /^(?:aux|con|prn|nul|com\d|lpt\d)(?:\.|$)/i.test(part)) return;
        if (path !== root && !lstatSync(path).isDirectory()) return;
        path = join(path, part);
      }
      const before = lstatSync(path, statOptions);
      if (!before.isFile() || !before.ino || before.nlink !== 1n || before.size <= 0n || before.size > remaining) return;
      const size = Number(before.size);
      if (expected && size !== expected.length) {
        // Non-raw OMP can strip one final newline. No other normalisation.
        const tail = size - expected.length;
        if (!allowNewline || (tail !== 1 && tail !== 2)) return;
        expected = Buffer.concat([expected, Buffer.from(tail === 1 ? '\n' : '\r\n')]);
      }
      remaining -= size;
      const fd = openSync(path, readFlags);
      try {
        if (relative(path, realpathSync.native(path)) || !sameFile(before, fstatSync(fd, statOptions))) return;
        hash.update(`${before.dev}:${before.ino}:${before.mtimeNs}:${before.ctimeNs}:${size}:`);
        // Bound both memory and I/O even if a file grows after lstat. Only the digest survives.
        // Keep numbered evidence in the same bounded buffer we hash. A short
        // read can split a line or UTF-8 character, so check only once complete.
        if (sections) {
          if (!buffer || buffer.length < size) buffer = Buffer.allocUnsafe(size);
        } else buffer ??= Buffer.allocUnsafe(Math.min(32768, Math.max(4096, size)));
        for (let left = size; left > 0;) {
          const offset = sections ? size - left : 0;
          const bytes = readSync(fd, buffer, offset, Math.min(buffer.length, left), null);
          if (!bytes) return;
          const chunk = buffer.subarray(offset, offset + bytes);
          if (expected && !chunk.equals(expected.subarray(size - left, size - left + bytes))) return;
          hash.update(chunk);
          left -= bytes;
        }
        if (sections && !matchesLines(buffer.subarray(0, size), sections.get(file).lines)) return;
        if (!sameFile(before, fstatSync(fd, statOptions))) return;
      } finally { closeSync(fd); }
    }
    return hash.digest('hex');
  } catch (error) {
    // A vanished or inaccessible match is not a storage failure. Programming errors still
    // reach the controller's normal fault handler, which disables assist.
    if (!error?.syscall && error?.code !== 'ERR_ACCESS_DENIED') throw error;
  }
}
