import { createHash } from 'node:crypto';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import {
  embedMany,
  generateText,
  isStepCount,
  streamText,
  tool,
  type EmbeddingModel,
  type LanguageModel,
  type ModelMessage,
} from 'ai';
import { PROMPT_DEFAULTS, withoutTrailingSlashes } from '@yacrag/shared';
import { z } from 'zod';
import type { Config } from './config.ts';
import { log } from './log.ts';
import { aiTelemetry } from './telemetry.ts';
import type {
  AnswerEvent,
  ChatTurn,
  Embedder,
  LlmProvider,
  OcrEngine,
  Reranker,
  SearchTool,
  Tagger,
  TaggerInput,
  Transcriber,
  TranscriptSegment,
} from './types.ts';

/* ------------------------------------------------------------ Embedder ---- */

/** Embeddings through the Vercel AI SDK (E1). Batches of 64 to stay below provider limits. */
export class AiEmbedder implements Embedder {
  constructor(
    private readonly m: EmbeddingModel,
    readonly model: string,
    readonly dimensions: number,
  ) {}

  async embed(texts: string[]): Promise<number[][]> {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += 64) {
      const { embeddings } = await embedMany({
        model: this.m,
        values: texts.slice(i, i + 64),
        maxRetries: 3,
        experimental_telemetry: aiTelemetry('embed'),
      });
      for (const e of embeddings) {
        if (e.length !== this.dimensions)
          throw new Error(
            `Embedding model returned ${e.length} dimensions, EMBEDDING_DIMENSIONS is ${this.dimensions}`,
          );
        out.push(e);
      }
    }
    return out;
  }
}

/**
 * Deterministic feature-hashing embedder for development and tests only (config refuses it on staging and
 * productive). Captures word and trigram overlap, not meaning.
 */
export class HashEmbedder implements Embedder {
  readonly model = 'hash-dev';
  constructor(readonly dimensions: number) {}

  async embed(texts: string[]): Promise<number[][]> {
    return texts.map((t) => {
      const v = new Array<number>(this.dimensions).fill(0);
      const words = t
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .split(/\s+/)
        .filter(Boolean);
      const feats = [
        ...words,
        ...words.flatMap((w) => (w.length > 3 ? [...Array(w.length - 2)].map((_, i) => `#${w.slice(i, i + 3)}`) : [])),
      ];
      for (const f of feats) {
        const h = createHash('md5').update(f).digest();
        const idx = h.readUInt32LE(0) % this.dimensions;
        v[idx]! += h[4]! & 1 ? 1 : -1;
      }
      const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
      return v.map((x) => x / n);
    });
  }
}

export function createEmbedder(c: Config): Embedder {
  if (c.EMBEDDING_PROVIDER === 'hash') return new HashEmbedder(c.EMBEDDING_DIMENSIONS);
  if (c.EMBEDDING_PROVIDER === 'openai') {
    const p = createOpenAI({ apiKey: c.EMBEDDING_API_KEY, baseURL: c.EMBEDDING_BASE_URL });
    return new AiEmbedder(p.embeddingModel(c.EMBEDDING_MODEL), c.EMBEDDING_MODEL, c.EMBEDDING_DIMENSIONS);
  }
  const p = createOpenAICompatible({
    name: 'embeddings',
    baseURL: c.EMBEDDING_BASE_URL ?? 'http://localhost:11434/v1',
    apiKey: c.EMBEDDING_API_KEY,
  });
  return new AiEmbedder(p.embeddingModel(c.EMBEDDING_MODEL), c.EMBEDDING_MODEL, c.EMBEDDING_DIMENSIONS);
}

/* ----------------------------------------------------------------- LLM ---- */

export class AiLlm implements LlmProvider {
  readonly available = true;
  constructor(
    private readonly m: LanguageModel,
    readonly model: string,
  ) {}

  async generate(opts: { system: string; prompt: string; maxTokens?: number; task?: string }): Promise<string> {
    const { text } = await generateText({
      model: this.m,
      system: opts.system,
      prompt: opts.prompt,
      maxOutputTokens: opts.maxTokens,
      experimental_telemetry: aiTelemetry(opts.task ?? 'generate'),
    });
    return text;
  }

