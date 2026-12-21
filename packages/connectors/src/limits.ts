import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { DocumentTooLargeError } from '@yacrag/core';
import type { DomainRules } from './net-guard.ts';

/** Limits a connector enforces while reading documents; defaults from `@yacrag/core` (25 MB). */
export interface ConnectorLimits {
  maxDocumentBytes?: number;
  /** Only public addresses: the source was set up by a workspace admin (see `net-guard.ts`). */
  publicOnly?: boolean;
  /** Domain lists of the super admin for `publicOnly` sources (read once per run). */
  domains?: () => Promise<DomainRules>;
}

/**
 * Reads a regular file of at most `max` bytes: size checked with `fstat` before reading, and the read stops one
 * byte after that size in case the file grows meanwhile. `O_NONBLOCK` keeps a FIFO from blocking the open (it is
 * then refused as no regular file); `noFollow` refuses a symlink as the last path part.
 */
export async function readFileLimited(
  path: string,
  max: number,
  label: string,
  opts: { noFollow?: boolean } = {},
): Promise<Buffer> {
  const fh = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | (opts.noFollow ? constants.O_NOFOLLOW : 0));
  try {
    const s = await fh.stat();
    if (!s.isFile()) throw new Error(`${label}: keine reguläre Datei`);
    if (s.size > max) throw new DocumentTooLargeError(label, s.size, max);
    // One byte more than expected tells a file that grew since fstat.
    const buf = Buffer.allocUnsafe(s.size + 1);
    let n = 0;
    while (n < buf.length) {
      const { bytesRead } = await fh.read(buf, n, buf.length - n, n);
      if (!bytesRead) break;
      n += bytesRead;
    }
    if (n > s.size) {
      if (n > max) throw new DocumentTooLargeError(label, n, max, true);
      throw new Error(`${label}: Datei ändert sich beim Lesen`);
    }
    return buf.subarray(0, n);
  } finally {
    await fh.close();
  }
}
