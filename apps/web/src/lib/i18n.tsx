import { useSyncExternalStore } from 'react';

/**
 * UI languages. Texts live next to the code that shows them, one `defineMessages({ de, en })` per file; the English
 * part must have exactly the keys and value types of the German one, so a missing translation fails `tsc`.
 * The choice is kept in the browser (like the theme) and applies on the login page too.
 */
export const LOCALES = ['de', 'en'] as const;
export type Locale = (typeof LOCALES)[number];

export const LOCALE_NAMES: Record<Locale, string> = { de: 'Deutsch', en: 'English' };
/** BCP 47 tags for `Intl`. */
export const INTL_LOCALE: Record<Locale, string> = { de: 'de-DE', en: 'en-GB' };

export const LOCALE_KEY = 'kb-lang';

export const isLocale = (v: unknown): v is Locale =>
  typeof v === 'string' && (LOCALES as readonly string[]).includes(v);

/** Without a stored choice: German for German browsers, English otherwise. */
export function detectLocale(stored: string | null, browser: readonly string[]): Locale {
  if (isLocale(stored)) return stored;
  for (const l of browser) {
    const base = l.toLowerCase().split('-')[0];
    if (isLocale(base)) return base;
  }
  return 'en';
}

function initialLocale(): Locale {
  if (typeof window === 'undefined') return 'de';
  let stored: string | null = null;
  try {
    stored = window.localStorage.getItem(LOCALE_KEY);
  } catch {
    // Storage blocked: fall back to the browser language.
  }
  return detectLocale(stored, window.navigator.languages ?? [window.navigator.language]);
}

let current: Locale = initialLocale();
const listeners = new Set<() => void>();

export const getLocale = (): Locale => current;

export function setLocale(l: Locale) {
  if (l === current) return;
  current = l;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(LOCALE_KEY, l);
    } catch {
      // Not persisted; the choice still holds for this page.
    }
    document.documentElement.lang = l;
  }
  for (const fn of listeners) fn();
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The current language; re-renders when it changes. */
export function useLocale(): Locale {
  return useSyncExternalStore(subscribe, getLocale, () => 'de');
}

/** Widens literal string types, so `en` may say something else than `de`. */
type Widen<T> = { [K in keyof T]: T[K] extends string ? string : T[K] };
export type Messages<T> = Record<Locale, Widen<T>>;

/** Texts of one file. Values are strings or functions for texts with numbers, names or plurals. */
export function defineMessages<T extends Record<string, unknown>>(m: { de: T; en: NoInfer<Widen<T>> }): Messages<T> {
  return m as Messages<T>;
}

/** The texts in the current language; the component re-renders when the language changes. */
export function useT<T>(m: Messages<T>): Widen<T> {
  return m[useLocale()];
}

/** The texts in the current language, for code outside components (formatters, error texts, labels). */
export function msg<T>(m: Messages<T>): Widen<T> {
  return m[current];
}

/** Inline script part for the HTML shell: sets `<html lang>` before React starts. */
export const LANG_BOOT = `try{var l=localStorage.getItem('${LOCALE_KEY}');if(l!=='de'&&l!=='en'){l='en';var n=navigator.languages||[navigator.language];for(var i=0;i<n.length;i++){var b=String(n[i]).toLowerCase().split('-')[0];if(b==='de'||b==='en'){l=b;break;}}}document.documentElement.lang=l;}catch(e){}`;
