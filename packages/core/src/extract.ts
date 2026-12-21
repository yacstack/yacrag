import JSZip from 'jszip';
import mammoth from 'mammoth';
import { NodeHtmlMarkdown } from 'node-html-markdown';
import type { Filetype, Reference } from '@yacrag/shared';
import { checkZip } from './limits.ts';
import { firstHeading, inlineTags, mdLinks, parseFrontmatter, wikilinks } from './markdown.ts';
import {
  elementTexts,
  firstElement,
  firstElementText,
  firstText,
  removeSpans,
  startTags,
  stripTags,
  xmlElements,
} from './scan.ts';
import type { Extracted, Extractor, Section } from './types.ts';

/* --------------------------------------------------------- Markdown ---- */

/**
 * Splits Markdown into blocks (headings, paragraphs, lists, tables, code) with the heading path of each block.
 * This is the basis of the `structure` strategy and of citations (FR-ING-02e).
 */
export function markdownSections(md: string): Section[] {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const sections: Section[] = [];
  const path: string[] = [];
  let buf: string[] = [];
  let kind: Section['kind'] = 'paragraph';
  let fence: string | null = null;

  const flush = () => {
    const text = buf.join('\n').trim();
    if (text) sections.push({ text, headingPath: [...path], kind });
    buf = [];
    kind = 'paragraph';
  };

  for (const line of lines) {
    if (fence) {
      buf.push(line);
      if (line.trimStart().startsWith(fence)) {
        fence = null;
        flush();
      }
      continue;
    }
    const f = /^\s*(```|~~~)/.exec(line);
    if (f) {
      flush();
      fence = f[1]!;
      kind = 'code';
      buf.push(line);
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      flush();
      const level = h[1]!.length;
      path.splice(level - 1);
      path[level - 1] = h[2]!.trim();
      // Fill gaps (### after #) so the path has no holes.
      for (let i = 0; i < path.length; i++) if (path[i] === undefined) path[i] = '';
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    const isList = /^\s*([-*+]|\d+[.)])\s+/.test(line);
    const isTable = /^\s*\|/.test(line);
    const next: Section['kind'] = isTable
      ? 'table'
      : isList
        ? 'list'
        : kind === 'list' && /^\s{2,}/.test(line)
          ? 'list'
          : 'paragraph';
    if (buf.length && next !== kind && !(kind === 'list' && next === 'paragraph' && /^\s{2,}/.test(line))) flush();
    kind = next;
    buf.push(line);
  }
  flush();
  return sections.map((s) => ({ ...s, headingPath: s.headingPath?.filter(Boolean) }));
}

function referencesOf(text: string): Reference[] {
  return [
    ...wikilinks(text).map((target) => ({ target, kind: 'wikilink' as const })),
    ...mdLinks(text).map((target) => ({ target, kind: 'link' as const })),
  ];
}

/** Frontmatter keys that become keywords or tags (Obsidian conventions). */
function listOf(v: unknown): string[] {
  if (Array.isArray(v))
    return v
      .map(String)
      .map((s) => s.trim())
      .filter(Boolean);
  if (typeof v === 'string')
    return v
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  return [];
}

export const markdownExtractor: Extractor = {
  name: 'markdown',
  supports: (t) => t === 'md',
  async extract(body) {
    const raw = body.toString('utf8');
    const { data, body: md } = parseFrontmatter(raw);
    const metatags: Record<string, string> = {};
    for (const [k, v] of Object.entries(data)) metatags[k] = typeof v === 'string' ? v : JSON.stringify(v);
    return {
      text: md,
      sections: markdownSections(md),
      title: (typeof data.title === 'string' && data.title) || firstHeading(md),
      metatags,
      links: referencesOf(md),
      keywords: listOf(data.keywords),
      frontmatter: { ...data, inlineTags: inlineTags(md) },
      extractor: 'markdown',
    };
  },
};

/* ------------------------------------------------------------- Text ---- */

export const textExtractor: Extractor = {
  name: 'text',
  supports: (t) => t === 'txt',
  async extract(body) {
    const text = body.toString('utf8');
    const sections = text
      .split(/\n\s*\n/)
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => ({ text: p, kind: 'paragraph' as const }));
    return { text, sections, metatags: {}, links: [], keywords: [], extractor: 'text' };
  },
};

/* ------------------------------------------------------------- HTML ---- */

/**
 * Images become their alt text (`[Bild: …]`), never `![](src)`: relative paths of web pages and Moodle
 * (`@@PLUGINFILE@@/…`) point nowhere in the platform, and an image carries no searchable text anyway.
 */
export const imageAltText = (alt: string | undefined) => {
  // Alt text is untrusted: no Markdown or HTML characters, no table pipes, capped length. The brackets are
  // escaped so that text right after the image (`(https://…)`) cannot turn the marker into a link.
  const a = (alt ?? '')
    .slice(0, 1000)
    .replace(/[[\]()*_`<>|\\!#~]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200)
    .trim();
  return a ? `\\[Bild: ${a}\\]` : '';
};

const nhm = new NodeHtmlMarkdown({ ignore: ['script', 'style', 'nav', 'footer', 'noscript'] });
// Every collection: table cells and links have their own image translator.
for (const c of [
  nhm.translators,
  nhm.tableTranslators,
  nhm.tableRowTranslators,
  nhm.tableCellTranslators,
  nhm.aTagTranslators,
])
  c.set('img', ({ node }) => ({ content: imageAltText(node.getAttribute('alt')), recurse: false }));

/** `<meta>` tags and `<title>` of an HTML page (A09). Linear scanners: the page is untrusted. */
export function htmlMeta(html: string): { title?: string; meta: Record<string, string> } {
  const meta: Record<string, string> = {};
  for (const attrs of startTags(html, 'meta')) {
    const key = Object.keys(attrs).find((k) => k === 'name' || k === 'property');
    const name = key ? attrs[key] : undefined;
    const content = attrs.content;
    if (name && content !== undefined) meta[name.toLowerCase()] = content;
  }
  const title = firstElementText(html, 'title')?.trim();
  return { title, meta };
}

/** The page's main content: `<main>`, else `<article>`, else the whole page. */
export const htmlMain = (html: string) => firstElement(html, 'main') ?? firstElement(html, 'article') ?? html;

export const htmlExtractor: Extractor = {
  name: 'html',
  supports: (t) => t === 'html',
  async extract(body) {
    const html = body.toString('utf8');
    const { title, meta } = htmlMeta(html);
    const md = nhm.translate(htmlMain(html));
    return {
      text: md,
      sections: markdownSections(md),
      title: title || meta['og:title'] || firstHeading(md),
      metatags: meta,
      links: mdLinks(md).map((target) => ({ target, kind: 'link' as const })),
      keywords: listOf(meta.keywords),
      extractor: 'html',
    };
  },
};

/* -------------------------------------------------------------- PDF ---- */

export const pdfExtractor: Extractor = {
  name: 'pdf',
  supports: (t) => t === 'pdf',
  async extract(body) {
    const { extractText, getDocumentProxy, getMeta } = await import('unpdf');
    const pdf = await getDocumentProxy(new Uint8Array(body));
    const { text: pages } = await extractText(pdf, { mergePages: false });
    const sections: Section[] = [];
    pages.forEach((p, i) => {
      for (const para of p.split(/\n\s*\n/)) {
        // Trailing blanks per line; `/[ \t]+\n/g` is quadratic on long runs of blanks.
        const t = para.split('\n').map(trimBlanksEnd).join('\n').trim();
        if (t) sections.push({ text: t, page: i + 1, kind: 'paragraph' });
      }
    });
    const metatags: Record<string, string> = {};
    let title: string | undefined;
    let keywords: string[] = [];
    try {
      const m = await getMeta(pdf);
      const info = (m.info ?? {}) as unknown as Record<string, unknown>;
      for (const [k, v] of Object.entries(info)) if (typeof v === 'string' && v) metatags[k] = v;
      title = typeof info.Title === 'string' && info.Title.trim() ? info.Title.trim() : undefined;
      keywords = listOf(info.Keywords);
    } catch {
      /* metadata is optional */
    }
    return { text: pages.join('\n\n'), sections, title, metatags, links: [], keywords, extractor: 'unpdf' };
  },
};

const trimBlanksEnd = (line: string) => {
  let e = line.length;
  while (e > 0 && (line[e - 1] === ' ' || line[e - 1] === '\t')) e--;
  return line.slice(0, e);
};

/* ----------------------------------------------------------- Office ---- */

/** Opens an Office ZIP after the zip-bomb check (entry count, unpacked size, ratio). */
async function openZip(body: Buffer): Promise<JSZip> {
  checkZip(body);
  return JSZip.loadAsync(body);
}

const xmlText = (xml: string) =>
  stripTags(xml)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

/** Office document properties (docProps/core.xml): title, creator, keywords … (A09). */
async function officeProps(zip: JSZip): Promise<Record<string, string>> {
  const xml = await zip.file('docProps/core.xml')?.async('string');
  if (!xml) return {};
  return corePropsOf(xml);
}

/**
 * `<dc:title>…</dc:title>` and the like. A real core.xml has a dozen of them in a few KB; the input and the
 * number of close-tag searches are capped, so a crafted one costs at most PROPS_MAX_CHARS × PROPS_MAX_TAGS.
 */
const PROPS_MAX_CHARS = 256 * 1024;
const PROPS_MAX_TAGS = 200;
export function corePropsOf(input: string): Record<string, string> {
  const xml = input.slice(0, PROPS_MAX_CHARS);
  const out: Record<string, string> = {};
  let tags = 0;
  for (let i = xml.indexOf('<'); i >= 0 && tags < PROPS_MAX_TAGS; i = xml.indexOf('<', i + 1)) {
    const m = /^<(dc|cp|dcterms):(\w{1,64})[\s>/]/.exec(xml.slice(i, i + 80));
    // The root element is a container, not a property (the old regex swallowed every property into it).
    if (!m || m[2] === 'coreProperties') continue;
    tags++;
    const gt = xml.indexOf('>', i);
    if (gt < 0) break;
    if (xml[gt - 1] === '/') continue;
    const close = xml.indexOf(`</${m[1]}:${m[2]}>`, gt + 1);
    if (close < 0) continue;
    const v = xmlText(xml.slice(gt + 1, close)).trim();
    if (v) out[m[2]!] = v;
    i = close;
  }
  return out;
}

export const docxExtractor: Extractor = {
  name: 'docx',
  supports: (t) => t === 'docx',
  async extract(body) {
    const zip = await openZip(body);
    const { value: html } = await mammoth.convertToHtml({ buffer: body });
    const md = nhm.translate(html);
    const props = await officeProps(zip);
    return {
      text: md,
      sections: markdownSections(md),
      title: props.title || firstHeading(md),
      metatags: props,
      links: mdLinks(md).map((target) => ({ target, kind: 'link' as const })),
      keywords: listOf(props.keywords),
      extractor: 'mammoth',
    };
  },
};

export const pptxExtractor: Extractor = {
  name: 'pptx',
  supports: (t) => t === 'pptx',
  async extract(body) {
    const zip = await openZip(body);
    const slides = Object.keys(zip.files)
      .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
      .sort((a, b) => Number(/(\d+)\.xml$/.exec(a)![1]) - Number(/(\d+)\.xml$/.exec(b)![1]));
    const sections: Section[] = [];
    for (const [i, name] of slides.entries()) {
      const xml = (await zip.file(name)!.async('string')) ?? '';
      const paras = [...elementTexts(xml, 'a:p')]
        .map((p) => [...elementTexts(p, 'a:t')].map(xmlText).join(''))
        .filter((t) => t.trim());
      if (paras.length) sections.push({ text: paras.join('\n'), slide: i + 1, kind: 'page' });
    }
    const props = await officeProps(zip);
    return {
      text: sections.map((s) => s.text).join('\n\n'),
      sections,
      title: props.title || sections[0]?.text.split('\n')[0],
      metatags: props,
      links: [],
      keywords: listOf(props.keywords),
      extractor: 'pptx',
    };
  },
};

/** Reads cell values of every sheet; shared strings resolved. */
async function xlsxRows(zip: JSZip): Promise<{ sheet: string; rows: string[][] }[]> {
  const shared: string[] = [];
  const ss = await zip.file('xl/sharedStrings.xml')?.async('string');
  if (ss) for (const si of elementTexts(ss, 'si')) shared.push(xmlText(removeSpans(si, '<rPh', '</rPh>')));
  const wb = (await zip.file('xl/workbook.xml')?.async('string')) ?? '';
  const names = [...startTags(wb, 'sheet')].map((a) => a.name ?? '');
  const files = Object.keys(zip.files)
    .filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))
    .sort((a, b) => Number(/(\d+)\.xml$/.exec(a)![1]) - Number(/(\d+)\.xml$/.exec(b)![1]));
  const out: { sheet: string; rows: string[][] }[] = [];
  for (const [i, f] of files.entries()) {
    const xml = (await zip.file(f)!.async('string')) ?? '';
    const rows: string[][] = [];
    for (const r of xmlElements(xml, 'row')) {
      const cells: string[] = [];
      for (const c of xmlElements(r.inner ?? '', 'c')) {
        const attrs = c.attrs;
        const inner = c.inner ?? '';
        const ref = /r="([A-Z]{1,3})\d{1,7}"/.exec(attrs)?.[1] ?? '';
        const col = ref.split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
        const v = firstText(inner, 'v');
        const is = firstText(inner, 'is');
        const val = /t="s"/.test(attrs) ? (shared[Number(v)] ?? '') : is ? xmlText(is) : xmlText(v ?? '');
        if (col >= 0) cells[col] = val;
      }
      if (cells.some((x) => x && x.trim())) rows.push(Array.from(cells, (x) => x ?? ''));
    }
    out.push({ sheet: names[i] ?? `Sheet${i + 1}`, rows });
  }
  return out;
}

const csvLine = (cells: string[]) =>
  cells.map((c) => (/[",\n;]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(', ');

export const xlsxExtractor: Extractor = {
  name: 'xlsx',
  supports: (t) => t === 'xlsx',
  async extract(body) {
    const zip = await openZip(body);
    const sheets = await xlsxRows(zip);
    const sections: Section[] = [];
    let header: string | undefined;
    for (const s of sheets) {
      const [head, ...rows] = s.rows;
      if (!head) continue;
      header ??= csvLine(head);
      rows.forEach((r, i) =>
        sections.push({ text: csvLine(r), rows: [i + 2, i + 2], kind: 'row', headingPath: [s.sheet] }),
      );
    }
    const props = await officeProps(zip);
    return {
      text: sheets.map((s) => `# ${s.sheet}\n${s.rows.map(csvLine).join('\n')}`).join('\n\n'),
      sections,
      title: props.title,
      metatags: props,
      links: [],
      keywords: listOf(props.keywords),
      extractor: 'xlsx',
      tableHeader: header,
    };
  },
};

/** Minimal RFC 4180 parser; detects `;` or `,` as separator. */
export function parseCsv(text: string): string[][] {
  const sep = (text.split('\n')[0] ?? '').split(';').length > (text.split('\n')[0] ?? '').split(',').length ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (q) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === sep) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim())) rows.push(row);
  return rows;
}

