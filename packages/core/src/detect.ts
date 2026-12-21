import { franc } from 'franc-min';
import type { Filetype } from '@yacrag/shared';

/** File extension → file type. */
export const EXT: Record<string, Filetype> = {
  pdf: 'pdf',
  docx: 'docx',
  xlsx: 'xlsx',
  pptx: 'pptx',
  md: 'md',
  markdown: 'md',
  html: 'html',
  htm: 'html',
  aspx: 'html',
  txt: 'txt',
  text: 'txt',
  log: 'txt',
  csv: 'csv',
  png: 'png',
  jpg: 'jpg',
  jpeg: 'jpg',
  gif: 'gif',
  webp: 'webp',
  mp3: 'mp3',
  mp4: 'mp4',
};

const MIME: Record<Filetype, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  md: 'text/markdown',
  html: 'text/html',
  txt: 'text/plain',
  csv: 'text/csv',
  png: 'image/png',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  mp3: 'audio/mpeg',
  mp4: 'video/mp4',
  other: 'application/octet-stream',
};

export const mimeOf = (t: Filetype) => MIME[t];

/**
 * Declared MIME type (lowercase, without parameters) → file type, with the aliases sources really send. Types not
 * listed (and ambiguous ones like `application/vnd.ms-excel`, which Windows also sends for CSV) are no claim.
 */
export const MIME_ALIASES: Record<string, Filetype> = {
  ...Object.fromEntries(
    Object.entries(MIME)
      .filter(([t]) => t !== 'other')
      .map(([t, m]) => [m, t as Filetype]),
  ),
  'application/x-pdf': 'pdf',
  'application/acrobat': 'pdf',
  'image/jpg': 'jpg',
  'image/pjpeg': 'jpg',
  'image/x-png': 'png',
  'audio/mp3': 'mp3',
  'audio/x-mp3': 'mp3',
  'audio/mpeg3': 'mp3',
  'audio/x-mpeg': 'mp3',
  'audio/mp4': 'mp4',
  'audio/x-m4a': 'mp4',
  'video/quicktime': 'mp4',
  'video/x-m4v': 'mp4',
  'text/x-markdown': 'md',
  'application/xhtml+xml': 'html',
  'text/x-csv': 'csv',
  'application/csv': 'csv',
  'text/comma-separated-values': 'csv',
};

export const isText = (t: Filetype) => t === 'md' || t === 'txt' || t === 'html' || t === 'csv';

/** Detects the file type from the content first, the extension second (A05). */
export function detectFiletype(body: Buffer, name: string): Filetype {
  const b = body.subarray(0, 16);
  const ext = (name.split('.').pop() ?? '').toLowerCase();
  if (b.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (b[0] === 0x89 && b.subarray(1, 4).toString('latin1') === 'PNG') return 'png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.subarray(0, 4).toString('latin1') === 'GIF8') return 'gif';
  if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  if (b.subarray(0, 3).toString('latin1') === 'ID3' || (b[0] === 0xff && ((b[1] ?? 0) & 0xe0) === 0xe0)) return 'mp3';
  if (b.subarray(4, 8).toString('latin1') === 'ftyp') return 'mp4';
  if (b[0] === 0x50 && b[1] === 0x4b) {
    // ZIP container: Office formats are told apart by the extension (content check would need unzip).
    if (ext === 'docx' || ext === 'xlsx' || ext === 'pptx') return ext;
    return 'other';
  }
  const known = EXT[ext];
  if (known) return known;
  // Text without known extension: HTML or plain text.
  const head = body.subarray(0, 512).toString('utf8').trimStart().toLowerCase();
  if (head.startsWith('<!doctype html') || head.startsWith('<html')) return 'html';
  if (!body.subarray(0, 1024).includes(0)) return 'txt';
  return 'other';
}

export const isImage = (t: Filetype) => t === 'png' || t === 'jpg' || t === 'gif' || t === 'webp';
export const isMedia = (t: Filetype) => t === 'mp3' || t === 'mp4';

/** ISO 639-3 (franc) → ISO 639-1. Only languages that matter for stemming and the UI. */
const ISO3: Record<string, string> = {
  deu: 'de',
  eng: 'en',
  fra: 'fr',
  spa: 'es',
  ita: 'it',
  nld: 'nl',
  por: 'pt',
  pol: 'pl',
  ces: 'cs',
  dan: 'da',
  swe: 'sv',
  nob: 'no',
  nno: 'no',
  fin: 'fi',
  hun: 'hu',
  ron: 'ro',
  rus: 'ru',
  ukr: 'uk',
  tur: 'tr',
  ell: 'el',
  arb: 'ar',
  heb: 'he',
  hin: 'hi',
  ind: 'id',
  lit: 'lt',
  srp: 'sr',
  hrv: 'hr',
  slk: 'sk',
  slv: 'sl',
  bul: 'bg',
  cat: 'ca',
  eus: 'eu',
  gle: 'ga',
  tam: 'ta',
  npi: 'ne',
  zho: 'zh',
  cmn: 'zh',
  jpn: 'ja',
  kor: 'ko',
  vie: 'vi',
};

/** Detects the main language of a text (FR-ING-04, A14); `und` if unsure. */
export function detectLanguage(text: string): string {
  const sample = text.slice(0, 5000);
  if (sample.replace(/\s+/g, '').length < 20) return 'und';
  const code = franc(sample, { minLength: 20 });
  return ISO3[code] ?? 'und';
}
