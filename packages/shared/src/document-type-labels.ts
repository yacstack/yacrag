import { z } from 'zod';
import type { ApiLocale } from './locale.ts';

/**
 * Labels of document types per UI language (FR-TAX-08), display only: documents, filters, the API and the AI
 * classification keep the stored name (`documentTypes`), the UI shows the label of its language. Instance setting
 * `documentTypeLabels`, edited by tenant admins; a missing label shows the stored name.
 */
export const DocumentTypeLabels = z.record(
  z.string().min(1).max(100),
  z.object({ de: z.string().trim().max(100).optional(), en: z.string().trim().max(100).optional() }),
);
export type DocumentTypeLabels = z.infer<typeof DocumentTypeLabels>;

/** English labels of the built-in German document types, so an English UI works without setup. */
export const DEFAULT_DOCUMENT_TYPE_LABELS: DocumentTypeLabels = {
  Richtlinie: { en: 'Policy' },
  Prozess: { en: 'Process' },
  Anleitung: { en: 'Guide' },
  Protokoll: { en: 'Minutes' },
  Vertrag: { en: 'Contract' },
  Angebot: { en: 'Quote' },
  Rechnung: { en: 'Invoice' },
  Präsentation: { en: 'Presentation' },
  Bericht: { en: 'Report' },
  Notiz: { en: 'Note' },
  Sonstiges: { en: 'Other' },
};

/** The label of a document type in a language; the stored name when there is none. */
export function documentTypeLabel(
  type: string,
  locale: ApiLocale,
  labels: DocumentTypeLabels | null | undefined,
): string {
  return labels?.[type]?.[locale]?.trim() || type;
}