  async *answer(opts: {
    system: string;
    messages: ChatTurn[];
    search: SearchTool;
    maxSteps?: number;
    signal?: AbortSignal;
    task?: string;
  }): AsyncIterable<AnswerEvent> {
    const steps = Math.max(2, opts.maxSteps ?? 4);
    const search = tool({
      description: opts.search.description,
      inputSchema: z.object({ query: z.string().min(1).max(500).describe(opts.search.queryDescription) }),
      execute: ({ query }) => opts.search.run(query),
    });
    const res = streamText({
      model: this.m,
      // An empty system prompt (chat setting left empty) is left out instead of sent as an empty message.
      system: opts.system || undefined,
      messages: toModelMessages(opts.messages),
      tools: { search },
      // The first step always searches (small models otherwise answer from their own knowledge); the last one answers.
      prepareStep: ({ stepNumber }) =>
        stepNumber === 0
          ? { toolChoice: 'required' as const }
          : stepNumber >= steps - 1
            ? { toolChoice: 'none' as const }
            : {},
      stopWhen: isStepCount(steps),
      abortSignal: opts.signal,
      experimental_telemetry: aiTelemetry(opts.task ?? 'answer'),
    });
    for await (const part of res.fullStream) {
      if (part.type === 'text-delta') yield { type: 'text', text: part.text };
      else if (part.type === 'tool-result')
        yield { type: 'searched', query: String((part.input as { query?: unknown }).query ?? '') };
      else if (part.type === 'tool-error') log('warn', 'llm.search_failed', { error: String(part.error) });
      else if (part.type === 'error') throw part.error instanceof Error ? part.error : new Error(String(part.error));
    }
  }
}

/** Chat turns as model messages: an answer's searches come back as the tool calls and results they were. */
export function toModelMessages(turns: ChatTurn[]): ModelMessage[] {
  return turns.flatMap((t, i): ModelMessage[] => {
    if (t.role === 'user' || !t.searches?.length) return [{ role: t.role, content: t.content }];
    const calls = t.searches.map((s, j) => ({ id: `h${i}-${j}`, ...s }));
    return [
      {
        role: 'assistant',
        content: calls.map((c) => ({
          type: 'tool-call' as const,
          toolCallId: c.id,
          toolName: 'search',
          input: { query: c.query },
        })),
      },
      {
        role: 'tool',
        content: calls.map((c) => ({
          type: 'tool-result' as const,
          toolCallId: c.id,
          toolName: 'search',
          output: { type: 'text' as const, value: c.result },
        })),
      },
      { role: 'assistant', content: t.content },
    ];
  });
}

/**
 * Fallback without a language model: answers with the best passages instead of a generated text, so search,
 * citations and the UI work in development. Never invents content.
 */
export class ExtractiveLlm implements LlmProvider {
  readonly model = 'none';
  readonly available = false;

  async generate(opts: { prompt: string }): Promise<string> {
    return opts.prompt.slice(0, 400);
  }

  /** Runs one search with the question (and the one before it, for follow-ups) and lists the best passages. */
  async *answer(opts: { messages: ChatTurn[]; search: SearchTool }): AsyncIterable<AnswerEvent> {
    const asked = opts.messages.filter((m) => m.role === 'user').slice(-2);
    const query = asked.map((m) => m.content).join('\n');
    const ctx = await opts.search.run(query);
    yield { type: 'searched', query };
    const blocks = [...ctx.matchAll(/\[(\d+)\][^\n]*\n([\s\S]*?)(?=\n\[\d+\]|$)/g)].slice(0, 3);
    if (!blocks.length) return;
    yield { type: 'text', text: 'Kein Sprachmodell konfiguriert. Die passendsten Stellen aus den Dokumenten:\n\n' };
    for (const b of blocks) {
      const text = (b[2] ?? '')
        .replace(/\n---\s*$/, '')
        .trim()
        .replace(/\s+/g, ' ')
        .slice(0, 400);
      yield { type: 'text', text: `- ${text} [${b[1]}]\n` };
    }
  }
}

