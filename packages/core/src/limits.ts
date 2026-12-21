import { inflateRawSync } from 'node:zlib';
import { PUSH_MAX_BYTES } from '@yacrag/shared';

/**
 * Largest document a connector downloads or reads, in bytes. Same as the push/agent upload limit (25 MB); the
 * instance sets its own with `MAX_DOCUMENT_MB`.
 */
export const DEFAULT_MAX_DOCUMENT_BYTES = PUSH_MAX_BYTES;

const mb = (n: number) => (n / 1024 / 1024).toFixed(1);

/** A document over the size limit: skipped with this message, the run goes on. */
export class DocumentTooLargeError extends Error {
  constructor(
    readonly label: string,
    readonly size: number,
    readonly max: number,
    /** The size is a lower bound: reading stopped at the limit. */
    readonly partial = false,
  ) {
    super(
      `Dokument zu groß, übersprungen: ${label} (${partial ? 'mehr als ' : ''}${mb(size)} MB, Grenze ${mb(max)} MB)`,
    );
    this.name = 'DocumentTooLargeError';
  }
}

/** Collects a byte stream up to `max` bytes; one byte more ends the stream (the iterator's `return` cancels it). */
export async function collectLimited(chunks: AsyncIterable<Uint8Array>, max: number, label: string): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  let n = 0;
  for await (const c of chunks) {
    n += c.byteLength;
    if (n > max) throw new DocumentTooLargeError(label, n, max, true);
    parts.push(c);
  }
  return Buffer.concat(parts, n);
}

/* ------------------------------------------------------------- ZIP ---- */

/** Limits for ZIP containers (docx, xlsx, pptx) before any extractor opens them. */
export const ZIP_LIMITS = {
  maxEntries: 10_000,
  /** Sum of all uncompressed entries. */
  maxUncompressedBytes: 200 * 1024 * 1024,
  /** Compression ratio an entry of at least `ratioMinBytes` may have. */
  maxRatio: 100,
  ratioMinBytes: 5 * 1024 * 1024,
};

/** A ZIP container that is broken or would unpack to too much (zip bomb). */
export class UnsafeArchiveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeArchiveError';
  }
}

const SIG_EOCD = 0x06054b50;
const SIG_EOCD64_LOCATOR = 0x07064b50;
const SIG_EOCD64 = 0x06064b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;
const MAX32 = 0xffffffff;

/**
 * Reads the central directory of a ZIP and refuses it when it has too many entries, unpacks to more than the
 * limit, or has an absurd compression ratio. Every entry is also inflated once with an output cap of its declared
 * size, because the sizes in the directory may lie. Throws `UnsafeArchiveError`.
 */
export function checkZip(buf: Buffer, limits = ZIP_LIMITS): { entries: number; uncompressed: number } {
  try {
    return walkZip(buf, limits);
  } catch (e) {
    if (e instanceof UnsafeArchiveError) throw e;
    throw new UnsafeArchiveError(`ZIP-Archiv beschädigt: ${(e as Error).message}`);
  }
}

function walkZip(buf: Buffer, limits: typeof ZIP_LIMITS) {
  if (buf.length < 22) throw new UnsafeArchiveError('Kein ZIP-Archiv');
  let eocd = -1;
  for (let i = buf.length - 22, stop = Math.max(0, buf.length - 22 - 0xffff); i >= stop; i--) {
    if (buf.readUInt32LE(i) === SIG_EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new UnsafeArchiveError('ZIP: Zentralverzeichnis fehlt');
  let count = buf.readUInt16LE(eocd + 10);
  let cdSize = buf.readUInt32LE(eocd + 12);
  let cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdSize === MAX32 || cdOffset === MAX32) {
    const loc = eocd - 20;
    if (loc < 0 || buf.readUInt32LE(loc) !== SIG_EOCD64_LOCATOR) throw new UnsafeArchiveError('ZIP64: Locator fehlt');
    const z = Number(buf.readBigUInt64LE(loc + 8));
    if (buf.readUInt32LE(z) !== SIG_EOCD64) throw new UnsafeArchiveError('ZIP64: Verzeichnisende fehlt');
    count = Number(buf.readBigUInt64LE(z + 32));
    cdSize = Number(buf.readBigUInt64LE(z + 40));
    cdOffset = Number(buf.readBigUInt64LE(z + 48));
  }
  if (count > limits.maxEntries)
    throw new UnsafeArchiveError(`ZIP: zu viele Einträge (${count}, Grenze ${limits.maxEntries})`);
  const end = cdOffset + cdSize;
  if (end > buf.length) throw new UnsafeArchiveError('ZIP: Zentralverzeichnis außerhalb der Datei');

  let total = 0;
  let n = 0;
  for (let p = cdOffset; p + 46 <= end && buf.readUInt32LE(p) === SIG_CENTRAL;) {
    if (++n > limits.maxEntries) throw new UnsafeArchiveError(`ZIP: zu viele Einträge (Grenze ${limits.maxEntries})`);
    const method = buf.readUInt16LE(p + 10);
    let csize = buf.readUInt32LE(p + 20);
    let usize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    let local = buf.readUInt32LE(p + 42);
    if (usize === MAX32 || csize === MAX32 || local === MAX32) {
      // ZIP64 extra field: only the fields that are 0xFFFFFFFF above, in this order.
      for (let e = p + 46 + nameLen, eEnd = e + extraLen; e + 4 <= eEnd;) {
        const id = buf.readUInt16LE(e);
        const len = buf.readUInt16LE(e + 2);
        if (id === 0x0001) {
          let q = e + 4;
          if (usize === MAX32) {
            usize = Number(buf.readBigUInt64LE(q));
            q += 8;
          }
          if (csize === MAX32) {
            csize = Number(buf.readBigUInt64LE(q));
            q += 8;
          }
          if (local === MAX32) local = Number(buf.readBigUInt64LE(q));
          break;
        }
        e += 4 + len;
      }
    }
    total += usize;
    if (total > limits.maxUncompressedBytes)
      throw new UnsafeArchiveError(`ZIP entpackt zu groß (über ${mb(limits.maxUncompressedBytes)} MB)`);
    if (usize >= limits.ratioMinBytes && usize > csize * limits.maxRatio)
      throw new UnsafeArchiveError(`ZIP: Kompressionsrate über ${limits.maxRatio}:1`);
    verifyEntry(buf, local, csize, usize, method);
    p += 46 + nameLen + extraLen + commentLen;
  }
  return { entries: n, uncompressed: total };
}

/** Inflates one entry with an output cap of its declared size: a lying directory fails here, not in JSZip. */
function verifyEntry(buf: Buffer, local: number, csize: number, usize: number, method: number) {
  if (buf.readUInt32LE(local) !== SIG_LOCAL) throw new UnsafeArchiveError('ZIP: Eintrag fehlt');
  const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
  if (start + csize > buf.length) throw new UnsafeArchiveError('ZIP: Eintrag außerhalb der Datei');
  if (method === 0) {
    if (csize !== usize) throw new UnsafeArchiveError('ZIP: Größenangabe falsch');
    return;
  }
  if (method !== 8) return; // JSZip knows only STORE and DEFLATE and refuses the rest itself.
  try {
    inflateRawSync(buf.subarray(start, start + csize), { maxOutputLength: usize + 1 });
  } catch (e) {
    if ((e as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE')
      throw new UnsafeArchiveError('ZIP: Eintrag größer als angegeben');
    throw e;
  }
}
