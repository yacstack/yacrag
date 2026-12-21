import { HYBRID_DEFAULTS, type HybridSearch } from '@yacrag/shared';
import { InfoTip } from '@/components/info-tip';
import { intlLocale } from '@/lib/format';
import { defineMessages, useT } from '@/lib/i18n';

const M = defineMessages({
  de: {
    vectorWeight: 'Gewicht Vektor',
    vectorWeightHint: 'Wie stark die Vektor-Ähnlichkeit (ähnliche Bedeutung) zählt. 0 = nur BM25.',
    keywordWeight: 'Gewicht BM25',
    keywordWeightHint: 'Wie stark exakte Wörter zählen (BM25, Wortlaut). 0 = nur Vektor.',
    rrfK: 'RRF-Konstante k',
    rrfKHint:
      'Klein: die ersten Plätze jeder Liste zählen viel mehr als spätere. Groß: die Plätze zählen gleichmäßiger.',
    candidates: 'Kandidaten pro Liste',
    candidatesHint:
      'So viele Treffer holt jede Liste, bevor sie verbunden werden (mindestens so viele wie angezeigt). Mehr findet mehr, kostet aber Zeit.',
    guaranteedTop: 'Feste Top-Plätze',
    guaranteedTopHint:
      'Die ersten Plätze jeder Liste kommen immer ins Ergebnis, z. B. ein seltenes Wort, das nur BM25 findet.',
    minSimilarity: 'Mindest-Ähnlichkeit',
    minSimilarityHint: 'Vektor-Treffer darunter fallen weg (0 = alle). Der Chat nutzt immer mindestens 0,30.',
    standard: (v: string) => `Standard ${v}`,
    noChange: 'Keine Änderung.',
    short: {
      vectorWeight: 'Vektor',
      keywordWeight: 'BM25',
      rrfK: 'k',
      candidates: 'Kand.',
      guaranteedTop: 'Top',
      minSimilarity: 'Min.',
    },
  },
  en: {
    vectorWeight: 'Weight of vector',
    vectorWeightHint: 'How much vector similarity (similar meaning) counts. 0 = BM25 only.',
    keywordWeight: 'Weight of BM25',
    keywordWeightHint: 'How much exact words count (BM25, wording). 0 = vector only.',
    rrfK: 'RRF constant k',
    rrfKHint: 'Small: the first ranks of each list count much more than later ones. Large: ranks count more evenly.',
    candidates: 'Candidates per list',
    candidatesHint:
      'Each list fetches this many hits before they are fused (at least as many as shown). More finds more but takes longer.',
    guaranteedTop: 'Guaranteed top ranks',
    guaranteedTopHint: 'The first ranks of every list always make the result, e.g. a rare word only BM25 finds.',
    minSimilarity: 'Minimum similarity',
    minSimilarityHint: 'Vector hits below are dropped (0 = all). The chat always uses at least 0.30.',
    standard: (v: string) => `default ${v}`,
    noChange: 'No change.',
    short: {
      vectorWeight: 'Vector',
      keywordWeight: 'BM25',
      rrfK: 'k',
      candidates: 'Cand.',
      guaranteedTop: 'Top',
      minSimilarity: 'Min.',
    },
  },
});

interface Field {
  key: keyof HybridSearch;
  min: number;
  max: number;
  step: number;
  digits: number;
}

const FIELDS: Field[] = [
  { key: 'vectorWeight', min: 0, max: 3, step: 0.1, digits: 1 },
  { key: 'keywordWeight', min: 0, max: 3, step: 0.1, digits: 1 },
  { key: 'rrfK', min: 1, max: 200, step: 1, digits: 0 },
  { key: 'candidates', min: 10, max: 200, step: 10, digits: 0 },
  { key: 'guaranteedTop', min: 0, max: 10, step: 1, digits: 0 },
  { key: 'minSimilarity', min: 0, max: 0.9, step: 0.05, digits: 2 },
];

const num = (v: number, digits: number) =>
  v.toLocaleString(intlLocale(), { minimumFractionDigits: digits, maximumFractionDigits: digits });