/** The language model `model` (default `LLM_MODEL`) at the configured provider. */
export function createLlm(c: Config, model: string = c.LLM_MODEL): LlmProvider {
  if (c.LLM_PROVIDER === 'none') return new ExtractiveLlm();
  if (c.LLM_PROVIDER === 'openai') {
    const p = createOpenAI({ apiKey: c.LLM_API_KEY, baseURL: c.LLM_BASE_URL });
    return new AiLlm(p(model), model);
  }
  const p = createOpenAICompatible({
    name: 'llm',
    baseURL: c.LLM_BASE_URL ?? 'http://localhost:11434/v1',
    apiKey: c.LLM_API_KEY,
  });
  return new AiLlm(p(model), model);
}

/**
 * The models the configured provider offers (`GET {base}/models`, OpenAI format: LiteLLM, Ollama, vLLM, OpenAI …),
 * sorted. `LLM_MODEL` is always part of the list, also when the provider does not answer. Empty without a provider.
 */
export async function listLlmModels(c: Config, fetcher: typeof fetch = fetch): Promise<string[]> {
  if (c.LLM_PROVIDER === 'none') return [];
  const base = withoutTrailingSlashes(
    c.LLM_BASE_URL ?? (c.LLM_PROVIDER === 'openai' ? 'https://api.openai.com/v1' : 'http://localhost:11434/v1'),
  );
  const ids = new Set<string>([c.LLM_MODEL]);
  try {
    const res = await fetcher(`${base}/models`, {
      headers: c.LLM_API_KEY ? { authorization: `Bearer ${c.LLM_API_KEY}` } : {},
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as { data?: { id?: unknown }[] };
    for (const m of body.data ?? []) if (typeof m.id === 'string' && m.id) ids.add(m.id);
  } catch (e) {
    log('warn', 'llm.models_failed', { error: (e as Error).message });
  }
  return [...ids].sort((a, b) => a.localeCompare(b));
}

/* ----------------------------------------------------------------- OCR ---- */

/** OCR and image description with a vision model (FR-MED-06/07). */
export class VisionOcr implements OcrEngine {
  readonly name: string;
  constructor(
    private readonly m: LanguageModel,
    model: string,
  ) {
    this.name = `vision:${model}`;
  }

  async recognize(image: Buffer, mimeType: string, instructions = PROMPT_DEFAULTS.ocr) {
    const { text } = await generateText({
      model: this.m,
      experimental_telemetry: aiTelemetry('ocr'),
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'text',
              // The answer format is fixed: `recognize` parses it.
              text: `${instructions}\nAntworte genau so:\nTEXT:\n<der erkannte Text oder leer>\nBESCHREIBUNG:\n<was das Bild zeigt>\nWrite the description in the language of the text in the image (English text: English description).`,
            },
            { type: 'image', image, mediaType: mimeType },
          ],
        },
      ],
    });
    const t = /TEXT:\s*([\s\S]*?)\s*BESCHREIBUNG:/.exec(text)?.[1]?.trim() ?? '';
    const d = /BESCHREIBUNG:\s*([\s\S]*)$/.exec(text)?.[1]?.trim();
    return { text: t, description: d };
  }
}

export class NoOcr implements OcrEngine {
  readonly name = 'none';
  async recognize() {
    return { text: '' };
  }
}

export function createOcr(c: Config): OcrEngine {
  if (c.OCR_PROVIDER === 'none' || c.LLM_PROVIDER === 'none') return new NoOcr();
  const model = c.VISION_MODEL ?? c.LLM_MODEL;
  if (c.LLM_PROVIDER === 'openai')
    return new VisionOcr(createOpenAI({ apiKey: c.LLM_API_KEY, baseURL: c.LLM_BASE_URL })(model), model);
  return new VisionOcr(
    createOpenAICompatible({ name: 'vision', baseURL: c.LLM_BASE_URL ?? '', apiKey: c.LLM_API_KEY })(model),
    model,
  );
}

/* -------------------------------------------------------- Transcription ---- */

/** No speech to text: media are indexed without text. */
export class NoTranscriber implements Transcriber {
  readonly name = 'none';
  readonly available = false;
  async transcribe() {
    return { text: '', segments: [] };
  }
}

