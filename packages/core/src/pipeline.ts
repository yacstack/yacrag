import { randomUUID } from 'node:crypto';
import {
  DocumentStatus,
  type ChunkingConfig,
  type ChunkingRule,
  type ChunkStrategy,
  type DocumentAttributes,
  type Filetype,
  type Person,
  type Prompts,
  type Tag,
} from '@yacrag/shared';
import { classifyDocumentType, summarize } from './ai.ts';
import { chooseChunking, chunkDocument, resolveAuto, validateParams } from './chunk.ts';
import { sha256 } from './crypto.ts';
import { detectLanguage, isImage, isMedia, mimeOf } from './detect.ts';
import { emptyExtract, extractDocument } from './extract.ts';
import { DocumentTooLargeError } from './limits.ts';
import { parseFrontmatter, withFrontmatter } from './markdown.ts';
import type {
  Embedder,
  Extracted,
  LlmProvider,
  OcrEngine,
  RawDocument,
  Tagger,
  Transcriber,
  TranscriptSegment,
} from './types.ts';
import { blockedMessage, validateFile, type Validation } from './validate.ts';

/** Everything the pipeline needs to know about the source and the instance. */
export interface PipelineContext {
  connector: {
    id: string;
    type: DocumentAttributes['source']['type'];
    workspaceIds: string[];
    chunking?: ChunkingConfig | null;
    chunkingRules?: ChunkingRule[];
    /** Source metadata key → standard attribute (FR-ATT-02). */
    mapping?: Record<string, string>;
  };
  instanceChunking?: ChunkingConfig | null;
  autoMap?: Partial<Record<Filetype, ChunkStrategy>>;
  /** Chunking set by hand on this document (FR-ING-02b, level "document"). */
  documentChunking?: ChunkingConfig | null;
  documentTypes: string[];
  /** Prompts of the instance (Einstellungen → Prompts); missing ones take the defaults. */
  prompts?: Partial<Prompts>;
  /** Metadata keys never stored (FR-ATT-09 blocklist; EXIF is never read at all). */
  metatagBlocklist?: string[];
  embedder: Embedder;
  tagger: Tagger;
  llm: LlmProvider;
  ocr: OcrEngine;
  /** Speech to text for audio and video; without one (or `NoTranscriber`) media are indexed without text. */
  transcriber?: Transcriber;
  /**
   * Stored transcripts by file hash and model, so indexing the same recording again (new chunking, re-index) does
   * not pay for the transcription again. The worker keeps them in the platform's S3.
   */
  transcriptCache?: { get(key: string): Promise<string | null>; put(key: string, value: string): Promise<void> };
  /**
   * Embeddings of the document's previous chunks with the same model, keyed by chunk text. Chunks whose text is
   * unchanged reuse them, so re-indexing an edited document only embeds what changed.
   */
  reuseEmbeddings?: Map<string, number[]>;
  /** Writes a sidecar next to an image (S3 and wiki only, FR-MED-01); absent for read-only sources. */
  writeSidecar?: (imageKey: string, markdown: string) => Promise<void>;
  /** An existing sidecar for this image, read by the connector. */
  existingSidecar?: string | null;
  /**
   * Runs the text extraction. The worker passes one that isolates it in a worker thread with memory and time
   * limits; default: `extractDocument` in this thread.
   */
  extract?: (body: Buffer, filetype: Filetype, name: string) => Promise<Extracted>;
  /**
   * Runs the file validation (real type, claims, encryption …). The worker passes one that runs in the extraction
   * threads; default: `validateFile` in this thread. A blocked file is recorded, never extracted.
   */
  validate?: (body: Buffer, name: string, declaredMime?: string | null) => Promise<Validation>;
  /** Documents above this size fail with `DocumentTooLargeError` before anything is extracted. */
  maxDocumentBytes?: number;
}

export interface PipelineChunk {
  id: string;
  ord: number;
  content: string;
  context: string | null;
  position: Record<string, unknown>;
  language: string;
  embedding: number[];
}

