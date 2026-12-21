import { fileTypeFromBuffer } from 'file-type';
import type { Filetype } from '@yacrag/shared';
import { EXT, MIME_ALIASES, isText } from './detect.ts';
import { UnsafeArchiveError, checkZip } from './limits.ts';

/**
 * File validation: every file is checked before anything stores or parses it. A file with any finding is blocked;
 * there is no "clean up and import anyway" (docs/plans/file-validation_plan.md).
 *
 * Phase 1 checks: the real type from the content (magic bytes via `file-type`, OOXML via its content types), that
 * it is a supported type, that extension and declared MIME type agree with it, ZIP limits, and encryption.
 */

export interface Finding {
  /** Stable code, e.g. `pdf.encrypted`, `type.mismatch`. */
  code: string;
  /** German text for the processing log and the API (like every server message, see error-messages.ts). */
  message: string;
}

export interface Validation {
  verdict: 'clean' | 'blocked';
  /** The type the pipeline works with; `other` when the content is no supported type. */
  filetype: Filetype;
  /** MIME type found in the content (`file-type`), null for text. */
  detectedMime: string | null;
  findings: Finding[];
}

/** Thrown where a blocked file must stop a request (push, upload). */
export class BlockedFileError extends Error {
  constructor(readonly validation: Validation) {
    super(blockedMessage(validation));
    this.name = 'BlockedFileError';
  }
}

/** One line for logs and the processing message: `Blockiert: <first finding>` (+ how many more). */
export function blockedMessage(v: Validation): string {
  const [first, ...rest] = v.findings;
  return `Blockiert: ${first?.message ?? 'unbekannter Grund'}${rest.length ? ` (+${rest.length} weitere)` : ''}`;
}

/** `file-type` extensions → the pipeline's file type. ISO media (m4a, mov) goes the same way as mp4. */
const BINARY: Record<string, Filetype> = {
  pdf: 'pdf',
  png: 'png',
  apng: 'png',
  jpg: 'jpg',
  gif: 'gif',
  webp: 'webp',
  mp3: 'mp3',
  mp4: 'mp4',
  m4a: 'mp4',
  m4v: 'mp4',
  mov: 'mp4',
  docx: 'docx',
  xlsx: 'xlsx',
  pptx: 'pptx',
};

/**
 * Types with a long, specific signature at offset 0: when found, the content is that type even if it reads as text
 * (an all-ASCII PDF). Short signatures (`BM` bmp, `MZ` exe, `ID3` mp3, `GIF8`) also start ordinary text.
 */
const STRONG = new Set([
  'pdf',
  'png',
  'apng',
  'webp',
  'mp4',
  'm4a',
  'm4v',
  'mov',
  'docx',
  'xlsx',
  'pptx',
  'zip',
  'cfb',
]);

const MACRO_OFFICE = new Set(['docm', 'dotm', 'xlsm', 'xltm', 'xlam', 'pptm', 'potm', 'ppsm', 'ppam']);
const ARCHIVES = new Set([
  'zip',
  'rar',
  '7z',
  'gz',
  'bz2',
  'xz',
  'tar',
  'zst',
  'lz',
  'lzh',
  'cab',
  'arj',
  'Z',
  'ar',
  'rpm',
  'deb',
  'dmg',
  'iso',
]);
const EXECUTABLES = new Set(['exe', 'elf', 'macho', 'class', 'dex', 'wasm', 'msi', 'apk', 'jar', 'crx', 'xpi']);

/** Declared MIME types that say nothing about the content. */
const GENERIC_MIME = new Set([
  '',
  'application/octet-stream',
  'binary/octet-stream',
  'application/binary',
  'application/unknown',
  'application/x-download',
  'application/force-download',
  'application/download',
]);

/** Extensions blocked whatever the content: SVG can carry script, and we never treat it as an image. */
const BLOCKED_EXT = new Set(['svg', 'svgz']);

const extOf = (name: string) => {
  const base = name.split(/[\\/]/).pop() ?? '';
  const i = base.lastIndexOf('.');
  return i > 0 ? base.slice(i + 1).toLowerCase() : '';
};

/** Both sides name the same type; text types (md, txt, html, csv) agree with each other. */
const compatible = (a: Filetype, b: Filetype) => a === b || (isText(a) && isText(b));

/** `EncryptedPackage` as UTF-16LE: the stream name of a password-protected OOXML file inside its CFB wrapper. */
const ENCRYPTED_PACKAGE = Buffer.from('EncryptedPackage', 'utf16le');

const PDF_DELIM = new Set([0x20, 0x0a, 0x0d, 0x09, 0x0c, 0x00, 0x2f, 0x3c, 0x3e, 0x5b, 0x5d, 0x28, 0x29]);

