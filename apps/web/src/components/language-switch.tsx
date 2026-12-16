import { LOCALES, LOCALE_NAMES, setLocale, useLocale, type Locale } from '@/lib/i18n';

/** Segmented switch of the UI language. `onChange` runs after the switch (e.g. to save it with the preferences). */
export function LanguageSwitch({ onChange }: { onChange?: (l: Locale) => void }) {
  const locale = useLocale();
  return (
    <span className="seg" role="group" aria-label="Sprache / Language">
      {LOCALES.map((l) => (
        <button
          key={l}
          type="button"
          lang={l}
          className={locale === l ? 'on' : ''}
          aria-pressed={locale === l}
          onClick={() => {
            setLocale(l);
            onChange?.(l);
          }}
        >
          {LOCALE_NAMES[l]}
        </button>
      ))}
    </span>
  );
}
