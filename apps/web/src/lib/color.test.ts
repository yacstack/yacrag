import { describe, expect, it } from 'vitest';
import { badgeStyle, colorStyle, isHexColor, textOn } from './color';

describe('colours with readable text', () => {
  it('picks black on light and white on dark backgrounds', () => {
    expect(textOn('#ffffff')).toBe('#000000');
    expect(textOn('#d4a72c')).toBe('#000000');
    expect(textOn('#000000')).toBe('#ffffff');
    expect(textOn('#1f6feb')).toBe('#ffffff');
    // Mid tones: WCAG 2 would pick black here, white reads better.
    expect(textOn('#3a8a8a')).toBe('#ffffff');
    expect(textOn('#009394')).toBe('#ffffff');
    expect(textOn('#2da44e')).toBe('#ffffff');
    expect(textOn('#ffeb3b')).toBe('#000000');
    expect(textOn('not-a-colour')).toBe('#ffffff');
  });

  it('accepts #rrggbb only', () => {
    expect(isHexColor('#00aaFF')).toBe(true);
    for (const v of ['#0af', 'red', '00aaff', null, undefined, 3]) expect(isHexColor(v)).toBe(false);
  });

  it('builds styles for badges and knowledge base chips; nothing for no colour', () => {
    expect(badgeStyle('#000000')).toEqual({ background: '#000000', color: '#ffffff' });
    expect(badgeStyle(null)).toBeUndefined();
    expect(colorStyle('#d4a72c')).toEqual({
      '--bg': '#d4a72c',
      background: '#d4a72c',
      borderColor: '#d4a72c',
      color: '#000000',
    });
    expect(colorStyle('bad')).toBeUndefined();
  });
});
