import { z } from 'zod';
import { linkableSourceUri, type SearchHit } from '@yacrag/shared';

/** The search result as data (`structuredContent`), next to the Markdown for the model. */
export const SearchResult = z.object({
  query: z.string(),
  hits: z.array(
    z.object({
      n: z.number().int(),
      documentId: z.string(),
      title: z.string(),
      /** The document in the web app. */
      link: z.string(),
      /** Original address of the document at its source (web page, file path …). */
      uri: z.string(),
      where: z.string().nullable(),
      timestamp: z.string().nullable(),
      tags: z.array(z.string()),
      text: z.string(),
    }),
  ),
});
export type SearchResult = z.infer<typeof SearchResult>;

export function hitsData(query: string, hits: SearchHit[], publicUrl: string): SearchResult {
  const base = publicUrl.replace(/\/+$/, '');
  return {
    query,
    hits: hits.map((h, i) => ({
      n: i + 1,
      documentId: h.documentId,
      title: h.title.trim() || 'Ohne Titel',
      link: `${base}/document/${h.documentId}`,
      // Local originals (uploads, S3, folders …) only through the document page, never by their storage address.
      uri: linkableSourceUri(h.source.type, h.source.uri),
      where: where(h),
      timestamp: h.timestamp || null,
      tags: h.tags,
      text: h.content.trim(),
    })),
  };
}

/**
 * Search hits as Markdown for the model: numbered sources with title, place in the document, date, a link to the
 * document in the web app and the chunk text. No scores and no JSON: chat clients put the tool result into the
 * prompt as it is, and Open WebUI shows it in the tool call block.
 */
export function hitsMarkdown(query: string, hits: SearchHit[], publicUrl: string): string {
  if (hits.length === 0) return `Keine Treffer für „${query}“. Mit anderen Begriffen oder Synonymen erneut suchen.`;
  const base = publicUrl.replace(/\/+$/, '');
  const head =
    `${hits.length} Treffer für „${query}“. Belege Aussagen mit [n] und nenne die Quellen am Ende als Markdown-Link ` +
    `[n] [Titel](Link). Für den ganzen Text get_document mit der Dokument-ID aufrufen.`;
  return [head, ...hits.map((h, i) => hitMarkdown(i + 1, h, base))].join('\n\n');
}

function hitMarkdown(n: number, h: SearchHit, base: string): string {
  const title = h.title.trim() || 'Ohne Titel';
  const link = `${base}/document/${h.documentId}`;
  const meta = [
    where(h),
    h.timestamp ? `Stand ${h.timestamp.slice(0, 10)}` : null,
    h.tags.length ? `Schlagworte: ${h.tags.join(', ')}` : null,
  ].filter(Boolean);
  const uri = linkableSourceUri(h.source.type, h.source.uri);
  const original = uri ? `Original: ${uri}` : null;
  return [
    `## [${n}] [${title}](${link})`,
    meta.length ? meta.join(' · ') : null,
    original,
    `Dokument-ID: ${h.documentId}`,
    '',
    h.content.trim(),
  ]
    .filter((l) => l !== null)
    .join('\n');
}

/** Where the chunk sits: source path, heading path, page, slide, rows or time. */
function where(h: SearchHit): string | null {
  const p = h.position;
  const parts = [
    h.source.path ?? null,
    p.headingPath?.length ? p.headingPath.join(' › ') : null,
    p.page != null ? `Seite ${p.page}` : null,
    p.slide != null ? `Folie ${p.slide}` : null,
    p.rows ? `Zeilen ${p.rows[0]}–${p.rows[1]}` : null,
    p.timeStart != null ? `ab ${clock(p.timeStart)}` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : null;
}

/** hh:mm:ss, as the web app shows it. */
const clock = (seconds: number) => {
  const t = Math.floor(seconds);
  return [t / 3600, (t % 3600) / 60, t % 60].map((v) => String(Math.floor(v)).padStart(2, '0')).join(':');
};