/**
 * Speech to text over `POST {base}/audio/transcriptions` (OpenAI format: OpenAI, LiteLLM, faster-whisper servers).
 * Asks for `verbose_json` to get segments with timestamps (whisper); models that only answer `json`
 * (gpt-4o-transcribe) are asked again without them, so their transcript has no time ranges.
 */
export class HttpTranscriber implements Transcriber {
  readonly available = true;
  readonly name: string;
  constructor(
    private readonly base: string,
    private readonly model: string,
    private readonly apiKey?: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {
    this.name = `transcription:${model}`;
  }

  async transcribe(
    body: Buffer,
    mimeType: string,
    fileName: string,
  ): Promise<{ text: string; segments: TranscriptSegment[]; language?: string }> {
    let res = await this.post(body, mimeType, fileName, true);
    if (res.status === 400) res = await this.post(body, mimeType, fileName, false);
    if (!res.ok)
      throw new Error(`Transkription: HTTP ${res.status} ${(await res.text().catch(() => '')).slice(0, 300)}`.trim());
    const out = (await res.json()) as {
      text?: unknown;
      language?: unknown;
      segments?: { start?: unknown; end?: unknown; text?: unknown }[];
    };
    const segments = (Array.isArray(out.segments) ? out.segments : [])
      .filter((g) => typeof g.start === 'number' && typeof g.text === 'string' && g.text.trim())
      .map((g) => ({
        start: g.start as number,
        end: typeof g.end === 'number' ? g.end : (g.start as number),
        text: (g.text as string).trim(),
      }));
    return {
      text: typeof out.text === 'string' ? out.text.trim() : segments.map((g) => g.text).join(' '),
      segments,
      ...(typeof out.language === 'string' && out.language ? { language: out.language } : {}),
    };
  }

  private post(body: Buffer, mimeType: string, fileName: string, timestamps: boolean) {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(body)], { type: mimeType }), fileName);
    form.append('model', this.model);
    form.append('response_format', timestamps ? 'verbose_json' : 'json');
    if (timestamps) form.append('timestamp_granularities[]', 'segment');
    return this.fetcher(`${this.base.replace(/\/+$/, '')}/audio/transcriptions`, {
      method: 'POST',
      headers: this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {},
      body: form,
      // Long recordings take minutes.
      signal: AbortSignal.timeout(15 * 60_000),
    });
  }
}

export function createTranscriber(c: Config): Transcriber {
  if (c.TRANSCRIPTION_PROVIDER === 'none') return new NoTranscriber();
  const base = c.TRANSCRIPTION_BASE_URL ?? 'https://api.openai.com/v1';
  return new HttpTranscriber(base, c.TRANSCRIPTION_MODEL, c.TRANSCRIPTION_API_KEY);
}

/* -------------------------------------------------------------- Tagger ---- */

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