export interface PipelineResult {
  attributes: DocumentAttributes;
  chunks: PipelineChunk[];
  extractor: string;
  status: 'indexed' | 'skipped' | 'blocked';
  message: string | null;
  /** Result of the file validation; `verdict: 'blocked'` comes with `status: 'blocked'` and no chunks. */
  validation: Validation;
  unmappedTags: string[];
}

/** Frontmatter and source keys mapped to standard attributes by default (Obsidian, wiki, sidecars). */
const DEFAULT_MAPPING: Record<string, string> = {
  title: 'title',
  tags: 'tags',
  keywords: 'keywords',
  owner: 'owner',
  author: 'author',
  authors: 'author',
  validUntil: 'validUntil',
  valid_until: 'validUntil',
  'gültig bis': 'validUntil',
  documentType: 'documentType',
  type: 'documentType',
  status: 'status',
  summary: 'summary',
  description: 'summary',
  language: 'language',
  lang: 'language',
};

const asList = (v: unknown): string[] =>
  Array.isArray(v)
    ? v
        .map(String)
        .map((s) => s.trim())
        .filter(Boolean)
    : typeof v === 'string'
      ? v
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

const asDate = (v: unknown): string | null => {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v !== 'string') return null;
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(v.trim()) ?? /^(\d{2})\.(\d{2})\.(\d{4})/.exec(v.trim());
  if (!m) return null;
  return m.length === 4 ? `${m[3]}-${m[2]}-${m[1]}` : m[1]!;
};

