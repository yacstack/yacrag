import { useState } from 'react';

/** Widths of the open navigation: pixels, the maximum as a share of the window; the shell resizes it with shadcn Resizable (routes/_app.tsx). */
export const SIDEBAR_DEFAULT = 236;
export const SIDEBAR_MIN = 180;
export const SIDEBAR_MAX = '33.333%';
/** Width of the collapsed icon rail. */
export const SIDEBAR_RAIL = 56;
const KEY = 'kb.sidebar.width';
/** Only the minimum: the panel itself applies the maximum, which depends on the window. */
const clamp = (n: number) => Math.max(SIDEBAR_MIN, Math.round(n));

/** Width of the open sidebar, kept per browser. */
export function useSidebarWidth() {
  const [width, setWidth] = useState(() => {
    const n = Number(typeof localStorage !== 'undefined' ? localStorage.getItem(KEY) : NaN);
    return Number.isFinite(n) && n > 0 ? clamp(n) : SIDEBAR_DEFAULT;
  });
  const set = (n: number) => {
    const w = clamp(n);
    setWidth(w);
    localStorage.setItem(KEY, String(w));
  };
  return [width, set] as const;
}