/** A tag as stored: no leading `#`, quotes or list marks, single spaces, at most 60 characters. */
export function cleanTag(raw: string): string {
  return raw
    .replace(/^[\s\-*•\d.)#]+/, '')
    .replace(/["„“”'`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
}

/**
 * Reads the model's answer: one keyword per line, at most `max`, spelled like an existing tag where one matches
 * (case and accents ignored), without `-` (none) and without words of one or two letters.
 */
export function parseKeywords(answer: string, known: string[], max: number): string[] {
  const byNorm = new Map(known.map((k) => [norm(k), k]));
  const out = new Map<string, string>();
  for (const line of answer.split(/\n|;/)) {
    const tag = cleanTag(line);
    if (tag.length < 3 || tag === '-') continue;
    const key = norm(tag);
    if (!out.has(key)) out.set(key, byNorm.get(key) ?? tag);
    if (out.size >= max) break;
  }
  return [...out.values()];
}

const LANGUAGE_NAMES = new Intl.DisplayNames(['de'], { type: 'language' });

/**
 * The answer language as an explicit line for keyword and summary prompts, from the detected document language
 * (ISO 639-1, e.g. `en`): "Antworte auf Englisch." The prompt frame is German, so without this line models tend to
 * answer in German even when the instructions say "in the language of the document". Empty for `und` or unknown codes.
 */
export function answerLanguage(language?: string): string {
  if (!language || !/^[a-z]{2}$/.test(language)) return '';
  try {
    const name = LANGUAGE_NAMES.of(language);
    return name && name !== language ? `Antworte auf ${name}.` : '';
  } catch {
    return '';
  }
}

/**
 * Tags without a fixed vocabulary: the tags of the source (frontmatter, SharePoint, BookStack, inline #tags) as they
 * are, plus up to `max` keywords the language model picks from the content at import. Tags already used in the
 * workspace are offered to the model so it reuses their spelling. Without a model only the source tags remain.
 */
export class KeywordTagger implements Tagger {
  constructor(
    private readonly llm?: LlmProvider,
    private readonly known: (workspaceIds: string[]) => Promise<string[]> = async () => [],
    private readonly max = 5,
  ) {}

  async tag(input: TaggerInput) {
    const tags = new Map<string, { concept: string; origin: 'auto' | 'source' }>();
    for (const st of input.sourceTags) {
      const tag = cleanTag(st);
      if (tag && !tags.has(norm(tag))) tags.set(norm(tag), { concept: tag, origin: 'source' });
    }
    if (this.llm?.available && input.text.trim()) {
      try {
        const known = (await this.known(input.workspaceIds ?? [])).slice(0, 150);
        const answer = await this.llm.generate({
          system:
            `${input.instructions ?? PROMPT_DEFAULTS.keywords}\n` +
            `Antworte nur mit höchstens ${this.max} Schlagwörtern, eines pro Zeile. Keine anderen Wörter.` +
            (answerLanguage(input.language) ? `\n${answerLanguage(input.language)}` : ''),
          prompt: `${known.length ? `Vorhandene Schlagwörter:\n${known.join('\n')}\n\n` : ''}Titel: ${input.title}\n\nText:\n${input.text.slice(0, 6000)}`,
          maxTokens: 100,
          task: 'keywords',
        });
        for (const tag of parseKeywords(answer, known, this.max)) {
          if (!tags.has(norm(tag))) tags.set(norm(tag), { concept: tag, origin: 'auto' });
        }
      } catch {
        /* the source tags stand */
      }
    }
    return { tags: [...tags.values()], unmapped: [] };
  }
}

/* ------------------------------------------------------------ Reranker ---- */

/** No reranking: keeps the fused order (FR-SEA-05 is optional). */
export class NoReranker implements Reranker {
  readonly available = false;
  async rerank<T>(_q: string, items: T[], topN?: number): Promise<{ item: T; score: number }[]> {
    return items.slice(0, topN ?? items.length).map((item) => ({ item, score: 1 }));
  }
}

/**
 * Cross-encoder reranking over the common `POST {base}/rerank` API (Cohere format: LiteLLM, Jina, vLLM, Infinity):
 * `{ model, query, documents, top_n }` → `{ results: [{ index, relevance_score }] }`.
 */
export class HttpReranker implements Reranker {
  readonly available = true;
  constructor(
    private readonly base: string,
    private readonly model: string,
    private readonly apiKey?: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  async rerank<T extends { content: string }>(
    query: string,
    items: T[],
    topN?: number,
  ): Promise<{ item: T; score: number }[]> {
    if (!items.length) return [];
    const res = await this.fetcher(`${this.base.replace(/\/+$/, '')}/rerank`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: this.model,
        query,
        documents: items.map((i) => i.content.slice(0, 8000)),
        top_n: topN ?? items.length,
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`rerank: HTTP ${res.status}`);
    const body = (await res.json()) as { results?: { index: number; relevance_score: number }[] };
    return (body.results ?? [])
      .filter((r) => items[r.index])
      .sort((a, b) => b.relevance_score - a.relevance_score)
      .map((r) => ({ item: items[r.index]!, score: r.relevance_score }));
  }
}

export function createReranker(c: Config): Reranker {
  if (c.RERANK_PROVIDER !== 'http' || !c.RERANK_MODEL) return new NoReranker();
  return new HttpReranker((c.RERANK_BASE_URL ?? c.LLM_BASE_URL)!, c.RERANK_MODEL, c.RERANK_API_KEY ?? c.LLM_API_KEY);
}

/* -------------------------------------------------------------- Summary ---- */

/** A 2–3 sentence summary (A13) when a model is there; else the first sentences. */
export async function summarize(
  llm: LlmProvider,
  title: string,
  text: string,
  instructions = PROMPT_DEFAULTS.summary,
  /** Detected document language (ISO 639-1); the summary is written in it. */
  language?: string,
): Promise<string | null> {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  if (!llm.available) return clean.slice(0, 300) + (clean.length > 300 ? '…' : '');
  try {
    return (
      await llm.generate({
        system: answerLanguage(language) ? `${instructions}\n${answerLanguage(language)}` : instructions,
        prompt: `Titel: ${title}\n\n${clean.slice(0, 8000)}`,
        maxTokens: 200,
        task: 'summary',
      })
    ).trim();
  } catch {
    return clean.slice(0, 300);
  }
}

/** Picks a document type from the tenant's list with the language model (A22); `Sonstiges` without a model or if unsure. */
export async function classifyDocumentType(
  llm: LlmProvider,
  types: string[],
  title: string,
  text: string,
  instructions = PROMPT_DEFAULTS.documentType,
): Promise<string> {
  const fallback = types.includes('Sonstiges') ? 'Sonstiges' : (types.at(-1) ?? 'Sonstiges');
  if (!llm.available || !types.length) return fallback;
  try {
    const a = (
      await llm.generate({
        system: `${instructions}\nAntworte nur mit einem Wort aus: ${types.join(', ')}.`,
        prompt: `Titel: ${title}\n\n${text.slice(0, 3000)}`,
        maxTokens: 10,
        task: 'doctype',
      })
    ).trim();
    return types.find((x) => a.toLowerCase().includes(x.toLowerCase())) ?? fallback;
  } catch {
    return fallback;
  }
}

/**
 * Sorts questions into the tenant's analytics categories, one model call per batch. The model answers one line per
 * question (`<n>: <category>`); anything it does not answer, or answers outside the list, becomes the fallback
 * (`Sonstiges` if listed, else the last category). Without a language model nothing is categorized (all null).
 */
export async function classifyQuestions(
  llm: LlmProvider,
  categories: string[],
  questions: string[],
  instructions = PROMPT_DEFAULTS.categorize,
): Promise<(string | null)[]> {
  if (!llm.available || !categories.length || !questions.length) return questions.map(() => null);
  const fallback = categories.find((c) => c.toLowerCase() === 'sonstiges') ?? categories.at(-1)!;
  const prompt = questions.map((q, i) => `${i + 1}: ${q.replace(/\s+/g, ' ').slice(0, 500)}`).join('\n');
  const out = await llm.generate({
    system:
      `${instructions}\nKategorien: ${categories.join(' | ')}.\n` +
      'Antworte nur mit einer Zeile je Frage im Format "<Nummer>: <Kategorie>", die Kategorie wörtlich aus der Liste.',
    prompt,
    maxTokens: 20 * questions.length + 50,
    task: 'categorize',
  });
  return parseCategories(out, categories, questions.length, fallback);
}

/** Reads `<n>: <category>` lines; exported for tests. */
export function parseCategories(text: string, categories: string[], count: number, fallback: string): string[] {
  const result: string[] = Array.from({ length: count }, () => fallback);
  const byName = new Map(categories.map((c) => [c.toLowerCase(), c]));
  for (const line of text.split('\n')) {
    // Trimmed first: `\s*(.+?)\s*$` is quadratic on long runs of blanks.
    const m = /^(\d+)\s*[:.)-]\s*(\S.*)$/.exec(line.trim());
    if (!m) continue;
    const i = Number(m[1]) - 1;
    if (i < 0 || i >= count) continue;
    const name = m[2]!.replace(/^["'„“]|["'“”]$/g, '').toLowerCase();
    const hit = byName.get(name) ?? categories.find((c) => name.includes(c.toLowerCase()));
    if (hit) result[i] = hit;
  }
  return result;
}
