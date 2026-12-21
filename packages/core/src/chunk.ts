import type { ChunkPosition, ChunkStrategy, ChunkingConfig, ChunkingRule, Filetype } from '@yacrag/shared';
import type { ChunkOut, ChunkParams, Extracted, Section } from './types.ts';

/** Defaults like SAID Desktop: characters, 1500 with 200 overlap (FR-ING-02c). */
export const DEFAULT_PARAMS: ChunkParams = { size: 1500, overlap: 200, unit: 'chars', threshold: 0.25, seconds: 60 };

/** Rough token measure: ~4 characters per token. Good enough for limits, no tokenizer dependency. */
const len = (s: string, unit: ChunkParams['unit']) => (unit === 'tokens' ? Math.ceil(s.length / 4) : s.length);

/** Validates parameters with a readable message (FR-ING-02c). */
export function validateParams(strategy: ChunkStrategy, p: ChunkParams): string | null {
  if (p.size < 100 && p.unit === 'chars') return 'Größe muss mindestens 100 Zeichen sein';
  if (p.size < 25 && p.unit === 'tokens') return 'Größe muss mindestens 25 Token sein';
  if (p.overlap < 0) return 'Überlappung darf nicht negativ sein';
  if (p.overlap >= p.size) return 'Überlappung muss kleiner als die Größe sein';
  if (strategy === 'semantic' && (p.threshold === undefined || p.threshold <= 0 || p.threshold >= 1))
    return 'Schwellwert für semantic muss zwischen 0 und 1 liegen';
  if (strategy === 'time' && (!p.seconds || p.seconds < 5))
    return 'Abschnittslänge für time muss mindestens 5 Sekunden sein';
  return null;
}

/** Splits text into sentences; keeps the punctuation. */
export function sentences(text: string): string[] {
  return text
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?…])\s+(?=[\p{Lu}\d"„(])|\n{2,}/u)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Fixed windows over a text with overlap, cut at whitespace where possible. */
export function windows(text: string, p: ChunkParams): string[] {
  const size = p.unit === 'tokens' ? p.size * 4 : p.size;
  const overlap = p.unit === 'tokens' ? p.overlap * 4 : p.overlap;
  const out: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + size);
    if (end < text.length) {
      const ws = text.lastIndexOf(' ', end);
      if (ws > start + size * 0.6) end = ws;
    }
    const piece = text.slice(start, end).trim();
    if (piece) out.push(piece);
    if (end >= text.length) break;
    start = Math.max(end - overlap, start + 1);
  }
  return out;
}

/** Packs units (sentences, rows, sections) into chunks up to `size`; overlong units are windowed. */
function pack(units: { text: string; pos: ChunkPosition }[], p: ChunkParams, sep = ' '): ChunkOut[] {
  const out: ChunkOut[] = [];
  let buf: string[] = [];
  let pos: ChunkPosition | null = null;
  const flush = () => {
    if (buf.length) out.push({ content: buf.join(sep).trim(), position: pos ?? {} });
    buf = [];
    pos = null;
  };
  for (const u of units) {
    if (len(u.text, p.unit) > p.size) {
      flush();
      for (const w of windows(u.text, p)) out.push({ content: w, position: u.pos });
      continue;
    }
    if (buf.length && len([...buf, u.text].join(sep), p.unit) > p.size) flush();
    if (!pos) pos = { ...u.pos };
    else mergePos(pos, u.pos);
    buf.push(u.text);
  }
  flush();
  return out;
}

/** Widens a position by another one (page ranges, row ranges, time ranges). */
function mergePos(a: ChunkPosition, b: ChunkPosition) {
  if (b.rows && a.rows) a.rows = [Math.min(a.rows[0], b.rows[0]), Math.max(a.rows[1], b.rows[1])];
  if (b.timeEnd !== undefined) a.timeEnd = b.timeEnd;
}

