/**
 * ISO 639-1 codes → Postgres text search configuration for BM25 stemming (FR-SEA-02).
 * Languages without a configuration use `simple`.
 */
export const TS_CONFIGS: Record<string, string> = {
  ar: 'arabic',
  hy: 'armenian',
  eu: 'basque',
  ca: 'catalan',
  da: 'danish',
  nl: 'dutch',
  en: 'english',
  fi: 'finnish',
  fr: 'french',
  de: 'german',
  el: 'greek',
  hi: 'hindi',
  hu: 'hungarian',
  id: 'indonesian',
  ga: 'irish',
  it: 'italian',
  lt: 'lithuanian',
  ne: 'nepali',
  no: 'norwegian',
  nb: 'norwegian',
  pt: 'portuguese',
  ro: 'romanian',
  ru: 'russian',
  sr: 'serbian',
  es: 'spanish',
  sv: 'swedish',
  ta: 'tamil',
  tr: 'turkish',
  yi: 'yiddish',
};

/** All configurations a BM25 index exists for, including `simple`. */
export const ALL_TS_CONFIGS = [...new Set([...Object.values(TS_CONFIGS), 'simple'])].sort();

/** The text search configuration for a language code. */
export function tsConfigFor(language: string | null | undefined): string {
  return (language && TS_CONFIGS[language.toLowerCase()]) || 'simple';
}
