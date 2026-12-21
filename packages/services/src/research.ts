import type { Principal } from '@yacrag/auth';
import { promptsOf } from './prompts.ts';
import type { Runtime } from './runtime.ts';
import { knowledgeSearch } from './search-tool.ts';
import { linkableSourceUri } from '@yacrag/shared';

export interface ResearchResult {
  answer: string;
  sources: { n: number; documentId: string; title: string; uri: string }[];
}

/**
 * Research over many documents (FR-MCP-08): the model searches the knowledge base as a tool (up to 20 hits per search,
 * rights of the caller) and summarises with citations; every hit is a source. Runs in the worker as a task, or directly
 * in the MCP server for clients without the tasks extension.
 */
export async function research(rt: Runtime, p: Principal, query: string): Promise<ResearchResult> {
  const prompts = await promptsOf(rt);
  const search = knowledgeSearch(rt, p, { limit: 20, prompts });
  let answer = '';
  for await (const ev of rt.llm.answer({
    system: prompts.research,
    messages: [{ role: 'user', content: query }],
    search: search.tool,
    task: 'research',
  }))
    if (ev.type === 'text') answer += ev.text;
  if (!search.found.length) return { answer: 'Keine passenden Quellen gefunden.', sources: [] };
  return {
    answer,
    sources: search.found.map(({ n, chunk: c }) => ({
      n,
      documentId: c.documentId,
      title: c.title,
      uri: linkableSourceUri(c.source.type, c.source.uri),
    })),
  };
}