const posOf = (s: Section): ChunkPosition => ({
  ...(s.headingPath?.length ? { headingPath: s.headingPath } : {}),
  ...(s.page ? { page: s.page } : {}),
  ...(s.slide ? { slide: s.slide } : {}),
  ...(s.rows ? { rows: s.rows } : {}),
  ...(s.timeStart !== undefined ? { timeStart: s.timeStart, timeEnd: s.timeEnd } : {}),
});

/** The heading path in front of a chunk helps BM25 and the LLM ("Urlaub › Antrag"). */
const withHeading = (c: ChunkOut): ChunkOut =>
  c.position.headingPath?.length && !c.content.startsWith('#')
    ? { ...c, content: `${c.position.headingPath.join(' › ')}\n\n${c.content}` }
    : c;

/* ---------------------------------------------------------- Strategies ---- */

function structure(doc: Extracted, p: ChunkParams): ChunkOut[] {
  if (!doc.sections.length) return fixed(doc, p);
  // Group consecutive sections under the same heading path; a new heading starts a new chunk.
  const groups: Section[][] = [];
  for (const s of doc.sections) {
    const last = groups.at(-1);
    const key = (x: Section) => (x.headingPath ?? []).join('\u0000') + `|${x.page ?? ''}`;
    if (last && key(last[0]!) === key(s)) last.push(s);
    else groups.push([s]);
  }
  const out: ChunkOut[] = [];
  for (const g of groups) {
    const units = g.flatMap((s) =>
      len(s.text, p.unit) > p.size
        ? sentences(s.text).map((t) => ({ text: t, pos: posOf(s) }))
        : [{ text: s.text, pos: posOf(s) }],
    );
    out.push(...pack(units, p, '\n\n'));
  }
  return out.map(withHeading);
}

function fixed(doc: Extracted, p: ChunkParams): ChunkOut[] {
  return windows(doc.text, p).map((content) => ({ content, position: {} }));
}

function sentence(doc: Extracted, p: ChunkParams): ChunkOut[] {
  return pack(
    sentences(doc.text).map((t) => ({ text: t, pos: {} })),
    p,
  );
}

function page(doc: Extracted, p: ChunkParams): ChunkOut[] {
  const by = new Map<string, Section[]>();
  for (const s of doc.sections) {
    const k = s.slide ? `s${s.slide}` : `p${s.page ?? 0}`;
    by.set(k, [...(by.get(k) ?? []), s]);
  }
  if (!by.size) return fixed(doc, p);
  const out: ChunkOut[] = [];
  for (const secs of by.values()) {
    const text = secs.map((s) => s.text).join('\n\n');
    const pos = posOf(secs[0]!);
    // A page longer than the size is split, every piece keeps its page number.
    if (len(text, p.unit) > p.size * 2) for (const w of windows(text, p)) out.push({ content: w, position: pos });
    else out.push({ content: text, position: pos });
  }
  return out;
}

function table(doc: Extracted, p: ChunkParams): ChunkOut[] {
  const rows = doc.sections.filter((s) => s.kind === 'row' || s.rows);
  if (!rows.length) return structure(doc, p);
  const header = doc.tableHeader ? `${doc.tableHeader}\n` : '';
  const room: ChunkParams = { ...p, size: Math.max(50, p.size - len(header, p.unit)) };
  // Rows of different sheets are not mixed.
  const out: ChunkOut[] = [];
  let sheet: Section[] = [];
  const emit = () => {
    for (const c of pack(
      sheet.map((s) => ({ text: s.text, pos: posOf(s) })),
      room,
      '\n',
    ))
      out.push({ content: `${header}${c.content}`, position: c.position });
    sheet = [];
  };
  for (const r of rows) {
    if (sheet.length && (sheet[0]!.headingPath ?? []).join() !== (r.headingPath ?? []).join()) emit();
    sheet.push(r);
  }
  emit();
  return out;
}

