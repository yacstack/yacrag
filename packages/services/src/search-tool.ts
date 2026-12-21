import type { Principal } from '@yacrag/auth';
import type { SearchTool } from '@yacrag/core';
import type { RetrievedChunk } from '@yacrag/db-rag';
import { PROMPT_DEFAULTS, type ChunkPosition, type Prompts, type SearchFilters } from '@yacrag/shared';
import { promptTexts } from './prompt-sources.ts';
import type { Runtime } from './runtime.ts';
import { retrieve } from './search.ts';

/**
 * The tool's description (setting `prompts.searchTool`) says what it returns and how to use it; tone, language and
 * form come from the chat system prompt and the workspace instructions. What the model reads when nothing matched is
 * `prompts.searchNoHits`: it should try again before it answers (typos, other words).
 */
const QUERY = 'Suchanfrage, verständlich ohne den Gesprächsverlauf: Stichwörter oder eine eigenständige Frage.';

type ToolPrompts = Pick<Prompts, 'searchTool' | 'searchNoHits'>;

/** A hit with its source number. */
export interface Hit {
  n: number;
  chunk: RetrievedChunk;
}

/** One search of the tool: the query and the numbers of its hits. */
export interface SearchRun {
  query: string;
  hits: number[];
}

export interface KnowledgeSearch {
  tool: SearchTool;
  /** Every hit of every search of this answer, in order of first appearance. */
  found: Hit[];
  searches: SearchRun[];
}

type Passage = { n: number; title: string; position: ChunkPosition; content: string; context: string | null };

/** Hits as the model reads them: `[n] <title> (<heading path or page>)` and the text, separated by `---`. */
export function formatHits(hits: Passage[], noHits = PROMPT_DEFAULTS.searchNoHits): string {
  if (!hits.length) return noHits;
  const texts = promptTexts(hits);
  return hits
    .map((h, i) => {
      const where = h.position.headingPath?.join(' › ') ?? (h.position.page ? `Seite ${h.position.page}` : '');
      return `[${h.n}] ${h.title}${where ? ` (${where})` : ''}\n${texts[i]}`;
    })
    .join('\n\n---\n\n');
}

/**
 * The knowledge search as a tool for one answer, with the caller's rights and filters. The hits are the sources of
 * the answer whatever the model writes. Numbers hold for the whole chat: `known` maps chunks of earlier answers to
 * their numbers (a chunk found again keeps it), new hits continue after `lastNumber`.
 */
export function knowledgeSearch(
  rt: Runtime,
  p: Principal,
  opts: {
    filters?: SearchFilters;
    limit: number;
    minSimilarity?: number;
    known?: Map<string, number>;
    lastNumber?: number;
    prompts?: ToolPrompts;
  },
): KnowledgeSearch {
  const found: Hit[] = [];
  const inAnswer = new Set<string>();
  const numbers = new Map(opts.known ?? []);
  let last = opts.lastNumber ?? 0;
  const searches: SearchRun[] = [];
  const tool: SearchTool = {
    description: opts.prompts?.searchTool ?? PROMPT_DEFAULTS.searchTool,
    queryDescription: QUERY,
    run: async (query) => {
      const chunks = await retrieve(
        rt,
        p,
        { query, filters: opts.filters, limit: opts.limit },
        { minSimilarity: opts.minSimilarity },
      );
      const hits = chunks.map((chunk) => {
        let n = numbers.get(chunk.chunkId);
        if (n === undefined) {
          n = ++last;
          numbers.set(chunk.chunkId, n);
        }
        if (!inAnswer.has(chunk.chunkId)) {
          inAnswer.add(chunk.chunkId);
          found.push({ n, chunk });
        }
        return { n, chunk };
      });
      searches.push({ query, hits: hits.map((h) => h.n) });
      return formatHits(
        hits.map(({ n, chunk }) => ({ n, ...chunk })),
        opts.prompts?.searchNoHits,
      );
    },
  };
  return { tool, found, searches };
}