export const sameHybrid = (a: HybridSearch, b: HybridSearch) => FIELDS.every((f) => a[f.key] === b[f.key]);

/** The values that differ from `base`, for a search request that only overrides those. */
export const hybridDiff = (value: HybridSearch, base: HybridSearch): Partial<HybridSearch> =>
  Object.fromEntries(FIELDS.filter((f) => value[f.key] !== base[f.key]).map((f) => [f.key, value[f.key]]));

/** The values that change from `from` to `to`, one per line with the full label (for a confirmation). */
export function HybridChanges({ from, to }: { from: HybridSearch; to: HybridSearch }) {
  const t = useT(M);
  const changed = FIELDS.filter((f) => from[f.key] !== to[f.key]);
  if (!changed.length) return <div className="small muted">{t.noChange}</div>;
  return (
    <ul className="hybrid-changes">
      {changed.map((f) => (
        <li key={f.key}>
          {t[f.key]}: {num(from[f.key], f.digits)} → <b className="hybrid-changed">{num(to[f.key], f.digits)}</b>
        </li>
      ))}
    </ul>
  );
}

/** Both weights 0 would leave no list; the API refuses that. */
export const hybridValid = (h: HybridSearch) => h.vectorWeight > 0 || h.keywordWeight > 0;

/**
 * Sliders for the values of the hybrid search; values that differ from `base` are marked. `idPrefix` keeps the IDs
 * apart when several sets are on one page; `compact` puts them in two lines of three (short label, slider, value),
 * with the full label, hint and default in the tooltip of the info icon.
 */
export function HybridFields({
  value,
  onChange,
  base = HYBRID_DEFAULTS,
  disabled,
  idPrefix = 'hy',
  compact,
}: {
  value: HybridSearch;
  onChange: (v: HybridSearch) => void;
  base?: HybridSearch;
  disabled?: boolean;
  idPrefix?: string;
  compact?: boolean;
}) {
  const t = useT(M);
  if (compact)
    return (
      <div className="hybrid-mini">
        {FIELDS.map((f) => {
          const changed = value[f.key] !== base[f.key];
          const id = `${idPrefix}-${f.key}`;
          return (
            <div key={f.key} className="hybrid-mini-field">
              <label htmlFor={id}>{t.short[f.key]}</label>
              <InfoTip label={`${t[f.key]}: ${t[`${f.key}Hint`]}`}>
                <b>{t[f.key]}</b>
                <div>{t[`${f.key}Hint`]}</div>
                <div className="info-tip-note">{t.standard(num(base[f.key], f.digits))}</div>
              </InfoTip>
              <input
                id={id}
                type="range"
                className="range"
                min={f.min}
                max={f.max}
                step={f.step}
                value={value[f.key]}
                disabled={disabled}
                aria-label={t[f.key]}
                onChange={(e) => onChange({ ...value, [f.key]: Number(e.target.value) })}
              />
              <b className={changed ? 'hybrid-changed' : undefined}>{num(value[f.key], f.digits)}</b>
            </div>
          );
        })}
      </div>
    );
  return (
    <div className="hybrid">
      {FIELDS.map((f) => {
        const changed = value[f.key] !== base[f.key];
        const id = `${idPrefix}-${f.key}`;
        return (
          <div key={f.key} className="field">
            <label htmlFor={id}>
              {t[f.key]} <b className={changed ? 'hybrid-changed' : undefined}>{num(value[f.key], f.digits)}</b>
              {changed ? <span className="small muted"> ({t.standard(num(base[f.key], f.digits))})</span> : null}
            </label>
            <input
              id={id}
              type="range"
              className="range"
              min={f.min}
              max={f.max}
              step={f.step}
              value={value[f.key]}
              disabled={disabled}
              onChange={(e) => onChange({ ...value, [f.key]: Number(e.target.value) })}
            />
            <div className="small muted">{t[`${f.key}Hint`]}</div>
          </div>
        );
      })}
    </div>
  );
}