function time(doc: Extracted, p: ChunkParams): ChunkOut[] {
  const timed = doc.sections.filter((s) => s.timeStart !== undefined);
  if (!timed.length) return sentence(doc, p);
  const span = p.seconds ?? 60;
  const out: ChunkOut[] = [];
  let buf: Section[] = [];
  const flush = () => {
    if (!buf.length) return;
    out.push({
      content: buf.map((s) => s.text).join(' '),
      position: { timeStart: buf[0]!.timeStart, timeEnd: buf.at(-1)!.timeEnd ?? buf.at(-1)!.timeStart },
    });
    buf = [];
  };
  for (const s of timed) {
    if (buf.length && s.timeStart! - buf[0]!.timeStart! >= span) flush();
    buf.push(s);
  }
  flush();
  return out;
}

function whole(doc: Extracted, p: ChunkParams): ChunkOut[] {
  const text = doc.text.trim();
  if (!text) return [];
  // "whole" is meant for short texts; very long ones would blow the embedding input, so they fall back to windows.
  if (len(text, p.unit) > Math.max(p.size * 4, 8000)) return fixed(doc, p);
  return [{ content: text, position: {} }];
}

const cosine = (a: number[], b: number[]) => {
  let d = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    d += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na && nb ? d / Math.sqrt(na * nb) : 0;
};

async function semantic(
  doc: Extracted,
  p: ChunkParams,
  embed?: (t: string[]) => Promise<number[][]>,
): Promise<ChunkOut[]> {
  const sents = sentences(doc.text);
  if (!embed || sents.length < 3) return sentence(doc, p);
  const vecs = await embed(sents);
  const threshold = p.threshold ?? 0.25;
  const out: ChunkOut[] = [];
  let buf: string[] = [];
  for (let i = 0; i < sents.length; i++) {
    const s = sents[i]!;
    const shift = i > 0 ? 1 - cosine(vecs[i - 1]!, vecs[i]!) : 0;
    const tooLong = buf.length && len([...buf, s].join(' '), p.unit) > p.size;
    if (buf.length && (shift > threshold || tooLong)) {
      out.push({ content: buf.join(' '), position: {} });
      buf = [];
    }
    buf.push(s);
  }
  if (buf.length) out.push({ content: buf.join(' '), position: {} });
  return out;
}

function hierarchical(doc: Extracted, p: ChunkParams): ChunkOut[] {
  // Parents: structure chunks four times the size; children: windows of the configured size inside each parent.
  const parents = structure(doc, { ...p, size: p.size * 4, overlap: 0 });
  const out: ChunkOut[] = [];
  for (const parent of parents) {
    for (const child of windows(parent.content, p))
      out.push({ content: child, context: parent.content, position: parent.position });
  }
  return out;
}

/** `auto` per file type (FR-ING-02a); the mapping can be changed per tenant. */
export const DEFAULT_AUTO_MAP: Record<Filetype, ChunkStrategy> = {
  md: 'structure',
  html: 'structure',
  docx: 'structure',
  pdf: 'structure',
  pptx: 'page',
  xlsx: 'table',
  csv: 'table',
  mp3: 'time',
  mp4: 'time',
  png: 'whole',
  jpg: 'whole',
  gif: 'whole',
  webp: 'whole',
  txt: 'sentence',
  other: 'sentence',
};

/** Resolves `auto` for a document. PDF without headings falls back to `page` (FR-ING-02a). */
export function resolveAuto(
  filetype: Filetype,
  doc: Extracted,
  map: Partial<Record<Filetype, ChunkStrategy>> = {},
): ChunkStrategy {
  const s = map[filetype] ?? DEFAULT_AUTO_MAP[filetype];
  if (filetype === 'pdf' && s === 'structure' && !doc.sections.some((x) => x.headingPath?.length)) return 'page';
  return s;
}

