import { documentTypeLabel } from '@yacrag/shared';
import { useLocale } from './i18n';
import { useSettings } from './queries';

/**
 * Labels of document types in the UI language (FR-TAX-08), from the instance setting `documentTypeLabels`.
 * Display only: filters, URLs, preferences and the API keep the stored names.
 */
export function useDocumentTypeLabel(): (type: string) => string {
  const locale = useLocale();
  const labels = useSettings().data?.documentTypeLabels;
  return (type) => documentTypeLabel(type, locale, labels);
}
