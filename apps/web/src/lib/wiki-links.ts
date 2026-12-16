import type { WikiPageSummary } from '@yacrag/shared';
import type { WikiTarget } from './markdown';
import { wikiFileUrl } from './wiki-files';

/** URL of a wiki page inside the app. */
export const wikiHref = (spaceId: string, path: string) => `/wiki/${spaceId}?path=${encodeURIComponent(path)}`;

/** Link context for the Markdown renderer: `[[Wikilinks]]` resolve against the pages of one space. */
export function wikiLinkContext(
  spaceId: string,
  pages: WikiPageSummary[],
): { pages: WikiTarget[]; hrefOf: (path: string) => string; fileUrl: (name: string) => string } {
  return {
    pages: pages.map((p) => ({ title: p.title, path: p.path })),
    hrefOf: (path) => wikiHref(spaceId, path),
    fileUrl: (name) => wikiFileUrl(spaceId, name),
  };
}
