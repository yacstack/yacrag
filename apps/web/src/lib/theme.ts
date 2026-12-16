import { LANG_BOOT } from './i18n';

export type Theme = 'light' | 'dark' | 'system';
const KEY = 'kb-theme';

export function storedTheme(): Theme {
  if (typeof window === 'undefined') return 'system';
  const v = window.localStorage.getItem(KEY);
  return v === 'light' || v === 'dark' ? v : 'system';
}

export function applyTheme(theme: Theme) {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(KEY, theme);
  const dark = theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

/**
 * Inline script for the HTML shell, so the page does not flash light before React starts. Also sets `<html lang>`
 * (i18n.tsx). One script, so the CSP needs one hash (start.ts).
 */
export const THEME_BOOT = `(function(){try{var t=localStorage.getItem('${KEY}');var d=t==='dark'||(t!=='light'&&matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.dataset.theme=d?'dark':'light';}catch(e){}${LANG_BOOT}})();`;
