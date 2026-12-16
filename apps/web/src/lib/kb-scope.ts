import { useSearch } from '@tanstack/react-router';
import type { KnowledgeBase } from '@yacrag/shared';
import { useKbs } from './queries';

const UUID = /^[0-9a-f-]{36}$/i;

/**
 * `?kb=<id>` on documents, wiki, search and media: the knowledge base whose sidebar group the page was opened from.
 * The chat keeps its own, comma-separated form (`lib/chat-search.ts`).
 */
export const validateKbSearch = (s: Record<string, unknown>): { kb?: string } => ({
  kb: typeof s.kb === 'string' && UUID.test(s.kb) ? s.kb : undefined,
});

/** The knowledge base of `?kb=` (the first one of a list), or null for everything. */
export function useActiveKb(): KnowledgeBase | null {
  const { kb } = useSearch({ strict: false }) as { kb?: string };
  const kbs = useKbs();
  const id = kb?.split(',')[0];
  return (id && kbs.data?.find((k) => k.id === id)) || null;
}
