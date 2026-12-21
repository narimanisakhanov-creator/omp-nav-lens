import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';

// A revision is local to one actual grep completion. Never reopen files on a context replay.
const maxBytes = 256 * 1024;
const maxFiles = 16;
const statOptions = /** @type {const} */ ({ bigint: true });
const readFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

function sameFile(a, b) {
  return b.isFile() && a.dev === b.dev && a.ino === b.ino && a.size === b.size &&
    a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

export function fileRevision(cwd, { files, cwd: searchedFrom }) {
  if (!cwd || !isAbsolute(cwd) || /^[\\/]{2}/.test(cwd) || (searchedFrom != null && searchedFrom !== cwd) ||
      !files.length || files.length > maxFiles) return;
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
      remaining -= size;
      const fd = openSync(path, readFlags);
      try {
        if (relative(path, realpathSync.native(path)) || !sameFile(before, fstatSync(fd, statOptions))) return;
        hash.update(`${before.dev}:${before.ino}:${before.mtimeNs}:${before.ctimeNs}:${size}:`);
        // Bound both memory and I/O even if a file grows after lstat. Only the digest survives.
        buffer ??= Buffer.allocUnsafe(Math.min(32768, Math.max(4096, size)));
        for (let left = size; left > 0;) {
          const bytes = readSync(fd, buffer, 0, Math.min(buffer.length, left), null);
          if (!bytes) return;
          hash.update(buffer.subarray(0, bytes));
          left -= bytes;
        }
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
