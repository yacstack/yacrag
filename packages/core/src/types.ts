import type { ChunkPosition, ChunkStrategy, Filetype, Person, Reference, SourceType } from '@yacrag/shared';

/* ------------------------------------------------------------ Connector ---- */

/** Points at one document in a source. */
export interface SourceRef {
  externalId: string;
  /** Opaque hints for fetchDocument (path, ETag, drive item id …). */
  hint?: Record<string, unknown>;
}

/** One change from `listChanges` (FR-CON-01). */
export type ChangeEvent =
  | { op: 'upsert'; ref: SourceRef; version?: string }
  | { op: 'delete'; ref: SourceRef }
  /**
   * The document still exists but could not be checked in this run (timeout, server error). A snapshot run keeps
   * it unchanged instead of deleting it as "not listed".
   */
  | { op: 'keep'; ref: SourceRef }
  /** A new cursor; the pipeline stores it together with the documents seen before it. */
  | { op: 'cursor'; cursor: string };

/** Raw content and metadata of a source document. */
export interface RawDocument {
  externalId: string;
  /** Opens the original; a citation without it is none (A08). */
  uri: string;
  path?: string;
  /** File name incl. extension, for type detection and titles. */
  name: string;
  body: Buffer;
  mimeType?: string;
  title?: string;
  version: string;
  timestamp?: string;
  createdAt?: string;
  author?: Person[];
  modifiedBy?: string;
  /** Source tags (SharePoint metadata, BookStack tags, frontmatter) for mapping (FR-TAX-03). */
  sourceTags?: string[];
  metatags?: Record<string, string>;
  parentExternalId?: string;
}

/** Thrown when the source cannot be reached; never treated as a deletion (FR-CON-09). */
export class SourceUnreachableError extends Error {
  constructor(
    message: string,
    readonly reauth = false,
  ) {
    super(message);
    this.name = 'SourceUnreachableError';
  }
}

export interface Connector {
  readonly id: string;
  readonly type: SourceType;
  /**
   * `snapshot`: every run lists everything; what is not listed after a complete run was deleted.
   * `delta`: the source reports deletions itself (SharePoint delta, FR-CON-02).
   */
  readonly mode: 'snapshot' | 'delta';
  /** Delta since `cursor` (null = full listing). Emits upserts, deletes and cursor checkpoints. */
  listChanges(cursor: string | null, opts: { full: boolean; signal?: AbortSignal }): AsyncIterable<ChangeEvent>;
  fetchDocument(ref: SourceRef): Promise<RawDocument>;
  /** Checks access and configuration (FR-ADM-01 "Testen"). */
  test?(): Promise<{ ok: boolean; message: string }>;
}

/* ------------------------------------------------------------ Extractor ---- */

/** A section of extracted text with where it came from. */
export interface Section {
  text: string;
  headingPath?: string[];
  page?: number;
  slide?: number;
  rows?: [number, number];
  timeStart?: number;
  timeEnd?: number;
  kind?: 'heading' | 'paragraph' | 'list' | 'table' | 'code' | 'page' | 'row';
}

export interface Extracted {
  /** Whole text (Markdown where possible). */
  text: string;
  sections: Section[];
  title?: string;
  metatags: Record<string, string>;
  links: Reference[];
  keywords: string[];
  frontmatter?: Record<string, unknown>;
  extractor: string;
  /** Table header for the `table` strategy. */
  tableHeader?: string;
}

export interface Extractor {
  readonly name: string;
  supports(filetype: Filetype): boolean;
  extract(body: Buffer, filetype: Filetype, name: string): Promise<Extracted>;
}

/* ------------------------------------------------------------------ OCR ---- */

export interface OcrEngine {
  readonly name: string;
  /** Text in the image, '' if none; `description` from a vision model (FR-MED-06). */
  recognize(image: Buffer, mimeType: string, instructions?: string): Promise<{ text: string; description?: string }>;
}

/* -------------------------------------------------------- Transcription ---- */

/** A piece of a transcript with its time range in seconds. */
export interface TranscriptSegment {
  start: number;
  end: number;
  text: string;
}

export interface Transcriber {
  readonly name: string;
  readonly available: boolean;
  /** Speech in an audio or video file as text; `segments` is empty when the model gives no timestamps. */
  transcribe(
    body: Buffer,
    mimeType: string,
    fileName: string,
  ): Promise<{ text: string; segments: TranscriptSegment[]; language?: string }>;
}

/* -------------------------------------------------------------- Chunker ---- */

export interface ChunkParams {
  size: number;
  overlap: number;
  unit: 'chars' | 'tokens';
  threshold?: number;
  seconds?: number;
}

export interface ChunkOut {
  content: string;
  /** Larger parent section (hierarchical). */
  context?: string;
  position: ChunkPosition;
}

export interface Chunker {
  readonly strategy: ChunkStrategy;
  chunk(doc: Extracted, params: ChunkParams, embed?: (texts: string[]) => Promise<number[][]>): Promise<ChunkOut[]>;
}

/* ------------------------------------------------------------- Embedder ---- */

export interface Embedder {
  readonly model: string;
  readonly dimensions: number;
  embed(texts: string[]): Promise<number[][]>;
}

/* --------------------------------------------------------------- Tagger ---- */

export interface TaggerInput {
  title: string;
  text: string;
  sourceTags: string[];
  /** Workspaces of the source, to offer the tags already used there. */
  workspaceIds?: string[];
  /** Instructions to the model (setting); default `PROMPT_DEFAULTS.keywords`. */
  instructions?: string;
  /** Detected document language (ISO 639-1); the keywords are written in it. */
  language?: string;
}

export interface Tagger {
  /** Source tags and automatic keywords; `unmapped` lists source tags that were dropped (none with free keywords). */
  tag(input: TaggerInput): Promise<{ tags: { concept: string; origin: 'auto' | 'source' }[]; unmapped: string[] }>;
}

/* ------------------------------------------------------------- Reranker ---- */

export interface Reranker {
  readonly available: boolean;
  /** `items` ordered by relevance to `query`, each with its score (0–1); `topN` keeps the best ones. */
  rerank<T extends { content: string }>(
    query: string,
    items: T[],
    topN?: number,
  ): Promise<{ item: T; score: number }[]>;
}

/* ------------------------------------------------------------------ LLM ---- */

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
  /** Answers: the searches that led to it, with the text the model read; replayed as tool calls and results. */
  searches?: { query: string; result: string }[];
}

/**
 * The knowledge search as a tool the model calls while it answers (RAG as a tool answer). The caller owns the
 * results: `run` records the hits as sources and returns the text the model reads.
 */
export interface SearchTool {
  /** What the tool returns and how to use it; sent to the model with the tool. */
  description: string;
  /** Describes the `query` argument for the model. */
  queryDescription: string;
  run(query: string): Promise<string>;
}

/** Text of the answer as it streams, and a note after each finished search (sources may have changed). */
export type AnswerEvent = { type: 'text'; text: string } | { type: 'searched'; query: string };

export interface LlmProvider {
  readonly model: string;
  readonly available: boolean;
  /** `task` names the step in traces (e.g. `keywords`). */
  generate(opts: { system: string; prompt: string; maxTokens?: number; task?: string }): Promise<string>;
  /** Answers the last message; the first step always calls `search`, at most `maxSteps` steps (default 4). */
  answer(opts: {
    system: string;
    messages: ChatTurn[];
    search: SearchTool;
    maxSteps?: number;
    signal?: AbortSignal;
    task?: string;
  }): AsyncIterable<AnswerEvent>;
}
