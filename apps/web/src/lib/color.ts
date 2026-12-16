/**
 * Colours of sources and knowledge bases: the text on a coloured badge is black or white, whichever contrasts more
 * by APCA (the contrast model of WCAG 3). The WCAG 2 ratio favours black on mid tones such as teal or blue-green,
 * where white reads clearly better; APCA weighs this the way people see it.
 */

const HEX = /^#([0-9a-f]{6})$/i;

/** APCA screen luminance (sRGB, exponent 2.4, soft clamp near black). */
function luminance(hex: string): number {
  const v = Number.parseInt(hex.slice(1), 16);
  const [r, g, b] = [(v >> 16) & 255, (v >> 8) & 255, v & 255].map((c) => (c / 255) ** 2.4);
  const y = 0.2126729 * r! + 0.7151522 * g! + 0.072175 * b!;
  return y < 0.022 ? y + (0.022 - y) ** 1.414 : y;
}

/** APCA lightness contrast |Lc| of text luminance `text` on background luminance `bg` (0 to about 106). */
function apca(text: number, bg: number): number {
  const sapc = bg > text ? (bg ** 0.56 - text ** 0.57) * 1.14 : (bg ** 0.65 - text ** 0.62) * 1.14;
  return Math.abs(sapc) < 0.1 ? 0 : (Math.abs(sapc) - 0.027) * 100;
}
const BLACK = luminance('#000000');
const WHITE = luminance('#ffffff');

/** `#000000` or `#ffffff` for text on `hex`. */
export function textOn(hex: string): '#000000' | '#ffffff' {
  if (!HEX.test(hex)) return '#ffffff';
  const bg = luminance(hex);
  return apca(BLACK, bg) > apca(WHITE, bg) ? '#000000' : '#ffffff';
}

export const isHexColor = (v: unknown): v is string => typeof v === 'string' && HEX.test(v);

/** Inline style for a badge in the source's colour; undefined = the default (theme accent). */
export function badgeStyle(color: string | null | undefined): { background: string; color: string } | undefined {
  return isHexColor(color) ? { background: color, color: textOn(color) } : undefined;
}

/**
 * Inline style for something with a coloured background (knowledge base chips). The text colour is computed
 * (black or white, APCA). CSS `contrast-color()` is not used: browsers implement it with the WCAG 2 ratio and pick
 * black on mid tones.
 */
export function colorStyle(color: string | null | undefined): Record<string, string> | undefined {
  return isHexColor(color) ? { '--bg': color, background: color, borderColor: color, color: textOn(color) } : undefined;
}

/** Suggested colours for the picker. */
export const SOURCE_COLORS = ['#009394', '#1f6feb', '#8250df', '#d1242f', '#bc4c00', '#d4a72c', '#2da44e', '#57606a'];
