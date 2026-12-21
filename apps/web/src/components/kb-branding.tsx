import { useEffect } from 'react';
import type { Appearance, KnowledgeBase } from '@yacrag/shared';
import { isHexColor, textOn } from '../lib/color';
import { defineMessages, useT } from '../lib/i18n';

const M = defineMessages({
  de: {
    standard: 'yacRag-Standard',
    custom: 'Farbe wählen',
    sample: 'Neuer Chat',
    link: 'Ein Link',
  },
  en: {
    standard: 'yacRag default',
    custom: 'Pick a colour',
    sample: 'New chat',
    link: 'A link',
  },
});

/**
 * The knowledge base whose look applies: the one chosen in the chat (`?kb=`, exactly one), else the standard
 * knowledge base of the workspace (its ID is the workspace ID). Several chosen = none of them.
 */
export function brandingKb(
  kbs: KnowledgeBase[],
  kbParam: string | undefined,
  workspaceId: string | null,
): KnowledgeBase | null {
  const chosen = kbParam?.split(',').filter(Boolean) ?? [];
  if (chosen.length === 1) {
    const kb = kbs.find((k) => k.id === chosen[0]);
    if (kb) return kb;
  }
  if (chosen.length > 1) return null;
  return kbs.find((k) => k.isDefault && k.workspaceId === workspaceId) ?? null;
}

/** CSS for the link colours of the instance (light, dark); links follow the primary colour otherwise. */
export function linkCss(light: string | null | undefined, dark: string | null | undefined): string {
  const rules: string[] = [];
  if (isHexColor(light)) rules.push(`:root{--link:${light}}`);
  if (isHexColor(dark)) rules.push(`:root[data-theme='dark']{--link:${dark}}`);
  return rules.join('\n');
}

/**
 * All CSS of the look: the instance's primary and link colours, then those of the active knowledge base, which win
 * because they come later.
 */
export function lookCss(appearance: Appearance | null | undefined, kb: KnowledgeBase | null): string {
  return [
    appearance ? accentCss(appearance.accentLight, appearance.accentDark) : '',
    appearance ? linkCss(appearance.linkLight, appearance.linkDark) : '',
    kb ? accentCss(kb.accentLight, kb.accentDark) : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** CSS that replaces the theme's primary colour (and the colours derived from it) for light and dark. */
export function accentCss(light: string | null, dark: string | null): string {
  const rules: string[] = [];
  if (isHexColor(light)) {
    rules.push(
      `:root{--accent:${light};--accent-deep:color-mix(in srgb,${light} 80%,#000);--on-accent:${textOn(light)};--soft:color-mix(in srgb,${light} 12%,#fff)}`,
    );
  }
  if (isHexColor(dark)) {
    rules.push(
      `:root[data-theme='dark']{--accent:${dark};--accent-deep:color-mix(in srgb,${dark} 70%,#fff);--on-accent:${textOn(dark)};--soft:color-mix(in srgb,${dark} 25%,#151c1b)}`,
    );
  }
  return rules.join('\n');
}

/**
 * Puts the look into the page: colours of the instance and of the active knowledge base as one style element, font
 * and corners as attributes on <html> (rules in styles.css). Everything is removed again when it no longer applies.
 */
export function useLook(appearance: Appearance | null | undefined, kb: KnowledgeBase | null) {
  const css = lookCss(appearance, kb);
  useEffect(() => {
    if (!css) return;
    const el = document.createElement('style');
    el.id = 'kb-look';
    el.textContent = css;
    document.head.appendChild(el);
    return () => el.remove();
  }, [css]);
  const font = appearance?.font ?? 'standard';
  const corners = appearance?.corners ?? 'rounded';
  useEffect(() => {
    const root = document.documentElement;
    if (font !== 'standard') root.dataset.font = font;
    if (corners !== 'rounded') root.dataset.corners = corners;
    return () => {
      delete root.dataset.font;
      delete root.dataset.corners;
    };
  }, [font, corners]);
}

/** One primary colour (light or dark theme) with a preview of a button on that theme's background. */
export function AccentField({
  label,
  value,
  onChange,
  fallback,
  background,
  kind = 'button',
}: {
  label: string;
  value: string | null;
  onChange: (v: string | null) => void;
  /** The theme's own primary colour, shown while none is set. */
  fallback: string;
  /** Page background of the theme, for the preview. */
  background: string;
  /** Preview as a primary button or as link text. */
  kind?: 'button' | 'link';
}) {
  const t = useT(M);
  const shown = isHexColor(value) ? value : fallback;
  return (
    <div className="row" style={{ gap: 8, alignItems: 'center', marginBottom: 6 }}>
      <span style={{ width: 70 }}>{label}</span>
      <input
        type="color"
        className="swatch-pick"
        value={shown}
        onChange={(e) => onChange(e.target.value)}
        aria-label={`${label}: ${t.custom}`}
      />
      <button type="button" className="btn sm" disabled={!value} onClick={() => onChange(null)}>
        {t.standard}
      </button>
      <span style={{ background, padding: '6px 10px', borderRadius: 8, border: '1px solid var(--line)' }}>
        {kind === 'link' ? (
          <span style={{ color: shown, textDecoration: 'underline', fontSize: 12 }}>{t.link}</span>
        ) : (
          <span
            style={{
              background: shown,
              color: textOn(shown),
              padding: '3px 10px',
              borderRadius: 6,
              fontSize: 12,
              fontWeight: 600,
            }}
          >
            {t.sample}
          </span>
        )}
      </span>
    </div>
  );
}
