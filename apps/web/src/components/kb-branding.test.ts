import { describe, expect, it } from 'vitest';
import type { KnowledgeBase } from '@yacrag/shared';
import { accentCss, brandingKb } from './kb-branding';

const kb = (id: string, workspaceId: string, extra: Partial<KnowledgeBase> = {}): KnowledgeBase => ({
  id,
  workspaceId,
  name: id,
  sourceIds: [],
  wikiSpaceIds: [],
  folders: [],
  color: null,
  isDefault: id === workspaceId,
  analytics: false,
  title: null,
  accentLight: null,
  accentDark: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  ...extra,
});

describe('knowledge base look', () => {
  const kbs = [kb('w1', 'w1'), kb('k1', 'w1'), kb('k2', 'w1')];

  it('follows the one knowledge base chosen in the chat, else the standard one of the workspace', () => {
    expect(brandingKb(kbs, 'k1', 'w1')?.id).toBe('k1');
    expect(brandingKb(kbs, undefined, 'w1')?.id).toBe('w1');
    expect(brandingKb(kbs, 'unknown', 'w1')?.id).toBe('w1');
    expect(brandingKb(kbs, 'k1,k2', 'w1')).toBeNull();
    expect(brandingKb(kbs, undefined, null)).toBeNull();
  });

  it('replaces the primary colour per theme with readable text on it', () => {
    const css = accentCss('#4a5c66', null);
    expect(css).toContain(':root{--accent:#4a5c66;');
    expect(css).toContain('--on-accent:#ffffff');
    expect(css).not.toContain('data-theme');
    expect(accentCss(null, '#80ba24')).toContain(":root[data-theme='dark']{--accent:#80ba24;");
    expect(accentCss('red', null)).toBe('');
  });
});
