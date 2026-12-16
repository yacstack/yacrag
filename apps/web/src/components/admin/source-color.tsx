import { badgeStyle, isHexColor, SOURCE_COLORS } from '@/lib/color';
import { defineMessages, useT } from '@/lib/i18n';

const M = defineMessages({
  de: {
    color: 'Farbe',
    colorOf: (c: string) => `Farbe ${c}`,
    custom: 'Eigene Farbe',
    standard: 'Standard',
    source: 'Quelle',
    help: 'Erscheint an den Quellenangaben im Chat. Die Schrift wird je nach Helligkeit schwarz oder weiß.',
  },
  en: {
    color: 'Color',
    colorOf: (c: string) => `Color ${c}`,
    custom: 'Custom color',
    standard: 'Default',
    source: 'Source',
    help: 'Shown on the source references in the chat. The text turns black or white depending on brightness.',
  },
});

/** Colour of a source: preset swatches, a free colour picker, and a preview badge with the contrasting text colour. */
export function SourceColorField({
  value,
  onChange,
  name,
  help,
}: {
  value: string | null;
  onChange: (v: string | null) => void;
  name: string;
  /** Where the colour shows; default: the source references in the chat. */
  help?: string;
}) {
  const t = useT(M);
  return (
    <div className="field">
      <label>{t.color}</label>
      <div className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        {SOURCE_COLORS.map((c) => (
          <button
            key={c}
            type="button"
            className={`swatch ${value?.toLowerCase() === c ? 'on' : ''}`}
            style={{ background: c }}
            title={c}
            aria-label={t.colorOf(c)}
            onClick={() => onChange(c)}
          />
        ))}
        <input
          type="color"
          className="swatch-pick"
          value={isHexColor(value) ? value : '#009394'}
          onChange={(e) => onChange(e.target.value)}
          aria-label={t.custom}
        />
        <button type="button" className="btn sm" disabled={!value} onClick={() => onChange(null)}>
          {t.standard}
        </button>
        <span className="srcbadge" style={badgeStyle(value)}>
          {name || t.source}
        </span>
      </div>
      <div className="small muted" style={{ marginTop: 3 }}>
        {help ?? t.help}
      </div>
    </div>
  );
}