/** A name `/Encrypt` (exactly, not `/EncryptMetadata`), also written with `#xx` escapes like `/Encr#79pt`. */
export function pdfHasEncrypt(body: Buffer): boolean {
  for (let i = body.indexOf('/Encrypt'); i >= 0; i = body.indexOf('/Encrypt', i + 8)) {
    const next = body[i + 8];
    if (next === undefined || PDF_DELIM.has(next)) return true;
  }
  // Escaped names: decode every name that contains `#` and compare. Works on the bytes (no string of the whole file,
  // which could pass V8's string limit with a large MAX_DOCUMENT_MB); names are short, so the scan is linear.
  for (let i = body.indexOf(0x23); i >= 0; i = body.indexOf(0x23, i + 1)) {
    let start = i;
    while (start > 0 && !PDF_DELIM.has(body[start - 1]!) && i - start < 64) start--;
    if (body[start - 1] !== 0x2f) continue;
    let end = i;
    while (end < body.length && !PDF_DELIM.has(body[end]!) && end - start < 128) end++;
    const decoded = body
      .subarray(start, end)
      .toString('latin1')
      .replace(/#([0-9a-fA-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
    if (decoded === 'Encrypt') return true;
    i = end;
  }
  return false;
}

const isPdfSpace = (c: number) => c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09 || c === 0x0c || c === 0x00;

/** Bytes after the last `%%EOF` that are not white space; -1 if there is no `%%EOF` at all. */
export function pdfTrailingBytes(body: Buffer): number {
  const eof = body.lastIndexOf('%%EOF');
  if (eof < 0) return -1;
  let n = 0;
  for (let i = eof + 5; i < body.length; i++) if (!isPdfSpace(body[i]!)) n++;
  return n;
}

/** Junk tolerated after `%%EOF` (some generators add a stray byte or line); more is data hidden behind the PDF. */
const PDF_TRAILING_MAX = 32;

function checkPdf(body: Buffer, findings: Finding[]) {
  const trailing = pdfTrailingBytes(body);
  if (trailing < 0)
    findings.push({ code: 'pdf.malformed', message: 'PDF ohne Dateiende (%%EOF), beschädigt oder abgeschnitten' });
  else if (trailing > PDF_TRAILING_MAX)
    findings.push({ code: 'pdf.trailing_data', message: `PDF enthält ${trailing} Byte Daten nach dem Dateiende` });
  if (pdfHasEncrypt(body))
    findings.push({
      code: 'pdf.encrypted',
      message: 'PDF ist verschlüsselt oder passwortgeschützt; ohne Schutz speichern und neu hochladen',
    });
}

/**
 * Content that reads as text: no NUL byte and under 1 % other control characters in the first 64 KB. Real images,
 * PDFs with compressed streams, executables and media fail this within their first bytes; text that merely starts
 * with a magic number (`BMW;…` → bmp, `MZ-123` → exe, `ID3 …` → mp3) passes, so `file-type` cannot misread it.
 */
export function looksText(body: Buffer): boolean {
  const n = Math.min(body.length, 64 * 1024);
  let control = 0;
  for (let i = 0; i < n; i++) {
    const c = body[i]!;
    if (c === 0) return false;
    if (c < 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0b && c !== 0x0c && c !== 0x0d && c !== 0x1b) control++;
  }
  return control <= n / 100;
}

/** Starts like an SVG document (optionally after an XML declaration, comments or a doctype). */
function looksSvg(body: Buffer): boolean {
  const head = body
    .subarray(0, 1024)
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .trimStart()
    .toLowerCase();
  if (head.startsWith('<svg')) return true;
  return (
    (head.startsWith('<?xml') || head.startsWith('<!--') || head.startsWith('<!doctype svg')) && head.includes('<svg')
  );
}

/** Which text type a text file is: extension first, then the declared type, then a look at the start. */
function textType(body: Buffer, ext: string, declared: Filetype | undefined, findings: Finding[]): Filetype {
  if (looksSvg(body)) {
    findings.push({ code: 'type.svg', message: 'SVG-Dateien werden nicht importiert' });
    return 'other';
  }
  const byExt = EXT[ext];
  if (byExt && isText(byExt)) return byExt;
  if (declared && isText(declared)) return declared;
  const start = body.subarray(0, 512).toString('utf8').trimStart().toLowerCase();
  return start.startsWith('<!doctype html') || start.startsWith('<html') ? 'html' : 'txt';
}

/**
 * Checks one file. Never throws: a file that cannot even be read is blocked with a finding.
 * `name` is the file name with extension; `declaredMime` the type the source or uploader claimed.
 */
export async function validateFile(body: Buffer, name: string, declaredMime?: string | null): Promise<Validation> {
  const findings: Finding[] = [];
  const ext = extOf(name);
  const declaredRaw = (declaredMime ?? '').split(';')[0]!.trim().toLowerCase();
  // Both come from outside and end up in the message: keep them short.
  const extShown = ext.slice(0, 20);
  const declaredShown = declaredRaw.slice(0, 100);
  const declared = GENERIC_MIME.has(declaredRaw) ? undefined : MIME_ALIASES[declaredRaw];

  if (BLOCKED_EXT.has(ext)) findings.push({ code: 'type.svg', message: 'SVG-Dateien werden nicht importiert' });

  // ZIP containers are opened by `file-type` (content types) and later by the extractors: limits first.
  if (body[0] === 0x50 && body[1] === 0x4b && body[2] === 0x03 && body[3] === 0x04) {
    try {
      checkZip(body);
    } catch (e) {
      const message = e instanceof UnsafeArchiveError ? e.message : `ZIP-Archiv beschädigt: ${(e as Error).message}`;
      findings.push({ code: 'zip.unsafe', message });
      return { verdict: 'blocked', filetype: 'other', detectedMime: 'application/zip', findings };
    }
  }

  let detected: { ext: string; mime: string } | undefined;
  try {
    detected = await fileTypeFromBuffer(body);
  } catch (e) {
    findings.push({ code: 'file.unreadable', message: `Datei nicht lesbar: ${(e as Error).message}`.slice(0, 300) });
    return { verdict: 'blocked', filetype: 'other', detectedMime: null, findings };
  }

  const byExt = EXT[ext];
  let filetype: Filetype;
  if (looksText(body) && (!detected || (byExt ? isText(byExt) : !STRONG.has(detected.ext)))) {
    // Text, unless the extension promises a binary type, or (without a known extension) a strong signature says so.
    filetype = textType(body, ext, declared, findings);
    detected = undefined;
  } else if (!detected) {
    filetype = 'other';
    findings.push(
      (body[0] === 0xff && body[1] === 0xfe) || (body[0] === 0xfe && body[1] === 0xff)
        ? { code: 'text.encoding', message: 'Text in UTF-16 wird nicht unterstützt; als UTF-8 speichern' }
        : { code: 'type.unknown_binary', message: 'Unbekannte Binärdatei' },
    );
  } else if (BINARY[detected.ext]) {
    filetype = BINARY[detected.ext]!;
  } else {
    filetype = 'other';
    const d = detected.ext;
    if (d === 'cfb')
      findings.push(
        body.includes(ENCRYPTED_PACKAGE)
          ? {
              code: 'office.encrypted',
              message: 'Office-Datei ist verschlüsselt oder passwortgeschützt; ohne Schutz speichern und neu hochladen',
            }
          : {
              code: 'office.legacy',
              message:
                'Altes Office-Format (DOC, XLS, PPT, MSG) wird nicht importiert; als DOCX, XLSX oder PPTX speichern',
            },
      );
    else if (MACRO_OFFICE.has(d))
      findings.push({ code: 'office.macros', message: `Office-Datei mit Makros (.${d}) wird nicht importiert` });
    else if (ARCHIVES.has(d))
      findings.push({ code: 'type.archive', message: `Archive (.${d}) werden nicht importiert` });
    else if (EXECUTABLES.has(d))
      findings.push({ code: 'type.executable', message: `Ausführbare Datei (.${d}) wird nicht importiert` });
    else findings.push({ code: 'type.unsupported', message: `Dateityp nicht unterstützt (${detected.mime})` });
  }

  // The claims must agree with the content: a mismatch is suspicious, whatever the reason.
  if (filetype !== 'other') {
    if (byExt && !compatible(byExt, filetype))
      findings.push({
        code: 'type.mismatch',
        message: `Dateiendung .${extShown} passt nicht zum Inhalt (${detected?.mime ?? 'Text'})`,
      });
    if (declared && !compatible(declared, filetype))
      findings.push({
        code: 'type.mismatch_mime',
        message: `Angegebener Typ ${declaredShown} passt nicht zum Inhalt (${detected?.mime ?? 'Text'})`,
      });
  }

  if (filetype === 'pdf') checkPdf(body, findings);

  const unique = findings.filter((f, i) => findings.findIndex((g) => g.code === f.code) === i);
  return {
    verdict: unique.length ? 'blocked' : 'clean',
    filetype,
    detectedMime: detected?.mime ?? null,
    findings: unique,
  };
}