/** The Markdown of a sidecar (FR-MED-02): derivedFrom, version, OCR engine, time, edited flag. */
export function sidecarMarkdown(p: {
  imageKey: string;
  etag: string;
  engine: string;
  text: string;
  description?: string;
}): string {
  const body = [
    p.text ? `## Text\n\n${p.text}` : '## Text\n\n_Kein Text erkannt._',
    p.description ? `## Bildbeschreibung\n\n${p.description}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  return withFrontmatter(
    {
      derivedFrom: p.imageKey,
      derivedFromVersion: p.etag,
      ocrEngine: p.engine,
      ocrAt: new Date().toISOString(),
      edited: false,
    },
    body,
  );
}

/** Text for an image: from a current sidecar, else OCR (and a new sidecar). */
async function imageText(raw: RawDocument, filetype: Filetype, ctx: PipelineContext): Promise<Extracted> {
  if (ctx.existingSidecar) {
    const { data, body } = parseFrontmatter(ctx.existingSidecar);
    // A sidecar is current when it belongs to this image version, or a person corrected it (edited: true).
    if (data.derivedFromVersion === raw.version || data.edited === true) {
      return withOcrLanguage(
        {
          ...emptyExtract(`sidecar:${String(data.ocrEngine ?? 'manual')}`),
          text: body,
          sections: [{ text: body, kind: 'paragraph' }],
        },
        sidecarText(body),
      );
    }
  }
  const mime = mimeOf(filetype);
  const { text, description } = await ctx.ocr.recognize(raw.body, mime, ctx.prompts?.ocr);
  const md = sidecarMarkdown({ imageKey: raw.externalId, etag: raw.version, engine: ctx.ocr.name, text, description });
  if (ctx.writeSidecar) await ctx.writeSidecar(raw.externalId, md);
  const body = parseFrontmatter(md).body;
  return withOcrLanguage(
    { ...emptyExtract(`ocr:${ctx.ocr.name}`), text: body, sections: [{ text: body, kind: 'paragraph' }] },
    text,
  );
}

/** The recognised text of a sidecar body: the section `## Text` without the German headings and the description. */
export function sidecarText(body: string): string {
  const m = /^## Text\n+([\s\S]*?)(?=\n## |$)/m.exec(body);
  const text = (m?.[1] ?? '').trim();
  return text === '_Kein Text erkannt._' ? '' : text;
}

/**
 * The language of an image is the language of the text in it. Detected on the whole sidecar, its German headings and
 * description would make an English slide German, and keywords and summary would follow.
 */
function withOcrLanguage(extracted: Extracted, ocrText: string): Extracted {
  const language = detectLanguage(ocrText);
  return language === 'und' ? extracted : { ...extracted, frontmatter: { ...extracted.frontmatter, language } };
}

/** `75` → `01:15`, `3725` → `1:02:05`. */
export function formatTimestamp(seconds: number): string {
  const t = Math.max(0, Math.floor(seconds));
  const [h, m, sec] = [Math.floor(t / 3600), Math.floor((t % 3600) / 60), t % 60];
  const two = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(sec)}` : `${two(m)}:${two(sec)}`;
}

/** Transcript as extracted text: one line per segment with its start time, sections with the time range. */
export function transcriptExtract(t: { text: string; segments: TranscriptSegment[] }, extractor: string): Extracted {
  if (!t.segments.length) {
    const text = t.text.trim();
    return { ...emptyExtract(extractor), text, sections: text ? [{ text, kind: 'paragraph' }] : [] };
  }
  return {
    ...emptyExtract(extractor),
    text: t.segments.map((g) => `[${formatTimestamp(g.start)}] ${g.text}`).join('\n'),
    sections: t.segments.map((g) => ({ text: g.text, timeStart: g.start, timeEnd: g.end, kind: 'paragraph' as const })),
  };
}

/** Text for audio and video: a stored transcript of this file, else the transcription model (and store it). */
async function mediaText(raw: RawDocument, mime: string, ctx: PipelineContext): Promise<Extracted> {
  const tr = ctx.transcriber;
  if (!tr?.available) return emptyExtract('none');
  const key = `${sha256(raw.body)}-${tr.name.replace(/[^\w.-]+/g, '_')}`;
  const cached = await ctx.transcriptCache?.get(key).catch(() => null);
  if (cached) {
    try {
      return transcriptExtract(JSON.parse(cached) as { text: string; segments: TranscriptSegment[] }, tr.name);
    } catch {
      // A broken entry is transcribed again below.
    }
  }
  const t = await tr.transcribe(raw.body, mime, raw.name);
  await ctx.transcriptCache?.put(key, JSON.stringify(t)).catch(() => undefined);
  return transcriptExtract(t, tr.name);
}

/** Embeds `texts`, taking vectors from `known` where the text is unchanged; only the rest goes to the embedder. */
export async function embedReusing(
  texts: string[],
  embedder: Embedder,
  known?: Map<string, number[]>,
): Promise<number[][]> {
  const out: (number[] | undefined)[] = texts.map((t) => known?.get(t));
  const missing = [...new Set(texts.filter((_, i) => !out[i]))];
  if (missing.length) {
    const fresh = await embedder.embed(missing);
    const byText = new Map(missing.map((t, i) => [t, fresh[i]!]));
    for (let i = 0; i < texts.length; i++) out[i] ??= byText.get(texts[i]!);
  }
  return out as number[][];
}

/**
 * Turns a raw source document into standard attributes and embedded chunks (FR-ING, FR-ATT). Storing is the
 * caller's job, in one transaction with the cursor.
 */
export async function processDocument(raw: RawDocument, ctx: PipelineContext): Promise<PipelineResult> {
  if (ctx.maxDocumentBytes && raw.body.length > ctx.maxDocumentBytes)
    throw new DocumentTooLargeError(raw.externalId, raw.body.length, ctx.maxDocumentBytes);
  const validation = await (ctx.validate ?? validateFile)(raw.body, raw.name, raw.mimeType);
  if (validation.verdict === 'blocked') return blockedResult(raw, ctx, validation);
  const filetype = validation.filetype;
  // The type found in the content, never the one the source claimed (it is served as Content-Type).
  const mimeType = validation.detectedMime ?? mimeOf(filetype);
  let extracted: Extracted;
  if (isImage(filetype)) extracted = await imageText(raw, filetype, ctx);
  else if (isMedia(filetype)) extracted = await mediaText(raw, mimeType, ctx);
  else extracted = await (ctx.extract ?? extractDocument)(raw.body, filetype, raw.name);

  // Source metadata, without blocked keys (FR-ATT-09).
  const block = new Set((ctx.metatagBlocklist ?? []).map((k) => k.toLowerCase()));
  const metatags: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...extracted.metatags, ...(raw.metatags ?? {}) })) {
    if (!block.has(k.toLowerCase()) && v !== undefined && v !== null) metatags[k] = String(v).slice(0, 2000);
  }

  // Mapping source keys → standard attributes (FR-ATT-02).
  const mapped: Record<string, unknown> = {};
  const mapping = { ...DEFAULT_MAPPING, ...(ctx.connector.mapping ?? {}) };
  const fm = extracted.frontmatter ?? {};
  for (const [key, attr] of Object.entries(mapping)) {
    const v = fm[key] ?? metatags[key];
    if (v !== undefined && v !== null && v !== '' && mapped[attr] === undefined) mapped[attr] = v;
  }

  const text = extracted.text;
  const name = raw.name.replace(/\.[^.]+$/, '');
  const title = String(mapped.title ?? raw.title ?? extracted.title ?? name).slice(0, 500) || name || raw.externalId;
  const language =
    typeof mapped.language === 'string' && /^[a-z]{2}$/.test(mapped.language)
      ? mapped.language
      : detectLanguage(text || title);

  // Tags: from the source (frontmatter, SharePoint, BookStack, inline #tags) plus keywords of the language model.
  const sourceTags = [...new Set([...asList(mapped.tags), ...(raw.sourceTags ?? []), ...asList(fm.inlineTags)])];
  const { tags, unmapped } = await ctx.tagger.tag({
    title,
    text,
    sourceTags,
    workspaceIds: ctx.connector.workspaceIds,
    instructions: ctx.prompts?.keywords,
    language,
  });

  const keywords = [...new Set([...asList(mapped.keywords), ...extracted.keywords])].slice(0, 50);
  const documentType =
    typeof mapped.documentType === 'string' && ctx.documentTypes.includes(mapped.documentType)
      ? mapped.documentType
      : await classifyDocumentType(ctx.llm, ctx.documentTypes, title, text, ctx.prompts?.documentType);
  const statusParsed = DocumentStatus.safeParse(mapped.status);
  const author: Person[] = raw.author?.length ? raw.author : asList(mapped.author).map((n) => ({ name: n }));

  // Chunking (FR-ING-02 …02e).
  const choice = chooseChunking({
    instance: ctx.instanceChunking,
    connector: ctx.connector.chunking,
    rules: ctx.connector.chunkingRules,
    document: ctx.documentChunking,
    path: raw.path,
    filetype,
  });
  const strategy = (
    choice.strategy === 'auto' ? resolveAuto(filetype, extracted, ctx.autoMap) : choice.strategy
  ) as Exclude<ChunkStrategy, 'auto'>;
  const invalid = validateParams(strategy, choice.params);
  if (invalid) throw new Error(`Chunking ${strategy}: ${invalid}`);
  const embed = (t: string[]) => ctx.embedder.embed(t);
  const pieces = text.trim() ? await chunkDocument(extracted, strategy, choice.params, embed) : [];
  const vectors = await embedReusing(
    pieces.map((p) => p.content),
    ctx.embedder,
    ctx.reuseEmbeddings,
  );

  const summary =
    typeof mapped.summary === 'string'
      ? mapped.summary.slice(0, 2000)
      : await summarize(ctx.llm, title, text, ctx.prompts?.summary, language);
  const now = new Date().toISOString();
  const tagList: Tag[] = tags;

  const attributes: DocumentAttributes = {
    id: randomUUID(),
    parentId: null,
    title,
    summary,
    language,
    mimeType,
    filetype,
    author,
    modifiedBy: raw.modifiedBy ?? null,
    owner: typeof mapped.owner === 'string' ? mapped.owner : null,
    version: raw.version,
    timestamp: raw.timestamp ?? now,
    createdAt: raw.createdAt ?? null,
    indexedAt: now,
    validUntil: asDate(mapped.validUntil),
    references: extracted.links,
    tags: tagList,
    keywords,
    source: {
      type: ctx.connector.type,
      id: ctx.connector.id,
      externalId: raw.externalId,
      uri: raw.uri,
      path: raw.path,
    },
    metatags,
    workspaceIds: ctx.connector.workspaceIds,
    documentType,
    status: statusParsed.success ? statusParsed.data : 'active',
    contentHash: sha256(text || raw.body),
    chunking: {
      strategy,
      params: { size: choice.params.size, overlap: choice.params.overlap, unit: choice.params.unit },
      chosenBy: choice.chosenBy,
    },
  };

  return {
    attributes,
    chunks: pieces.map((p, i) => ({
      id: randomUUID(),
      ord: i,
      content: p.content,
      context: p.context ?? null,
      position: p.position,
      language,
      embedding: vectors[i]!,
    })),
    extractor: extracted.extractor,
    status: pieces.length ? 'indexed' : 'skipped',
    message: pieces.length ? null : isMedia(filetype) ? 'Kein Transkript vorhanden' : 'Kein Text erkannt',
    unmappedTags: unmapped,
    validation,
  };
}

/**
 * A blocked file as a document without text and chunks: admins see what was refused and why, and the next sync
 * skips it while its version is unchanged. No language model, OCR or embedding sees its content.
 */
function blockedResult(raw: RawDocument, ctx: PipelineContext, validation: Validation): PipelineResult {
  const now = new Date().toISOString();
  const name = raw.name.replace(/\.[^.]+$/, '');
  const filetype = validation.filetype;
  const choice = chooseChunking({
    instance: ctx.instanceChunking,
    connector: ctx.connector.chunking,
    rules: ctx.connector.chunkingRules,
    document: ctx.documentChunking,
    path: raw.path,
    filetype,
  });
  const empty = emptyExtract('blocked');
  const strategy = (
    choice.strategy === 'auto' ? resolveAuto(filetype, empty, ctx.autoMap) : choice.strategy
  ) as Exclude<ChunkStrategy, 'auto'>;
  const types = ctx.documentTypes;
  return {
    attributes: {
      id: randomUUID(),
      parentId: null,
      title: (raw.title ?? name).slice(0, 500) || raw.externalId.slice(0, 500),
      summary: null,
      language: 'und',
      mimeType: validation.detectedMime ?? mimeOf(filetype),
      filetype,
      author: raw.author ?? [],
      modifiedBy: raw.modifiedBy ?? null,
      owner: null,
      version: raw.version,
      timestamp: raw.timestamp ?? now,
      createdAt: raw.createdAt ?? null,
      indexedAt: now,
      validUntil: null,
      references: [],
      tags: [],
      keywords: [],
      source: {
        type: ctx.connector.type,
        id: ctx.connector.id,
        externalId: raw.externalId,
        uri: raw.uri,
        path: raw.path,
      },
      metatags: {},
      workspaceIds: ctx.connector.workspaceIds,
      documentType: types.includes('Sonstiges') ? 'Sonstiges' : (types.at(-1) ?? 'Sonstiges'),
      status: 'active',
      contentHash: sha256(raw.body),
      chunking: {
        strategy,
        params: { size: choice.params.size, overlap: choice.params.overlap, unit: choice.params.unit },
        chosenBy: choice.chosenBy,
      },
    },
    chunks: [],
    extractor: 'validation',
    status: 'blocked',
    message: blockedMessage(validation),
    unmappedTags: [],
    validation,
  };
}

/** Hash used for the "unchanged" check before running the whole pipeline (FR-ING-05). */
export const rawHash = (raw: RawDocument) => sha256(raw.body);