export const csvExtractor: Extractor = {
  name: 'csv',
  supports: (t) => t === 'csv',
  async extract(body) {
    const rows = parseCsv(body.toString('utf8'));
    const [head, ...rest] = rows;
    return {
      text: rows.map(csvLine).join('\n'),
      sections: rest.map((r, i) => ({
        text: csvLine(r),
        rows: [i + 2, i + 2] as [number, number],
        kind: 'row' as const,
      })),
      metatags: {},
      links: [],
      keywords: [],
      extractor: 'csv',
      tableHeader: head ? csvLine(head) : undefined,
    };
  },
};

export const DEFAULT_EXTRACTORS: Extractor[] = [
  markdownExtractor,
  textExtractor,
  htmlExtractor,
  pdfExtractor,
  docxExtractor,
  pptxExtractor,
  xlsxExtractor,
  csvExtractor,
];

export function extractorFor(t: Filetype, list = DEFAULT_EXTRACTORS): Extractor | undefined {
  return list.find((e) => e.supports(t));
}

/** Runs the extractor of a file type in this thread; `emptyExtract('none')` for types without one. */
export async function extractDocument(body: Buffer, filetype: Filetype, name: string): Promise<Extracted> {
  const ex = extractorFor(filetype);
  return ex ? ex.extract(body, filetype, name) : emptyExtract('none');
}

/** Empty result for files without text (images before OCR, media without transcript). */
export const emptyExtract = (extractor: string): Extracted => ({
  text: '',
  sections: [],
  metatags: {},
  links: [],
  keywords: [],
  extractor,
});
