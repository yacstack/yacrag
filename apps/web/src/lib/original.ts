import { linkableSourceUri } from '@yacrag/shared';
import type { DocumentDetail } from './types';

/**
 * Link that opens the original: the platform's copy (`/api/documents/:id/file`) when it keeps one, the app's own
 * wiki page, or the URL of an external system that checks access itself (website, SharePoint, BookStack, Moodle).
 * `null` when there is nothing safe to link.
 */
export function originalHref(
  d: Pick<DocumentDetail, 'id' | 'hasFile'> & { source: { type: string; uri: string } },
  opts: { inline?: boolean } = {},
): string | null {
  if (d.hasFile) return `/api/documents/${d.id}/file${opts.inline ? '?inline=1' : ''}`;
  if (d.source.type === 'wiki') {
    const m = /\/wiki\/([0-9a-f-]{36})\/([0-9a-f-]{36})/i.exec(d.source.uri);
    if (m) return `/wiki/${m[1]}/${m[2]}`;
  }
  // Local originals (uploads, S3, folders …) only through the platform's copy above, never by their storage address.
  return linkableSourceUri(d.source.type, d.source.uri) || null;
}