export async function chunkDocument(
  doc: Extracted,
  strategy: Exclude<ChunkStrategy, 'auto'>,
  params: ChunkParams,
  embed?: (texts: string[]) => Promise<number[][]>,
): Promise<ChunkOut[]> {
  const run: Record<Exclude<ChunkStrategy, 'auto'>, () => ChunkOut[] | Promise<ChunkOut[]>> = {
    structure: () => structure(doc, params),
    fixed: () => fixed(doc, params),
    sentence: () => sentence(doc, params),
    semantic: () => semantic(doc, params, embed),
    page: () => page(doc, params),
    table: () => table(doc, params),
    time: () => time(doc, params),
    whole: () => whole(doc, params),
    hierarchical: () => hierarchical(doc, params),
  };
  return (await run[strategy]()).filter((c) => c.content.trim());
}

/* ------------------------------------------------- Where it is chosen ---- */

/**
 * Glob with `*`, `**` and `?` for path rules. A leading `/` on either side is ignored: document paths are stored
 * without one, but people write `/Präsentationen/**`.
 */
export function globMatch(glob: string, path: string): boolean {
  path = path.replace(/^\/+/, '');
  const re = glob
    .replace(/^\/+/, '')
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    // `**/` also matches no folder at all, so `**/*.md` finds `a.md` in the root.
    .replace(/\*\*\//g, '\u0001')
    .replace(/\*\*/g, '\u0000')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    // \u0000 is the placeholder for `**` set above; it never occurs in a path.
    // eslint-disable-next-line no-control-regex
    .replace(/\u0000/g, '.*')
    // eslint-disable-next-line no-control-regex
    .replace(/\u0001/g, '(?:.*/)?');
  return new RegExp(`^${re}$`).test(path);
}

export interface ChunkChoice {
  strategy: ChunkStrategy;
  params: ChunkParams;
  chosenBy: 'auto' | 'instance' | 'source' | 'rule' | 'document';
}

/**
 * Picks strategy and parameters; a later level overrides an earlier one (FR-ING-02b):
 * instance default → connector → rule (path or file type) → document (manual).
 */
export function chooseChunking(opts: {
  instance?: ChunkingConfig | null;
  connector?: ChunkingConfig | null;
  rules?: ChunkingRule[];
  document?: ChunkingConfig | null;
  path?: string;
  filetype: Filetype;
}): ChunkChoice {
  let cfg: ChunkingConfig = { strategy: 'auto' };
  let chosenBy: ChunkChoice['chosenBy'] = 'auto';
  if (opts.instance)
    [cfg, chosenBy] = [{ ...cfg, ...opts.instance }, opts.instance.strategy === 'auto' ? 'auto' : 'instance'];
  if (opts.connector) [cfg, chosenBy] = [{ ...cfg, ...opts.connector }, 'source'];
  const rule = opts.rules?.find(
    (r) =>
      (!r.match.filetype || r.match.filetype === opts.filetype) &&
      (!r.match.pathGlob || (opts.path && globMatch(r.match.pathGlob, opts.path))),
  );
  if (rule) [cfg, chosenBy] = [{ ...cfg, ...rule.chunking }, 'rule'];
  if (opts.document) [cfg, chosenBy] = [{ ...cfg, ...opts.document }, 'document'];
  if (cfg.strategy === 'auto' && chosenBy !== 'document')
    chosenBy = chosenBy === 'source' || chosenBy === 'rule' ? chosenBy : 'auto';
  return {
    strategy: cfg.strategy,
    params: {
      size: cfg.size ?? DEFAULT_PARAMS.size,
      overlap: cfg.overlap ?? DEFAULT_PARAMS.overlap,
      unit: cfg.unit ?? DEFAULT_PARAMS.unit,
      threshold: cfg.threshold ?? DEFAULT_PARAMS.threshold,
      seconds: cfg.seconds ?? DEFAULT_PARAMS.seconds,
    },
    chosenBy,
  };
}
