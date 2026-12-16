import type { RetrievedChunk } from '@yacrag/db-rag';

/**
 * The text of each hit as the language model gets it. Hierarchical chunking stores the parent section as `context`:
 * the search ranks the small child, the answer gets the whole section. A section that an earlier hit already
 * brought in is not repeated; that hit gets its own text only.
 */
export function promptTexts(chunks: Pick<RetrievedChunk, 'content' | 'context'>[]): string[] {
  const seen = new Set<string>();
  return chunks.map((c) => {
    const parent = c.context?.trim();
    if (!parent || parent === c.content.trim() || seen.has(parent)) return c.content;
    seen.add(parent);
    return parent;
  });
}
